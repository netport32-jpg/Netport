import { randomUUID } from 'node:crypto';
import { BulkChangesService } from '../src/customers/bulk/bulk.service';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, stepUp, type TenantFixture, type TestContext } from './helpers';

const DAY = 86_400_000;

/** Changing many customers at once: nothing before Confirm, nobody twice, one at a time, and a way back. */
describe('Changing many customers at once', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let svc: BulkChangesService;
  let cheap: string;
  let dear: string;
  beforeAll(async () => {
    ctx = await createTestContext();
    svc = ctx.app.get(BulkChangesService);
    t = await setupTenant(ctx);
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    const plan = async (name: string, price: number) => (await ctx.http().post('/plans').set(auth(t.ownerToken)).send({ name, speedMbps: 10, price, billingCycleDays: 30 }).expect(201)).body.id as string;
    cheap = await plan('Basic', 1500);
    dear = await plan('Fast', 3000);
  });
  afterAll(() => ctx.close());

  const post = (path: string, body: object, token = t.ownerToken) => ctx.http().post(`/customer-changes${path}`).set(auth(token)).send(body);
  const q = async <T = Record<string, unknown>>(text: string, args: unknown[] = []) => (await ctx.admin.query(text, args)).rows as T[];
  /** `days` of paid time left; below zero, they ran out. */
  const customer = async (o: { days?: number; plan?: string; area?: string; status?: string } = {}) => {
    const c = await createCustomer(ctx, t, o.plan ?? cheap);
    const days = o.days ?? 10;
    await q(`update invoices set status = 'void' where customer_id = $1`, [c.id]);
    await q(`update subscriptions set status = $2, expires_at = now() + make_interval(days => $3), started_at = now() - interval '20 days' where customer_id = $1`, [c.id, days > 0 ? 'active' : 'expired', days]);
    await q(`update customers set status = $2, area = $3 where id = $1`, [c.id, o.status ?? (days > 0 ? 'active' : 'expired'), o.area ?? null]);
    return c.id;
  };
  const many = async (n: number, area: string) => {
    const ids = await q<{ id: string }>(
      `insert into customers (tenant_id, account_number, full_name, phone, status, area)
       select $1, $2 || '-' || g, 'Customer ' || g, '2547' || lpad((floor(random() * 90000000) + g)::bigint::text, 8, '0'), 'active', $2 from generate_series(1, $3::int) g returning id`,
      [t.tenantId, area, n],
    );
    await q(`insert into subscriptions (tenant_id, customer_id, plan_id, status, started_at, expires_at) select $1, id, $2, 'active', now(), now() + interval '10 days' from customers where tenant_id = $1 and area = $3`, [t.tenantId, cheap, area]);
    return ids.map((r) => r.id);
  };
  const ask = async (who: object, params: object, over: object = {}, token = t.ownerToken) => {
    const p = (await post('/preview', { who, params }, token).expect(200)).body;
    return { p, body: { who, params, fingerprint: p.fingerprint, requestKey: randomUUID(), reason: 'Because', ...over } };
  };
  const run = async (id: string) => {
    await svc.process(t.tenantId, id);
    return (await ctx.http().get(`/customer-changes/${id}`).set(auth(t.ownerToken)).expect(200)).body;
  };
  const sub = async (id: string) => (await q<{ status: string; expires_at: Date; plan_id: string }>(`select status, expires_at, plan_id from subscriptions where customer_id = $1`, [id]))[0];
  const cust = async (id: string) => (await q<{ status: string; area: string | null; suspension_reason: string | null }>(`select status, area, suspension_reason from customers where id = $1`, [id]))[0];

  it('shows old and new, who is left out and why, and changes nothing before Confirm', async () => {
    const [a, b] = [await customer({ area: 'Kasarani' }), await customer({ area: 'Roysambu' })];
    const { p, body } = await ask({ ids: [a, b] }, { action: 'area', area: 'Roysambu' });
    expect(p).toMatchObject({ change: 1, skip: 1, moneyKes: 0, needsApproval: false });
    expect(p.rows.find((r: { customerId: string }) => r.customerId === a)).toMatchObject({ before: { area: 'Kasarani' }, after: { area: 'Roysambu' }, skip: null });
    expect(p.rows.find((r: { customerId: string }) => r.customerId === b)).toMatchObject({ skip: 'Already in this area' });
    expect((await cust(a)).area).toBe('Kasarani');

    const made = (await post('', body).expect(201)).body;
    const again = (await post('', body).expect(201)).body;
    expect(again.id).toBe(made.id);
    expect(await run(made.id)).toMatchObject({ status: 'done', counts: { done: 1, skipped: 1 } });
    expect((await cust(a)).area).toBe('Roysambu');
    expect(await q(`select metadata from audit_logs where action = 'customer.bulk_changed' and target_id = $1`, [a])).toHaveLength(1);
  });

  it('refuses a list that changed after the preview', async () => {
    const a = await customer({ area: 'Old' });
    const { body } = await ask({ ids: [a] }, { action: 'area', area: 'New' });
    await q(`update customers set area = 'Elsewhere' where id = $1`, [a]);
    expect((await post('', body).expect(409)).body.error).toBe('BULK_PREVIEW_OLD');
  });

  it('a customer who changed between Confirm and the work is left as they are', async () => {
    const [a, b] = [await customer({ area: 'Old' }), await customer({ area: 'Old' })];
    const { body } = await ask({ ids: [a, b] }, { action: 'area', area: 'New' });
    const made = (await post('', body).expect(201)).body;
    await q(`update customers set area = 'Elsewhere' where id = $1`, [a]);
    const d = await run(made.id);
    expect(d.counts).toMatchObject({ done: 1, skipped: 1 });
    expect((await cust(a)).area).toBe('Elsewhere');
    expect((await cust(b)).area).toBe('New');
  });

  it('adding days worth money waits for a second person; never the one who asked', async () => {
    const other = await inviteStaff(ctx, t, 'super_admin');
    await stepUp(ctx, other.token, other.email).catch(() => undefined);
    const [live, lapsed] = [await customer({ days: 10 }), await customer({ days: -5 })];
    const was = (await sub(live)).expires_at;
    const { p, body } = await ask({ ids: [live, lapsed] }, { action: 'expiry', mode: 'add', days: 3 });
    expect(p).toMatchObject({ change: 2, needsApproval: true, moneyKes: 300 });
    const made = (await post('', body).expect(201)).body;
    expect(made.status).toBe('requested');
    await run(made.id);
    expect((await sub(live)).expires_at).toEqual(was);
    expect((await post(`/${made.id}/approve`, {}).expect(403)).body.error).toBe('MAKER_CHECKER');

    // The other person's approval, as the service sees it.
    await q(`update bulk_changes set status = 'approved', decided_by_id = $2, decided_by_name = 'Other' where id = $1`, [made.id, other.id]);
    expect(await run(made.id)).toMatchObject({ status: 'done', counts: { done: 2 } });
    expect((await sub(live)).expires_at.getTime()).toBe(was.getTime() + 3 * DAY);
    expect(await sub(lapsed)).toMatchObject({ status: 'active' });
    expect((await cust(lapsed)).status).toBe('active');

    // One paid since: kept. The other goes back to having run out.
    await q(`insert into payments (tenant_id, customer_id, amount, method, provider, status, credited_at) values ($1, $2, 100, 'mpesa', 'mpesa', 'success', now() + interval '1 second')`, [t.tenantId, live]);
    await post(`/${made.id}/undo`, {}).expect(200);
    const u = await run(made.id);
    expect(u.items.map((i: { note: string | null }) => i.note).sort()).toEqual(['They paid since', null]);
    expect(u).toMatchObject({ status: 'undone', counts: { undone: 1, kept: 1 } });
    expect(u.items.find((i: { customerId: string }) => i.customerId === live).note).toBe('They paid since');
    expect((await sub(live)).expires_at.getTime()).toBe(was.getTime() + 3 * DAY);
    expect((await sub(lapsed)).status).toBe('expired');
    expect((await cust(lapsed)).status).toBe('expired');
    expect(await q(`select sum(seconds)::int as n from service_extensions where customer_id = $1`, [lapsed])).toEqual([{ n: 0 }]);
  });

  it('a package change keeps the paid days; a cheaper one waits for them to end', async () => {
    const [up, down, ended] = [await customer({ plan: cheap }), await customer({ plan: dear }), await customer({ plan: cheap, days: -3 })];
    const before = (await sub(up)).expires_at;
    const now = await ask({ ids: [up] }, { action: 'plan', planId: dear, when: 'now' });
    expect(now.p).toMatchObject({ needsApproval: true, moneyKes: 500 });
    const cut = await ask({ ids: [down] }, { action: 'plan', planId: cheap, when: 'now' });
    expect(cut.p).toMatchObject({ change: 0, rows: [expect.objectContaining({ skip: expect.stringContaining('dearer package') })] });
    expect((await post('', cut.body).expect(422)).body.error).toBe('BULK_NOTHING');

    const { p, body } = await ask({ ids: [up, ended] }, { action: 'plan', planId: dear, when: 'next_renewal' });
    expect(p).toMatchObject({ change: 2, moneyKes: 0, needsApproval: false });
    const made = (await post('', body).expect(201)).body;
    await run(made.id);
    expect(await sub(up)).toMatchObject({ plan_id: cheap, expires_at: before });
    expect(await q(`select 1 from subscription_changes where customer_id = $1 and status = 'scheduled' and to_plan_id = $2 and amount = 0`, [up, dear])).toHaveLength(1);
    expect((await sub(ended)).plan_id).toBe(dear);

    await post(`/${made.id}/undo`, {}).expect(200);
    expect(await run(made.id)).toMatchObject({ status: 'undone', counts: { undone: 2 } });
    expect(await q(`select 1 from subscription_changes where customer_id = $1 and status = 'scheduled'`, [up])).toHaveLength(0);
    expect((await sub(ended)).plan_id).toBe(cheap);
  });

  it('suspends and reactivates, and undoes each', async () => {
    const [a, ended] = [await customer(), await customer({ days: -2 })];
    const { body } = await ask({ ids: [a, ended] }, { action: 'suspend', why: 'other' });
    const made = (await post('', body).expect(201)).body;
    await run(made.id);
    expect(await cust(a)).toMatchObject({ status: 'suspended', suspension_reason: 'other' });
    expect((await ask({ ids: [a, ended] }, { action: 'reactivate' })).p).toMatchObject({ change: 1, skip: 1 });
    await post(`/${made.id}/undo`, {}).expect(200);
    expect((await run(made.id)).counts).toMatchObject({ undone: 2 });
    expect((await cust(a)).status).toBe('active');
    expect((await sub(a)).status).toBe('active');
    expect((await cust(ended)).status).toBe('expired');
  });

  it('a message goes once to each, however often the work runs, and cannot be undone', async () => {
    const a = await customer();
    const { body } = await ask({ ids: [a] }, { action: 'message', title: 'Office closed', body: 'We are closed on Friday.', inApp: true, sms: false });
    const made = (await post('', body).expect(201)).body;
    await run(made.id);
    await q(`update bulk_changes set status = 'applying' where id = $1`, [made.id]);
    await q(`update bulk_change_items set status = 'pending' where bulk_id = $1`, [made.id]);
    await run(made.id);
    expect(await q(`select 1 from notifications where customer_id = $1 and title = 'Office closed'`, [a])).toHaveLength(1);
    expect((await post(`/${made.id}/undo`, {}).expect(409)).body.error).toBe('BULK_NO_UNDO');
  });

  it('500 customers survive a server that stops halfway: each is changed exactly once', async () => {
    await many(500, 'Zone-A');
    const before = await q<{ id: string; at: Date }>(`select c.id, s.expires_at at from customers c join subscriptions s on s.customer_id = c.id where c.area = 'Zone-A' and c.tenant_id = $1`, [t.tenantId]);
    const { p, body } = await ask({ filter: { area: 'zone-a' } }, { action: 'expiry', mode: 'add', days: 1 });
    expect(p).toMatchObject({ change: 500, skip: 0, moneyKes: 25_000, needsApproval: true });
    const made = (await post('', body).expect(201)).body;
    await q(`update bulk_changes set status = 'approved' where id = $1`, [made.id]);

    // The server dies after 180 customers, in the middle of a batch.
    const inner = svc as unknown as { one: (...a: unknown[]) => Promise<boolean> };
    const real = inner.one.bind(svc);
    let n = 0;
    const stop = jest.spyOn(inner, 'one').mockImplementation((...a) => (++n > 180 ? Promise.reject(new Error('server stopped')) : real(...a)));
    await expect(svc.process(t.tenantId, made.id)).rejects.toThrow('server stopped');
    stop.mockRestore();
    expect(await q(`select 1 from bulk_change_items where bulk_id = $1 and status = 'done'`, [made.id])).toHaveLength(180);

    // Too soon to call it stuck; two minutes later the sweep goes on, and so does a retry at the same time.
    expect(await svc.sweep()).toBe(0);
    await q(`update bulk_changes set progress_at = now() - interval '3 minutes' where id = $1`, [made.id]);
    await Promise.all([svc.sweep(), svc.process(t.tenantId, made.id)]);
    expect(await run(made.id)).toMatchObject({ status: 'done', counts: { done: 500, failed: 0, skipped: 0, pending: 0 } });
    const wrong = await q(`select c.id from customers c join subscriptions s on s.customer_id = c.id join json_to_recordset($1::json) as b(id uuid, at timestamptz) on b.id = c.id where s.expires_at <> b.at + interval '1 day'`, [JSON.stringify(before)]);
    expect(wrong).toHaveLength(0);
    expect(await q(`select 1 from service_extensions e join customers c on c.id = e.customer_id where c.area = 'Zone-A' and e.tenant_id = $1`, [t.tenantId])).toHaveLength(500);
  }, 120_000);

  it('one failure leaves the others alone', async () => {
    const [a, b] = [await customer({ area: 'Old' }), await customer({ area: 'Old' })];
    const { body } = await ask({ ids: [a, b] }, { action: 'area', area: 'New' });
    const made = (await post('', body).expect(201)).body;
    const inner = svc as unknown as { apply: (...x: unknown[]) => Promise<object> };
    const real = inner.apply.bind(svc);
    const spy = jest.spyOn(inner, 'apply').mockImplementation(async (...x) => {
      const r = await real(...x);
      if ((x[2] as { customerId: string }).customerId === a) throw new Error('boom');
      return r;
    });
    const d = await run(made.id);
    spy.mockRestore();
    expect(d.counts).toMatchObject({ done: 1, failed: 1 });
    expect((await cust(a)).area).toBe('Old');
    expect((await cust(b)).area).toBe('New');
  });

  it('the only person at an ISP approves their own, after confirming it is them', async () => {
    const solo = await setupTenant(ctx);
    const c = await createCustomer(ctx, solo, solo.planId);
    await q(`update subscriptions set status = 'active', expires_at = now() + interval '10 days' where customer_id = $1`, [c.id]);
    await stepUp(ctx, solo.ownerToken, solo.ownerEmail);
    const { body } = await ask({ ids: [c.id] }, { action: 'expiry', mode: 'add', days: 1 }, {}, solo.ownerToken);
    const made = (await post('', body, solo.ownerToken).expect(201)).body;
    expect(made.status).toBe('requested');
    expect((await post(`/${made.id}/approve`, {}, solo.ownerToken).expect(200)).body.status).toBe('approved');
    await svc.process(solo.tenantId, made.id);
    expect((await ctx.http().get(`/customer-changes/${made.id}`).set(auth(solo.ownerToken)).expect(200)).body).toMatchObject({ status: 'done', counts: { done: 1 } });
  });

  it('more than 500, too late to undo, no permission, and another ISP', async () => {
    await many(501, 'Zone-B');
    expect((await post('/preview', { who: { filter: { area: 'Zone-B' } }, params: { action: 'area', area: 'X' } }).expect(422)).body.error).toBe('BULK_TOO_MANY');
    const a = await customer({ area: 'Old' });
    const { body } = await ask({ ids: [a] }, { action: 'area', area: 'New' });
    const made = (await post('', body).expect(201)).body;
    await run(made.id);
    await q(`update bulk_changes set finished_at = now() - interval '25 hours' where id = $1`, [made.id]);
    expect((await post(`/${made.id}/undo`, {}).expect(409)).body.error).toBe('BULK_UNDO_LATE');

    const agent = await inviteStaff(ctx, t, 'customer_service');
    await post('/preview', { who: { ids: [a] }, params: { action: 'area', area: 'X' } }, agent.token).expect(403);
    const t2 = await setupTenant(ctx);
    await ctx.http().get(`/customer-changes/${made.id}`).set(auth(t2.ownerToken)).expect(404);
    expect((await post('/preview', { who: { ids: [a] }, params: { action: 'area', area: 'X' } }, t2.ownerToken).expect(422)).body.error).toBe('BULK_EMPTY');
  });

  it('the customers list finds people by package, area and expiry', async () => {
    const find = async (query: string) => (await ctx.http().get(`/customers?${query}`).set(auth(t.ownerToken)).expect(200)).body.meta.total as number;
    expect(await find('area=Zone-A')).toBe(500);
    expect(await find(`area=Zone-A&planId=${dear}`)).toBe(0);
    expect(await find('area=Zone-A&expiry=later')).toBe(500);
    const areas = (await ctx.http().get('/customers/areas').set(auth(t.ownerToken)).expect(200)).body.data as { area: string; customers: number }[];
    expect(areas).toContainEqual({ area: 'Zone-B', customers: 501 });
  });
});
