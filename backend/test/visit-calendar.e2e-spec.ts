import { HubClient } from '../src/network/hub.client';
import type { SmsJob } from '../src/messaging/messaging.service';
import { getRedis } from '../src/infra/redis';
import { auth, createCustomer, createTestContext, inviteStaff, inviteStaffWithRoles, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

const DAY = 86_400_000;
const dayOf = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
/** A Nairobi clock time, so many days from today. */
const at = (plusDays: number, time: string) => new Date(`${dayOf(new Date(Date.now() + plusDays * DAY))}T${time}:00+03:00`).toISOString();

describe('Visit calendar, missed visits and customers asking for another time (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let tech: { id: string; token: string; email: string };
  let other: { id: string; token: string; email: string };
  let cs: { id: string; token: string; email: string };
  /** jobs.work only: sees nothing but their own. */
  let field: { id: string; token: string; email: string };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    tech = await inviteStaff(ctx, a, 'tech_support');
    other = await inviteStaff(ctx, a, 'tech_support');
    cs = await inviteStaff(ctx, a, 'customer_service');
    field = await staffWith(['jobs.work']);
    await ctx.admin.query(`update staff_users set full_name = 'Peter Mwangi', phone = '254711000444' where id = $1`, [tech.id]);
  });
  afterAll(() => ctx.close());

  /** Somebody with a role of these permissions and no others. */
  const staffWith = async (permissions: string[]) => {
    const roles = (await ctx.http().get('/roles').set(auth(a.ownerToken)).expect(200)).body.data as { id: string; slug: string }[];
    const role = await ctx.http().post('/roles/clone').set(auth(a.ownerToken)).send({ sourceRoleId: roles.find((r) => r.slug === 'marketing')!.id, name: uniq('Role ') }).expect(201);
    await ctx.http().put(`/roles/${role.body.id}/permissions`).set(auth(a.ownerToken)).send({ permissions }).expect(200);
    return inviteStaffWithRoles(ctx, a, [role.body.id as string]);
  };

  const owner = () => auth(a.ownerToken);
  const sms = (to: string) => ctx.queue.jobs.filter((j) => j.name === 'sms' && (j.data as SmsJob).to === to).map((j) => String((j.data as SmsJob).message));
  const make = async (body: Record<string, unknown>) => (await ctx.http().post('/jobs').set(owner()).send({ type: 'repair', title: 'No signal', ...body }).expect(201)).body;
  const calendar = async (token: string, q = '') => (await ctx.http().get(`/jobs/calendar${q}`).set(auth(token)).expect(200)).body;
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it('puts visits on Nairobi days and warns about clashes', async () => {
    const day = dayOf(new Date(Date.now() + 3 * DAY));
    const next = dayOf(new Date(Date.now() + 4 * DAY));
    const late = await make({ assigneeId: tech.id, scheduledStart: at(3, '23:30'), scheduledEnd: at(4, '00:30') });
    const first = await make({ assigneeId: tech.id, scheduledStart: at(4, '00:15') });
    const before = await make({ assigneeId: other.id, scheduledStart: at(3, '00:00'), scheduledEnd: at(3, '01:00') });
    const nobody = await make({ scheduledStart: at(3, '10:00') });
    const noTime = await make({ assigneeId: tech.id });
    await ctx.admin.query(`update staff_users set status = 'suspended' where id = $1`, [other.id]);

    const d3 = await calendar(cs.token, `?from=${day}&days=1`);
    expect(d3).toMatchObject({ from: day, days: 1, ownOnly: false });
    // 00:00 to 01:00 is 21:00 to 22:00 the day before in UTC: it is still this day's.
    expect(ids(d3.visits)).toEqual(expect.arrayContaining([late.id, before.id, nobody.id]));
    expect(ids(d3.visits)).not.toContain(first.id);
    // The clash is with a visit on the next day, outside this view.
    expect(d3.visits.find((v: { id: string }) => v.id === late.id).clashesWith).toEqual([first.ref]);
    expect(d3.visits.find((v: { id: string }) => v.id === nobody.id)).toMatchObject({ assigneeId: null, clashesWith: [] });
    expect(ids(d3.needsTime)).toContain(noTime.id);
    // People who can be given visits, and somebody who left but still has one.
    expect(ids(d3.technicians)).toEqual(expect.arrayContaining([tech.id, field.id, other.id]));
    expect(ids(d3.technicians)).not.toContain(cs.id);
    await ctx.admin.query(`update staff_users set status = 'active' where id = $1`, [other.id]);

    const d4 = await calendar(a.ownerToken, `?from=${next}&days=1`);
    expect(ids(d4.visits)).toEqual(expect.arrayContaining([late.id, first.id]));
    expect(ids(d4.visits)).not.toContain(before.id);

    await ctx.http().get('/jobs/calendar?from=2027-02-31').set(owner()).expect(400);
    await ctx.http().get('/jobs/calendar?days=30').set(owner()).expect(400);
  });

  it('shows a technician without the wider permission only their own, and another ISP nothing', async () => {
    const mine = await make({ assigneeId: field.id, scheduledStart: at(3, '12:00') });
    const theirs = await make({ assigneeId: tech.id, scheduledStart: at(3, '12:00') });
    const own = await calendar(field.token);
    expect(own.ownOnly).toBe(true);
    expect(ids(own.visits)).toEqual([mine.id]);
    expect(own.needsTime).toEqual([]);
    expect(ids(own.technicians)).toEqual([field.id]);
    expect(JSON.stringify(own)).not.toContain(theirs.id);
    const foreign = await calendar(b.ownerToken);
    expect(foreign).toMatchObject({ visits: [], needsTime: [], asks: [], late: [] });
    const marketing = await inviteStaff(ctx, a, 'marketing');
    await ctx.http().get('/jobs/calendar').set(auth(marketing.token)).expect(403);
  });

  it('moves a visit: the technician gets one message per change, and a clash is a warning only', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const other1 = await make({ assigneeId: tech.id, scheduledStart: at(5, '09:00'), scheduledEnd: at(5, '11:00') });
    const j = await make({ customerId: c.id, assigneeId: tech.id, scheduledStart: at(6, '09:00'), scheduledEnd: at(6, '10:00') });
    const count = () => sms('254711000444').filter((m) => m.includes(j.ref)).length;
    expect(count()).toBe(1);
    const time = { scheduledStart: at(5, '10:00'), scheduledEnd: at(5, '12:00') };
    await ctx.http().patch(`/jobs/${j.id}`).set(auth(tech.token)).send(time).expect(403);
    const moved = await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send(time).expect(200);
    expect(moved.body).toMatchObject({ scheduledStart: time.scheduledStart, clashes: [{ ref: other1.ref }] });
    // Saved twice by a slow connection: no second message.
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send(time).expect(200);
    expect(count()).toBe(2);
    expect(sms('254711000444').filter((m) => m.includes(j.ref))[1]).toMatch(/^New time: JOB-/);
    const notes = await ctx.admin.query(`select body from notifications where customer_id = $1 and title = 'Your visit time'`, [c.id]);
    expect(notes.rows).toHaveLength(1);
    expect(notes.rows[0].body).toContain('10:00 to 12:00');
    expect(sms(c.phone)).toEqual([]);

    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ scheduledEnd: at(5, '08:00') }).expect(422);
    // To another technician and back again: each is told, and so is the one who loses it.
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ assigneeId: other.id }).expect(200);
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ assigneeId: tech.id }).expect(200);
    expect(count()).toBe(4);
    expect(sms('254711000444').filter((m) => m.includes(j.ref))[2]).toContain('You do not need to go');
    await ctx.http().post(`/jobs/${j.id}/status`).set(auth(tech.token)).send({ status: 'en_route' }).expect(201);
    expect((await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ scheduledStart: at(7, '09:00'), scheduledEnd: null }).expect(409)).body.error).toBe('JOB_UNDERWAY');
    await ctx.http().patch(`/jobs/${j.id}`).set(auth(b.ownerToken)).send(time).expect(404);
  });

  it('records a missed visit once, with its reason, and books the next one', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const j = await make({ customerId: c.id, assigneeId: tech.id, scheduledStart: at(2, '09:00') });
    const miss = (token: string, body: Record<string, unknown>) => ctx.http().post(`/jobs/${j.id}/missed`).set(auth(token)).send(body);
    expect((await miss(tech.token, { reason: 'Nobody home' }).expect(409)).body.error).toBe('JOB_NOT_STARTED');
    await ctx.admin.query(`update jobs set scheduled_start = now() - interval '3 hours' where id = $1`, [j.id]);
    expect(ids((await calendar(cs.token)).late)).toContain(j.id);
    await miss(tech.token, { reason: '' }).expect(400);
    await miss(other.token, { reason: 'Nobody home' }).expect(403);
    await miss(tech.token, { reason: 'Nobody home', scheduledStart: at(2, '09:00') }).expect(403);
    await ctx.http().post(`/jobs/${j.id}/missed`).set(auth(b.ownerToken)).send({ reason: 'Nobody home' }).expect(404);

    const [x, y] = await Promise.all([miss(tech.token, { reason: 'Nobody home' }), miss(tech.token, { reason: 'Nobody home' })]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const d = (await ctx.http().get(`/jobs/${j.id}`).set(owner()).expect(200)).body;
    expect(d).toMatchObject({ status: 'scheduled', scheduledStart: null, missedCount: 1, missedReason: 'Nobody home' });
    expect(d.events.filter((e: { type: string }) => e.type === 'missed')).toEqual([expect.objectContaining({ body: 'Nobody home', data: expect.objectContaining({ start: expect.any(String) }) })]);

    // Second try: the technician goes, and the customer hears "on the way" for this trip too.
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ scheduledStart: at(1, '09:00') }).expect(200);
    await ctx.http().post(`/jobs/${j.id}/status`).set(auth(tech.token)).send({ status: 'en_route' }).expect(201);
    const way = () => sms(c.phone).filter((m) => m.includes('is on the way')).length;
    expect(way()).toBe(1);
    const again = await miss(a.ownerToken, { reason: 'Gate locked', scheduledStart: at(3, '14:00'), scheduledEnd: at(3, '16:00'), assigneeId: other.id }).expect(201);
    expect(again.body).toMatchObject({ status: 'scheduled', missedCount: 2, enRouteAt: null, assignee: { id: other.id }, scheduledStart: at(3, '14:00') });
    expect(sms(c.phone).some((m) => m.includes('14:00 to 16:00'))).toBe(true);
    await ctx.http().post(`/jobs/${j.id}/status`).set(auth(other.token)).send({ status: 'en_route' }).expect(201);
    expect(way()).toBe(2);
  });

  it('lets a customer ask for another time, and staff answer once', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const neighbour = await createCustomer(ctx, a, a.planId);
    const sub = await subscriberLogin(ctx, a, c.phone);
    const nosy = await subscriberLogin(ctx, a, neighbour.phone);
    const j = await make({ customerId: c.id, assigneeId: tech.id, scheduledStart: at(3, '09:00'), scheduledEnd: at(3, '11:00') });
    const want = { start: at(4, '14:00'), end: at(4, '17:00'), note: 'I work mornings' };
    const ask = (token: string, body: Record<string, unknown>) => ctx.http().post(`/me/jobs/${j.id}/time-request`).set(auth(token)).send(body);
    await ask(nosy, want).expect(404);
    await ask(a.ownerToken, want).expect(403);
    await ask(sub, { start: at(-1, '09:00'), end: at(-1, '11:00') }).expect(422);
    await ask(sub, { start: at(3, '09:00'), end: at(3, '11:00') }).expect(409);
    await ask(sub, want).expect(201);
    await ask(sub, want).expect(201);
    const mine = (await ctx.http().get('/me/jobs').set(auth(sub)).expect(200)).body[0];
    // Nothing is promised: the visit is where it was.
    expect(mine).toMatchObject({ scheduledStart: at(3, '09:00'), canAskTime: true, asked: { status: 'waiting', start: want.start } });
    const asked = await ctx.admin.query(`select 1 from job_events where job_id = $1 and type = 'time_asked'`, [j.id]);
    expect(asked.rows).toHaveLength(1);
    expect((await calendar(cs.token)).asks).toEqual(expect.arrayContaining([expect.objectContaining({ id: j.id, asked: expect.objectContaining({ note: 'I work mornings' }) })]));

    const answer = (token: string, body: Record<string, unknown>) => ctx.http().post(`/jobs/${j.id}/time-request`).set(auth(token)).send(body);
    await answer(tech.token, { accept: true }).expect(403);
    await answer(b.ownerToken, { accept: true }).expect(404);
    const [x, y] = await Promise.all([answer(a.ownerToken, { accept: true }), answer(a.ownerToken, { accept: true })]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const d = (await ctx.http().get(`/jobs/${j.id}`).set(owner()).expect(200)).body;
    expect(d).toMatchObject({ scheduledStart: want.start, scheduledEnd: want.end, asked: { status: 'accepted' } });
    expect(sms(c.phone).filter((m) => m.includes('14:00 to 17:00'))).toHaveLength(1);

    await ask(sub, { start: at(5, '08:00'), end: at(5, '12:00') }).expect(201);
    const no = await answer(a.ownerToken, { accept: false, reply: 'We are in Thika that day.' }).expect(201);
    expect(no.body).toMatchObject({ scheduledStart: want.start, asked: { status: 'declined', reply: 'We are in Thika that day.' } });
    expect(sms(c.phone).at(-1)).toContain('We are in Thika that day.');

    // Staff pick a third time instead: the open request is answered by that.
    await ask(sub, { start: at(6, '08:00'), end: at(6, '12:00') }).expect(201);
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ scheduledStart: at(6, '13:00'), scheduledEnd: at(6, '15:00') }).expect(200);
    await answer(a.ownerToken, { accept: true }).expect(409);
    // Once the technician has left, it is too late.
    await ctx.http().post(`/jobs/${j.id}/status`).set(auth(tech.token)).send({ status: 'en_route' }).expect(201);
    await ask(sub, want).expect(409);
  });

  it('counts waiting requests in the menu of those who plan visits, and tells a technician who loses a visit', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const sub = await subscriberLogin(ctx, a, c.phone);
    const j = await make({ customerId: c.id, assigneeId: tech.id, scheduledStart: at(3, '09:00'), scheduledEnd: at(3, '11:00') });
    const badge = async (token: string) => ((await ctx.http().get('/live/nav-counts').set(auth(token)).expect(200)).body.counts as Record<string, number>)['/admin/jobs'];
    const clear = async () => getRedis()?.del(`navc:${a.tenantId}`);
    await clear();
    const before = { owner: await badge(a.ownerToken), tech: await badge(tech.token) };
    await ctx.http().post(`/me/jobs/${j.id}/time-request`).set(auth(sub)).send({ start: at(4, '14:00'), end: at(4, '17:00') }).expect(201);
    await clear();
    expect(await badge(a.ownerToken)).toBe(before.owner + 1);
    expect(await badge(tech.token)).toBe(before.tech);

    const lost = () => sms('254711000444').filter((m) => m.includes(`${j.ref} `) && /no longer yours|was cancelled/.test(m));
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ assigneeId: field.id }).expect(200);
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ assigneeId: field.id }).expect(200);
    expect(lost()).toEqual([expect.stringContaining('is no longer yours. You do not need to go.')]);
    await ctx.http().patch(`/jobs/${j.id}`).set(owner()).send({ assigneeId: tech.id }).expect(200);
    await ctx.http().post(`/jobs/${j.id}/status`).set(owner()).send({ status: 'cancelled' }).expect(201);
    expect(lost()).toHaveLength(2);
    expect(lost()[1]).toContain('was cancelled');
  });

  it('refuses a time that passed while the request waited', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const sub = await subscriberLogin(ctx, a, c.phone);
    const j = await make({ customerId: c.id });
    await ctx.http().post(`/me/jobs/${j.id}/time-request`).set(auth(sub)).send({ start: at(2, '08:00'), end: at(2, '12:00') }).expect(201);
    await ctx.admin.query(`update jobs set asked_start = now() - interval '1 hour', asked_end = now() where id = $1`, [j.id]);
    expect((await ctx.http().post(`/jobs/${j.id}/time-request`).set(owner()).send({ accept: true }).expect(409)).body.error).toBe('ASK_PASSED');
    await ctx.http().post(`/jobs/${j.id}/time-request`).set(owner()).send({ accept: false }).expect(201);
  });
});
