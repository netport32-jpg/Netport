import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { RenewalRemindersService } from '../src/billing/renewal-reminders.service';
import { OffersService } from '../src/marketing/offers.service';
import { MessagingService, type SmsJob } from '../src/messaging/messaging.service';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The day after tomorrow in Nairobi: every moment below is on that day, whenever this runs. */
const D = new Date(Date.now() + 2 * DAY + 3 * HOUR).toISOString().slice(0, 10);
const at = (time: string, days = 0) => new Date(new Date(`${D}T${time}:00+03:00`).getTime() + days * DAY);
const DEFAULTS = { before: [3, 1], after: [], quiet: true, quietFrom: 20, quietTo: 7 };

describe('Payment reminders: chosen days, quiet hours and outages (e2e)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;
  let cycle: BillingCycleProcessor;
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows as T[];
  const run = (now: Date) => cycle.runTenant(t.tenantId, now);
  const save = (p: Record<string, unknown>) => ctx.http().put('/reminders/settings').set(auth(t.ownerToken)).send({ ...DEFAULTS, ...p });
  const sms = (phone: string) => ctx.queue.jobs.filter((j) => j.name === 'sms' && j.data.to === phone).map((j) => j.data as unknown as SmsJob);
  /** Kinds of reminders sent, oldest first. */
  const sent = async (id: string) => (await q<{ k: string }>(`select split_part(dedupe_key, ':', 4) k from notifications where customer_id = $1 and dedupe_key like 'expiry:%' order by created_at, id`, [id])).map((r) => r.k);

  async function customer(endsAt: Date, o: { status?: string; autoRenew?: boolean; startedAt?: Date; planId?: string } = {}) {
    // Without a package first: adding one here would also make an open bill.
    const c = await createCustomer(ctx, t);
    await q(`update customers set status = $2 where id = $1`, [c.id, o.status === 'expired' ? 'expired' : 'active']);
    await q(
      `insert into subscriptions (tenant_id, customer_id, plan_id, status, expires_at, auto_renew, started_at, last_renewed_at) values ($1, $2, $3, $4, $5, $6, $7, $7)
       on conflict (tenant_id, customer_id) do update set status = excluded.status, expires_at = excluded.expires_at, auto_renew = excluded.auto_renew, started_at = excluded.started_at, last_renewed_at = excluded.last_renewed_at`,
      [t.tenantId, c.id, o.planId ?? t.planId, o.status ?? 'active', endsAt, o.autoRenew ?? true, o.startedAt ?? new Date(endsAt.getTime() - 30 * DAY)],
    );
    return c;
  }
  const credit = (id: string, amount: number) => ctx.http().post(`/customers/${id}/credit`).set(auth(t.ownerToken)).send({ amount, note: 'cash' }).expect(201);
  async function outage(ids: string[]) {
    const [i] = await q<{ id: string }>(
      `insert into incidents (tenant_id, number, scope, signal, title, status, customer_impact, pause_suspensions, started_at) values ($1, (select coalesce(max(number), 0) + 1000 from incidents where tenant_id = $1), 'manual', 'manual', 'Fibre cut', 'confirmed', true, false, now()) returning id`,
      [t.tenantId],
    );
    for (const id of ids) await q(`insert into incident_affected (incident_id, tenant_id, customer_id) values ($1, $2, $3)`, [i.id, t.tenantId, id]);
    return i.id;
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    // Cheap enough that the credit given below stays under what one person may add in a day.
    t = await setupTenant(ctx, { planPrice: 1000 });
    other = await setupTenant(ctx);
    cycle = ctx.app.get(BillingCycleProcessor);
    await ctx.http().patch('/tenant/config').set(auth(t.ownerToken)).send({ notificationPrefs: { enableSmsRenewals: true, enableInApp: true } }).expect(200);
  });
  beforeEach(() => save({}).expect(200));
  afterAll(() => ctx.close());

  it('sends what it always sent until the ISP chooses other days', async () => {
    expect((await ctx.http().get('/reminders/settings').set(auth(other.ownerToken)).expect(200)).body).toEqual(DEFAULTS);
    const week = await customer(at('12:00', 6));
    const soon = await customer(at('12:00', 2.5));
    const tomorrow = await customer(at('12:00', 0.9));
    const today = await customer(at('18:00'));
    const ended = await customer(at('12:00', -1.5), { status: 'expired' });
    // No automatic renewal and no open bill: never reminded until now, and still not.
    const byHand = await customer(at('12:00', 2), { autoRenew: false });
    await run(at('12:00'));
    await run(at('12:15'));
    expect(await sent(week.id)).toEqual([]);
    expect(await sent(soon.id)).toEqual(['3d']);
    expect(await sent(tomorrow.id)).toEqual(['1d']);
    expect(await sent(today.id)).toEqual(['1d']);
    expect(await sent(ended.id)).toEqual([]);
    expect(await sent(byHand.id)).toEqual([]);
    expect(sms(soon.phone)).toHaveLength(1);
  });

  it('sends on the chosen days, with what is left to pay after credit', async () => {
    await save({ before: [7, 5, 2, 0], after: [3, 1] }).expect(200);
    const c = Object.fromEntries(
      await Promise.all([
        ['7d', 6.5], ['5d', 4], ['2d', 1.5], ['0d', 0.2], ['after1d', -1.5], ['after3d', -3.5], ['late', -6],
      ].map(async ([k, days]) => [k, await customer(at('12:00', days as number), { status: (days as number) < 0 ? 'expired' : 'active', autoRenew: false })])),
    ) as Record<string, { id: string; phone: string }>;
    await credit(c['7d'].id, 400);
    await run(at('12:00'));
    for (const k of ['7d', '5d', '2d', '0d', 'after1d', 'after3d']) expect([k, await sent(c[k].id)]).toEqual([k, [k]]);
    expect(await sent(c.late.id)).toEqual([]);
    expect(sms(c['7d'].phone)[0].message).toMatch(/Home 10 ends .*Left to pay: KES 600 \(Paybill \d+ \/ /);
    expect(sms(c.after1d.phone)[0].message).toMatch(/Home 10 ended .*Left to pay to get back online: KES 1,000/);
  });

  it('leaves out who has nothing to pay, was deleted, or can only be switched on by staff', async () => {
    await save({ before: [2], after: [1] }).expect(200);
    const covered = await customer(at('12:00', 1.5), { autoRenew: false });
    await credit(covered.id, t.planPrice);
    const gone = await customer(at('12:00', 1.5));
    await q(`update customers set deleted_at = now() where id = $1`, [gone.id]);
    const banned = await customer(at('12:00', 1.5));
    await q(`update customers set status = 'suspended', suspension_reason = 'abuse' where id = $1`, [banned.id]);
    // A short package bought just now: "it ends in 2 days" says nothing new.
    const fresh = await customer(at('12:00', 2), { startedAt: at('11:00') });
    await run(at('12:00'));
    for (const c of [covered, gone, banned, fresh]) expect(await sent(c.id)).toEqual([]);
  });

  it('"same day" is the day in Nairobi, also around midnight', async () => {
    await save({ before: [0], quiet: false }).expect(200);
    const c = await customer(at('23:30'));
    await run(at('23:59', -1));
    expect(await sent(c.id)).toEqual([]);
    await run(at('00:00'));
    expect(await sent(c.id)).toEqual(['0d']);
    const early = await customer(at('00:10', 1));
    await run(at('23:50'));
    expect(await sent(early.id)).toEqual([]);
  });

  it('waits for the morning, then asks only those who still have to pay', async () => {
    const offers = jest.spyOn(ctx.app.get(OffersService), 'notifyEligible');
    const pays = await customer(at('22:00', 2));
    const waits = await customer(at('22:00', 2));
    for (const time of ['20:00', '23:59']) await run(at(time, -1));
    for (const time of ['00:00', '06:59']) await run(at(time));
    expect(await sent(waits.id)).toEqual([]);
    expect(offers).not.toHaveBeenCalled();
    // Nothing is kept in memory: whichever server runs at 07:00 finds them, and sees who paid meanwhile.
    await credit(pays.id, t.planPrice);
    await run(at('07:00'));
    expect(await sent(waits.id)).toEqual(['3d']);
    expect(await sent(pays.id)).toEqual([]);
    expect(offers).toHaveBeenCalledTimes(1);
    offers.mockRestore();
  });

  it('does not ask somebody who paid, or whose service was paused, after the list was read', async () => {
    const reminders = ctx.app.get(RenewalRemindersService);
    const c = await customer(at('12:00', 2));
    const [sub] = await q<{ id: string; expires_at: Date }>(`select * from subscriptions where customer_id = $1`, [c.id]);
    const target = { sub: { id: sub.id, customerId: c.id, status: 'active', expiresAt: sub.expires_at } as never, phone: c.phone, fullName: 'Jane', accountNumber: c.accountNumber, planName: 'Home 10' };
    await q(`update subscriptions set status = 'paused' where id = $1`, [sub.id]);
    expect(await reminders.remind(t.tenantId, target, '2d', '', undefined, { onlyBilled: false })).toBe(false);
    await q(`update subscriptions set status = 'active', expires_at = expires_at + interval '30 days' where id = $1`, [sub.id]);
    expect(await reminders.remind(t.tenantId, target, '2d', '', undefined, { onlyBilled: false })).toBe(false);
    expect(sms(c.phone)).toEqual([]);
  });

  it('never repeats or piles up when the days are changed in between, or two workers run at once', async () => {
    const c = await customer(at('12:00', 2.6));
    await Promise.all([run(at('12:00')), run(at('12:00')), run(at('12:00'))]);
    expect(await sent(c.id)).toEqual(['3d']);
    expect(sms(c.phone)).toHaveLength(1);
    await q(`update notifications set created_at = $2 where customer_id = $1`, [c.id, at('12:00')]);
    // An earlier day chosen now is not caught up, and another one waits until half a day has passed.
    await save({ before: [7, 5] }).expect(200);
    await run(at('13:00'));
    await q(`update subscriptions set expires_at = expires_at - interval '18 hours' where customer_id = $1`, [c.id]);
    await q(`update notifications set dedupe_key = (select 'expiry:' || s.id || ':' || to_char(s.expires_at at time zone 'Africa/Nairobi', 'YYYY-MM-DD') || ':3d' from subscriptions s where s.customer_id = $1) where customer_id = $1`, [c.id]);
    await save({ before: [2] }).expect(200);
    await run(at('19:00'));
    expect(await sent(c.id)).toEqual(['3d']);
    await run(at('08:00', 1));
    expect((await sent(c.id)).sort()).toEqual(['2d', '3d']);
  });

  it('asks nobody for money during an outage, and afterwards only if it still helps', async () => {
    const pays = await customer(at('12:00', 2));
    const owes = await customer(at('12:00', 2));
    const over = await customer(at('13:00'));
    const id = await outage([pays.id, owes.id, over.id]);
    await run(at('12:00'));
    for (const c of [pays, owes, over]) expect(await sent(c.id)).toEqual([]);
    await credit(pays.id, t.planPrice);
    await q(`update incidents set status = 'resolved', resolved_at = now() where id = $1`, [id]);
    await run(at('14:00'));
    expect(await sent(owes.id)).toEqual(['3d']);
    expect(await sent(pays.id)).toEqual([]);
    // Ended while it lasted: "it ends soon" is no longer true.
    expect(await sent(over.id)).toEqual([]);
  });

  it('the button "remind everyone" also leaves out customers in an outage', async () => {
    const soon = new Date(Date.now() + DAY);
    const hit = await customer(soon);
    const fine = await customer(soon);
    await q(
      `insert into invoices (tenant_id, customer_id, subscription_id, plan_id, number, kind, subtotal, amount, period_days, description, due_at)
       select $1, s.customer_id, s.id, s.plan_id, 'INV-R' || s.id, 'renewal', 1500, 1500, 30, 'Home 10', now() from subscriptions s where s.customer_id = any($2)`,
      [t.tenantId, [hit.id, fine.id]],
    );
    const id = await outage([hit.id]);
    await ctx.http().post('/dashboard/renewals/remind').set(auth(t.ownerToken)).send({ window: 'tomorrow' }).expect(200);
    expect(sms(hit.phone)).toEqual([]);
    expect(sms(fine.phone)).toHaveLength(1);
    await q(`update incidents set status = 'resolved', resolved_at = now() where id = $1`, [id]);
  });

  it('with an empty message balance the note stays in the app and the SMS is not tried again and again', async () => {
    const c = await customer(at('12:00', 2));
    await run(at('12:00'));
    const [job] = sms(c.phone);
    const [w] = await q<{ balance_cents: string }>(`select balance_cents from tenant_message_balances where tenant_id = $1`, [t.tenantId]);
    await q(`update tenant_message_balances set balance_cents = 0 where tenant_id = $1`, [t.tenantId]);
    const before = ctx.sms.sent.length;
    await ctx.app.get(MessagingService).processSmsJob(job).catch(() => undefined);
    expect(ctx.sms.sent.length).toBe(before);
    await q(`update tenant_message_balances set balance_cents = $2 where tenant_id = $1`, [t.tenantId, w.balance_cents]);
    await run(at('12:15'));
    expect(sms(c.phone)).toHaveLength(1);
    expect(await sent(c.id)).toEqual(['3d']);
  });

  it('shows about how many go out in the next 24 hours and what they cost', async () => {
    const planned = async () => (await ctx.http().get('/reminders/planned').set(auth(t.ownerToken)).expect(200)).body as { reminders: number; costKes: number | null; bySms: boolean };
    await save({ before: [5], quiet: false }).expect(200);
    const before = await planned();
    // One is due now, one within the day, one later, and one has paid.
    await customer(new Date(Date.now() + 4.5 * DAY));
    await customer(new Date(Date.now() + 5.5 * DAY));
    await customer(new Date(Date.now() + 6.5 * DAY));
    await credit((await customer(new Date(Date.now() + 4.5 * DAY))).id, t.planPrice);
    const after = await planned();
    expect(after.reminders).toBe(before.reminders + 2);
    expect(after).toMatchObject({ bySms: true, costKes: expect.any(Number) });
    expect(after.costKes!).toBeGreaterThan(0);
    await save({ before: [], after: [] }).expect(200);
    expect(await planned()).toMatchObject({ reminders: 0, costKes: 0 });
    expect((await ctx.http().get('/reminders/planned').set(auth(other.ownerToken)).expect(200)).body).toMatchObject({ reminders: 0 });
  });

  it('only people who may change settings can see or change this, each for their own ISP', async () => {
    const agent = await inviteStaff(ctx, t, 'customer_service');
    await ctx.http().get('/reminders/settings').set(auth(agent.token)).expect(403);
    await ctx.http().get('/reminders/planned').set(auth(agent.token)).expect(403);
    await ctx.http().put('/reminders/settings').set(auth(agent.token)).send(DEFAULTS).expect(403);
    for (const bad of [{ before: [4] }, { after: [2] }, { quietFrom: 24 }, { quietFrom: 7 }, { extra: 1 }]) expect([bad, (await save(bad)).status >= 400]).toEqual([bad, true]);
    expect((await save({ before: [1, 7, 1], quietFrom: 22 }).expect(200)).body).toEqual({ ...DEFAULTS, before: [7, 1], quietFrom: 22 });
    expect((await ctx.http().get('/reminders/settings').set(auth(other.ownerToken)).expect(200)).body).toEqual(DEFAULTS);
  });

  it('an ISP from before this release gets the new texts to edit', async () => {
    await q(`delete from message_templates where tenant_id = $1 and event_key = 'renewal_reminder_7d'`, [other.tenantId]);
    await q(`update message_templates set body = 'Own words' where tenant_id = $1 and event_key = 'renewal_reminder_3d'`, [other.tenantId]);
    const list = (await ctx.http().get('/message-templates').set(auth(other.ownerToken)).expect(200)).body.data as { eventKey: string; body: string }[];
    expect(list.filter((r) => r.eventKey === 'renewal_reminder_7d')).toHaveLength(2);
    expect(list.filter((r) => r.eventKey === 'renewal_reminder_3d').every((r) => r.body === 'Own words')).toBe(true);
  });

  it('stays quick for an ISP with thousands of customers, most of them reminded already', async () => {
    const big = await setupTenant(ctx, { planPrice: 1000 });
    const noon = at('12:00', -1);
    await q(
      `with c as (insert into customers (tenant_id, account_number, full_name, phone, status)
         select $1, 'B' || g, 'Big ' || g, '2547' || lpad((80000000 + g)::text, 8, '0'), 'active' from generate_series(1, 12600) g returning id, account_number)
       insert into subscriptions (tenant_id, customer_id, plan_id, status, auto_renew, started_at, expires_at)
       select $1, id, $2, 'active', true, $3::timestamptz - interval '30 days', $3::timestamptz + case when substr(account_number, 2)::int <= 4900 then interval '0' else interval '20 days' end from c`,
      [big.tenantId, big.planId, noon],
    );
    // 4,500 of the 4,900 that end tomorrow were reached: by themselves, and with the button on Today.
    await q(
      `insert into notifications (tenant_id, customer_id, type, title, body, dedupe_key)
       select s.tenant_id, s.customer_id, 'expiry', 't', 'b', k.key from (select * from subscriptions where tenant_id = $1 and expires_at = $2 order by id limit 4500) s,
         lateral (values ('expiry:' || s.id || ':' || to_char(s.expires_at at time zone 'Africa/Nairobi', 'YYYY-MM-DD') || ':1d'),
                         ('manual-remind:' || s.id || ':' || to_char(now() at time zone 'Africa/Nairobi', 'YYYY-MM-DD'))) k(key)`,
      [big.tenantId, noon],
    );
    const reminders = ctx.app.get(RenewalRemindersService);
    const asked = jest.spyOn(reminders, 'remind').mockResolvedValue(false);
    const now = new Date(noon.getTime() - 20 * HOUR);
    const prefs = { ...DEFAULTS, quiet: false } as Parameters<RenewalRemindersService['sendDue']>[1]['prefs'];
    const steps: Record<string, () => Promise<unknown>> = {
      sendDue: () => reminders.sendDue(big.tenantId, { prefs, timezone: 'Africa/Nairobi', paybill: '', now }).then(() => asked.mock.calls.length),
      planned: () => reminders.planned(big.tenantId, now).then((p) => p.reminders),
      button: () => ctx.http().get('/dashboard/renewals/remind-estimate').query({ window: 'tomorrow' }).set(auth(big.ownerToken)).then((r) => r.body.recipients),
    };
    try {
      // Just after an import the database has not counted the rows yet; later it has. Each must be quick.
      for (const counted of [false, true]) {
        if (counted) await q('analyze');
        for (const [name, step] of Object.entries(steps)) {
          asked.mockClear();
          const start = Date.now();
          expect([name, counted, await step()]).toEqual([name, counted, 400]);
          // They take 1 to 2 seconds. Before, each needed more than the 15 seconds a query may take.
          expect([name, counted, Date.now() - start < 8_000]).toEqual([name, counted, true]);
        }
      }
    } finally {
      asked.mockRestore();
      // Nothing after this test should carry 12,600 customers along.
      await q('delete from notifications where tenant_id = $1', [big.tenantId]);
      await q('delete from subscriptions where tenant_id = $1', [big.tenantId]);
    }
  });

  it('a message that can wait is queued for the morning, others at once', async () => {
    const m = ctx.app.get(MessagingService);
    await m.queueSms('254700000001', 'later', { jobId: 'quiet-1', notBefore: new Date(Date.now() + HOUR) });
    await m.queueSms('254700000001', 'now', { jobId: 'quiet-2', notBefore: new Date(Date.now() - HOUR) });
    const opts = (id: string) => ctx.queue.jobs.find((j) => j.opts?.jobId === id)!.opts!;
    expect(opts('quiet-1').delay).toBeGreaterThan(HOUR - 60_000);
    expect(opts('quiet-2').delay).toBeUndefined();
  });
});
