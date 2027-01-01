import type { SmsJob } from '../src/messaging/messaging.service';
import { IncidentsService } from '../src/incidents/incidents.service';
import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

describe('Outage messages: one at the start, one when it is fixed (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows as T[];
  const own = () => auth(a.ownerToken);
  const titles = async (id: string) => (await q<{ title: string }>(`select title from notifications where customer_id = $1 and type = 'outage' order by created_at, id`, [id])).map((r) => r.title);
  const sms = (phone: string) => ctx.queue.jobs.filter((j) => j.name === 'sms' && j.data.to === phone).map((j) => (j.data as unknown as SmsJob).message);
  const prefs = (p: Record<string, unknown>) => ctx.http().put('/incidents/settings').set(own()).send({ notifyInApp: false, notifySms: false, pageOnCall: false, ...p }).expect(200);

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(() => ctx.close());

  /** An outage that is not confirmed yet, covering these customers. */
  async function incident(ids: string[]) {
    const [i] = await q<{ id: string }>(
      `insert into incidents (tenant_id, number, scope, signal, title, status, customer_impact, affected_count, started_at)
       values ($1, (select coalesce(max(number), 0) + 1 from incidents where tenant_id = $1), 'manual', 'manual', 'Fibre cut', 'suspected', true, $2, now() - interval '20 minutes') returning id`,
      [a.tenantId, ids.length],
    );
    for (const id of ids) await q(`insert into incident_affected (incident_id, tenant_id, customer_id) values ($1, $2, $3)`, [i.id, a.tenantId, id]);
    return i.id;
  }
  const move = (id: string, body: Record<string, unknown>) => ctx.http().patch(`/incidents/${id}`).set(own()).send(body).expect(200);
  const notify = async (id: string) => (await ctx.http().post(`/incidents/${id}/notify`).set(own()).send({ inApp: true, sms: true }).expect(201)).body;
  const estimate = async (id: string) => (await ctx.http().get(`/incidents/${id}/notify-estimate`).set(own()).expect(200)).body;
  const hours = (n: number) => new Date(Math.floor(Date.now() / 60_000) * 60_000 + n * 3_600_000).toISOString();

  it('sends again only for a changed time, shows who and how much first, and says once that it is fixed', async () => {
    await prefs({});
    const c = await createCustomer(ctx, a, a.planId);
    const d = await createCustomer(ctx, a, a.planId);
    const id = await incident([c.id, d.id]);
    await move(id, { status: 'confirmed' });
    expect(await titles(c.id)).toEqual([]);

    const first = await estimate(id);
    expect(first).toMatchObject({ recipients: 2, update: false, alreadyTold: 0, knowElsewhere: 0, costKes: expect.any(Number) });
    expect(first.costKes).toBeGreaterThan(0);
    // Two people press Send at the same moment.
    const both = await Promise.all([notify(id), notify(id)]);
    expect(both.map((r) => r.sent).sort()).toEqual([0, 2]);

    // Other words, same time: nobody is told twice. Somebody added later gets the message.
    await move(id, { publicMessage: 'A fibre cable was cut. The crew is on it.' });
    expect(await estimate(id)).toMatchObject({ recipients: 0, alreadyTold: 2, costKes: 0 });
    expect((await notify(id)).sent).toBe(0);
    const e = await createCustomer(ctx, a, a.planId);
    await q(`insert into incident_affected (incident_id, tenant_id, customer_id) values ($1, $2, $3)`, [id, a.tenantId, e.id]);
    expect((await notify(id)).sent).toBe(1);

    // Saving a time sends nothing by itself.
    await move(id, { eta: hours(3) });
    expect(sms(c.phone)).toHaveLength(1);
    const update = await estimate(id);
    expect(update).toMatchObject({ recipients: 3, update: true });
    expect(update.message).toMatch(/^A fibre cable was cut\. The crew is on it\. We now expect it fixed by \d\d:\d\d/);
    expect((await notify(id)).sent).toBe(3);
    expect((await notify(id)).sent).toBe(0);
    expect(sms(c.phone)).toHaveLength(2);

    await move(id, { status: 'resolved' });
    for (const x of [c, d]) expect(await titles(x.id)).toEqual(['Service interruption', 'Service interruption: new time', 'Service restored']);
    // Told by SMS, so the good news comes by SMS too, although automatic SMS is off.
    expect(sms(c.phone)).toHaveLength(3);
    expect(sms(c.phone)[2]).toContain('Service is back');
  });

  it('who was told in the app alone can still get the SMS, once', async () => {
    await prefs({ notifyInApp: true });
    const c = await createCustomer(ctx, a, a.planId);
    const id = await incident([c.id]);
    await move(id, { status: 'confirmed' });
    expect(sms(c.phone)).toEqual([]);
    expect(await estimate(id)).toMatchObject({ recipients: 0, smsOnly: 1, alreadyTold: 1 });
    const [x, y] = await Promise.all([notify(id), notify(id)]);
    expect([x.sent, y.sent].sort()).toEqual([0, 1]);
    expect(sms(c.phone)).toHaveLength(1);
    expect(await titles(c.id)).toEqual(['Service interruption']);
    await move(id, { status: 'resolved' });
  });

  it('two outages at once: one message, and "fixed" only when both are over', async () => {
    await prefs({ notifyInApp: true, notifySms: true });
    const c = await createCustomer(ctx, a, a.planId);
    const onlyTwo = await createCustomer(ctx, a, a.planId);
    const [one, two] = [await incident([c.id]), await incident([c.id, onlyTwo.id])];
    const svc = ctx.app.get(IncidentsService);
    // Confirmed by two workers in the same second.
    await Promise.all([svc.confirm(a.tenantId, one, { type: 'system' }), svc.confirm(a.tenantId, two, { type: 'system' })]);
    expect(await titles(c.id)).toEqual(['Service interruption']);
    expect(await titles(onlyTwo.id)).toEqual(['Service interruption']);
    expect(sms(c.phone)).toHaveLength(1);

    await move(one, { status: 'resolved' });
    expect(await titles(c.id)).toEqual(['Service interruption']);
    await Promise.all([svc.resolve(a.tenantId, two, { type: 'system' }), svc.resolve(a.tenantId, two, { type: 'system' })]);
    expect(await titles(c.id)).toEqual(['Service interruption', 'Service restored']);
    expect(await titles(onlyTwo.id)).toEqual(['Service interruption', 'Service restored']);
    expect(sms(c.phone)).toHaveLength(2);

    // The next outage is a new one.
    const three = await incident([c.id]);
    await move(three, { status: 'confirmed' });
    expect(await titles(c.id)).toHaveLength(3);
    await move(three, { status: 'resolved' });
    expect(await titles(c.id)).toHaveLength(4);
  });

  it('a second outage nobody was messaged about still holds back "fixed" until it ends', async () => {
    await prefs({ notifyInApp: true });
    const c = await createCustomer(ctx, a, a.planId);
    const one = await incident([c.id]);
    await move(one, { status: 'confirmed' });
    const suspected = await incident([c.id]);
    await move(one, { status: 'resolved' });
    expect(await titles(c.id)).toEqual(['Service interruption']);
    await ctx.app.get(IncidentsService).resolve(a.tenantId, suspected, { type: 'system' });
    expect(await titles(c.id)).toEqual(['Service interruption', 'Service restored']);
  });

  it('an outage that was running during the update: told before, so not told again, and hears the end', async () => {
    await prefs({ notifyInApp: true });
    const c = await createCustomer(ctx, a, a.planId);
    const id = await incident([c.id]);
    await q(`update incidents set status = 'confirmed', notified_at = now() where id = $1`, [id]);
    await q(`insert into notifications (tenant_id, customer_id, type, title, body, dedupe_key) values ($1, $2, 'outage', 'Service interruption', 'x', $3)`, [a.tenantId, c.id, `inc:${id}:open:abc123:${c.id}`]);
    expect(await estimate(id)).toMatchObject({ recipients: 0, alreadyTold: 1 });
    await move(id, { status: 'resolved' });
    expect(await titles(c.id)).toEqual(['Service interruption', 'Service restored']);
  });

  it('nobody who was not told hears that it is fixed; other roles and ISPs cannot send', async () => {
    await prefs({});
    const c = await createCustomer(ctx, a, a.planId);
    const id = await incident([c.id]);
    await move(id, { status: 'confirmed' });
    const cs = await inviteStaff(ctx, a, 'customer_service');
    await ctx.http().post(`/incidents/${id}/notify`).set(auth(cs.token)).send({ inApp: true, sms: true }).expect(403);
    await ctx.http().get(`/incidents/${id}/notify-estimate`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().post(`/incidents/${id}/notify`).set(auth(b.ownerToken)).send({ inApp: true, sms: true }).expect(404);
    await move(id, { status: 'resolved' });
    expect(await titles(c.id)).toEqual([]);
  });
});
