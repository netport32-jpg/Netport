import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, inviteStaff, inviteStaffWithRoles, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

describe('Equipment to collect (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let tech: { id: string; token: string };
  let cs: { id: string; token: string };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    tech = await inviteStaff(ctx, a, 'tech_support');
    cs = await inviteStaff(ctx, a, 'customer_service');
  });
  afterAll(() => ctx.close());

  /** Somebody with a role of these permissions and no others. */
  const staffWith = async (permissions: string[]) => {
    const roles = (await ctx.http().get('/roles').set(auth(a.ownerToken)).expect(200)).body.data as { id: string; slug: string }[];
    const role = await ctx.http().post('/roles/clone').set(auth(a.ownerToken)).send({ sourceRoleId: roles.find((r) => r.slug === 'marketing')!.id, name: uniq('Role ') }).expect(201);
    await ctx.http().put(`/roles/${role.body.id}/permissions`).set(auth(a.ownerToken)).send({ permissions }).expect(200);
    return inviteStaffWithRoles(ctx, a, [role.body.id as string]);
  };

  interface Line {
    id: string;
    serial: string;
    status: string;
    leftReason: string;
    daysWaiting: number;
    customer: { id: string; phone: string | null; address: string | null; deleted: boolean };
    job: { id: string; status: string } | null;
  }
  const owner = () => auth(a.ownerToken);
  const list = async (show = 'waiting', token = a.ownerToken): Promise<Line[]> => (await ctx.http().get(`/network/equipment/collections?show=${show}&limit=100`).set(auth(token)).expect(200)).body.data;
  const item = async (customerId: string, serial = uniq('SN').toUpperCase()) => (await ctx.http().post('/network/equipment').set(owner()).send({ kind: 'onu', model: 'HG8145', serial, status: 'installed', customerId, costKes: 3500 }).expect(201)).body as { id: string; serial: string };
  const setSub = (customerId: string, status: string, expires: string) => ctx.admin.query(`update subscriptions set status = $2, expires_at = now() + $3::interval where customer_id = $1`, [customerId, status, expires]);
  const lineOf = async (serial: string, show?: string) => (await list(show)).filter((l) => l.serial === serial);
  const close = (id: string, body: Record<string, unknown>, token = a.ownerToken) => ctx.http().post(`/network/equipment/collections/${id}/close`).set(auth(token)).send(body);

  it('lists customers who left, and nobody else', async () => {
    const mk = async (status: string, expires: string) => {
      const c = await createCustomer(ctx, a, a.planId);
      await setSub(c.id, status, expires);
      return { c, i: await item(c.id) };
    };
    const active = await mk('active', '10 days');
    const lastWeek = await mk('expired', '-7 days');
    const almost = await mk('expired', '-29 days');
    const paused = await mk('paused', '-90 days');
    const long = await mk('expired', '-45 days');
    const suspended = await mk('suspended', '-31 days');
    const cancelled = await mk('cancelled', '5 days');
    const serials = (await list()).map((l) => l.serial);
    expect(serials).toEqual(expect.arrayContaining([long.i.serial, suspended.i.serial, cancelled.i.serial]));
    for (const x of [active, lastWeek, almost, paused]) expect(serials).not.toContain(x.i.serial);
    const [l] = await lineOf(long.i.serial);
    expect(l).toMatchObject({ leftReason: 'lapsed', daysWaiting: 45, status: 'waiting', job: null, customer: { id: long.c.id, phone: long.c.phone, deleted: false } });
    expect((await lineOf(cancelled.i.serial))[0].leftReason).toBe('cancelled');
    // Read by several people at once: still one line.
    await Promise.all([list(), list(), list(), list()]);
    expect(await lineOf(long.i.serial)).toHaveLength(1);
    const { rows } = await ctx.admin.query(`select type from equipment_collection_events where collection_id = $1`, [l.id]);
    expect(rows).toEqual([{ type: 'listed' }]);
    expect(await list('waiting', b.ownerToken)).toEqual([]);
  });

  it('keeps contact details and actions for the roles that have them', async () => {
    const store = await staffWith(['equipment.view']);
    const lines = await list('waiting', store.token);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l.customer).toMatchObject({ phone: null, address: null });
    await close(lines[0].id, { outcome: 'collected' }, store.token).expect(403);
    await ctx.http().get(`/network/equipment/collections/${lines[0].id}/history`).set(auth(store.token)).expect(200);
    await ctx.http().get('/network/equipment/collections').set(auth(cs.token)).expect(403);
    // Another ISP cannot reach a line by its id.
    await close(lines[0].id, { outcome: 'collected' }, b.ownerToken).expect(404);
    await ctx.http().get(`/network/equipment/collections/${lines[0].id}/history`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().post(`/network/equipment/collections/${lines[0].id}/job`).set(auth(b.ownerToken)).send({}).expect(404);
    // Booking visits is planning work.
    await ctx.http().post(`/network/equipment/collections/${lines[0].id}/job`).set(auth(tech.token)).send({}).expect(403);
  });

  it('books one visit for everything a deleted customer has, then takes it back to stock', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    await ctx.admin.query(`update customers set address = 'House 12, Roysambu' where id = $1`, [c.id]);
    const one = await item(c.id);
    const two = await item(c.id);
    await ctx.http().delete(`/customers/${c.id}`).set(owner()).expect(200);
    const [l1] = await lineOf(one.serial);
    const [l2] = await lineOf(two.serial);
    expect(l1).toMatchObject({ leftReason: 'deleted', daysWaiting: 0, customer: { deleted: true, phone: c.phone, address: 'House 12, Roysambu' } });

    const book = () => ctx.http().post(`/network/equipment/collections/${l1.id}/job`).set(owner()).send({ assigneeId: tech.id, scheduledStart: new Date(Date.now() + 86_400_000).toISOString() });
    const [x, y] = await Promise.all([book(), book()]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const jobId = (x.status === 201 ? x : y).body.jobId as string;
    expect((await lineOf(two.serial))[0].job).toMatchObject({ id: jobId, status: 'scheduled' });
    const job = (await ctx.http().get(`/jobs/${jobId}`).set(auth(tech.token)).expect(200)).body;
    expect(job).toMatchObject({ type: 'collection', title: 'Collect 2 items', address: 'House 12, Roysambu', needsSignOff: false, customerBack: false, customer: { phone: c.phone } });
    expect(job.description).toContain(one.serial);

    // The technician takes one; it is broken. The other goes back to the store.
    await close(l1.id, { outcome: 'collected', condition: 'faulty', note: 'Burnt port' }, tech.token).expect(201);
    await close(l2.id, { outcome: 'collected' }, tech.token).expect(201);
    await close(l2.id, { outcome: 'collected' }, tech.token).expect(201);
    expect((await close(l2.id, { outcome: 'lost', note: 'Changed my mind' }).expect(409)).body.error).toBe('COLLECTION_CLOSED');
    const { rows } = await ctx.admin.query(`select serial, status, customer_id from equipment_items where id = any($1) order by status`, [[one.id, two.id]]);
    expect(rows).toEqual([
      { serial: one.serial, status: 'faulty', customer_id: null },
      { serial: two.serial, status: 'in_stock', customer_id: null },
    ]);
    const history = (await ctx.http().get(`/network/equipment/collections/${l2.id}/history`).set(owner()).expect(200)).body;
    expect(history.map((e: { type: string }) => e.type)).toEqual(['listed', 'job_booked', 'collected']);
    expect(await lineOf(one.serial)).toEqual([]);
    // Nobody was charged, and the visit needs no sign-off and asks for no rating.
    const money = await ctx.admin.query(`select 1 from customer_credits where customer_id = $1`, [c.id]);
    expect(money.rows).toEqual([]);
    for (const status of ['en_route', 'on_site']) await ctx.http().post(`/jobs/${jobId}/status`).set(auth(tech.token)).send({ status }).expect(201);
    await ctx.http().post(`/jobs/${jobId}/complete`).set(auth(tech.token)).send({}).expect(201);
    expect((await ctx.admin.query(`select 1 from feedback_requests where subject_id = $1`, [jobId])).rows).toEqual([]);
  });

  it('needs a reason for lost and written off, and keeps it for good', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    await setSub(c.id, 'expired', '-60 days');
    const i = await item(c.id);
    const [l] = await lineOf(i.serial);
    await close(l.id, { outcome: 'lost' }).expect(422);
    await close(l.id, { outcome: 'written_off', note: ' ' }).expect(422);
    await close(l.id, { outcome: 'lost', note: 'Moved house, phone is off' }).expect(201);
    expect((await ctx.admin.query(`select status, customer_id from equipment_items where id = $1`, [i.id])).rows).toEqual([{ status: 'retired', customer_id: null }]);
    expect((await lineOf(i.serial, 'closed'))[0]).toMatchObject({ status: 'lost' });
    await expect(ctx.admin.query(`update equipment_collection_events set note = 'x' where collection_id = $1`, [l.id])).rejects.toThrow(/cannot be changed/);
    await expect(ctx.admin.query(`delete from equipment_collection_events where collection_id = $1`, [l.id])).rejects.toThrow(/cannot be changed/);
  });

  it('closes by itself when the customer comes back, cancels the visit, and opens anew if they leave again', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    await setSub(c.id, 'expired', '-60 days');
    const i = await item(c.id);
    const [l] = await lineOf(i.serial);
    const { jobId } = (await ctx.http().post(`/network/equipment/collections/${l.id}/job`).set(owner()).send({ assigneeId: tech.id }).expect(201)).body;
    await setSub(c.id, 'active', '30 days');
    // The technician opening the visit is warned even before anyone opens the list.
    expect((await ctx.http().get(`/jobs/${jobId}`).set(auth(tech.token)).expect(200)).body.customerBack).toBe(true);
    const late = await close(l.id, { outcome: 'collected' }).expect(409);
    expect(late.body.message).toMatch(/active again/);
    expect(await lineOf(i.serial)).toEqual([]);
    expect((await lineOf(i.serial, 'closed'))[0].status).toBe('came_back');
    expect((await ctx.http().get(`/jobs/${jobId}`).set(owner()).expect(200)).body.status).toBe('cancelled');
    expect((await ctx.admin.query(`select status, customer_id from equipment_items where id = $1`, [i.id])).rows).toEqual([{ status: 'installed', customer_id: c.id }]);

    await setSub(c.id, 'expired', '-40 days');
    const again = await lineOf(i.serial);
    expect(again).toHaveLength(1);
    expect(again[0].id).not.toBe(l.id);
    // Somebody corrects the register by hand: the line follows.
    await ctx.http().patch(`/network/equipment/${i.id}`).set(owner()).send({ status: 'in_stock' }).expect(200);
    expect(await lineOf(i.serial)).toEqual([]);
    expect((await lineOf(i.serial, 'closed')).map((x) => x.status).sort()).toEqual(['came_back', 'moved']);
  });

  it('removing a whole ISP still works', async () => {
    const t = await setupTenant(ctx);
    const c = await createCustomer(ctx, t, t.planId);
    await setSub(c.id, 'cancelled', '0 days');
    await ctx.http().post('/network/equipment').set(auth(t.ownerToken)).send({ kind: 'router', model: 'hAP', status: 'installed', customerId: c.id }).expect(201);
    expect(await list('waiting', t.ownerToken)).toHaveLength(1);
    await ctx.admin.query('delete from tenants where id = $1', [t.tenantId]);
    expect((await ctx.admin.query(`select 1 from equipment_collection_events where tenant_id = $1`, [t.tenantId])).rows).toEqual([]);
  });
});
