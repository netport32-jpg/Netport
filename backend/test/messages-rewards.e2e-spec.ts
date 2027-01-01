import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { hashPassword } from '../src/auth/passwords';
import { DatabaseService } from '../src/database/database.service';
import { ReferralRewardsService } from '../src/marketing/referral-rewards.service';
import { OffersService } from '../src/marketing/offers.service';
import { MessagingService, type SmsJob } from '../src/messaging/messaging.service';
import { PaymentLedger } from '../src/payments/payment-ledger.service';
import { WaTemplatesService } from '../src/whatsapp/wa-templates.service';
import { auth, createCustomer, createTestContext, nextTotp, PASSWORD, receipt, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const HOUR = 3_600_000;
/** 13:00 in Nairobi today or tomorrow: outside quiet hours, so expiry runs. */
const NOON = new Date(`${new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10)}T10:00:00Z`);

describe('Messages, referral rewards and RouterOS versions (e2e)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let messaging: MessagingService;
  let billing: BillingCycleProcessor;
  let wa: jest.SpyInstance;
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows as T[];

  const smsTo = (phone: string) => ctx.queue.jobs.filter((j) => j.name === 'sms' && j.data.to === phone).map((j) => j.data as unknown as SmsJob);
  const prefs = (p: Record<string, unknown>) =>
    q(`update tenant_settings set notification_prefs = $2::jsonb where tenant_id = $1`, [t.tenantId, JSON.stringify({ enableSmsRenewals: true, enableInApp: true, channelOrder: ['in_app', 'sms'], whatsappFirst: false, ...p })]);
  const consent = (id: string, on: boolean) => q(`update customers set marketing_consent = $2 where id = $1`, [id, on]);
  async function customer(expiresAt: Date | null = null, status = 'active') {
    const c = await createCustomer(ctx, t, t.planId);
    await q(`update customers set status = 'active' where id = $1`, [c.id]);
    await q(
      `insert into subscriptions (tenant_id, customer_id, plan_id, status, expires_at, auto_renew) values ($1, $2, $3, $4, $5, false)
       on conflict (tenant_id, customer_id) do update set status = excluded.status, expires_at = excluded.expires_at, auto_renew = false`,
      [t.tenantId, c.id, t.planId, status, expiresAt],
    );
    return c;
  }
  const invoice = (id: string, amount: number) =>
    q(
      `insert into invoices (tenant_id, customer_id, subscription_id, plan_id, number, kind, subtotal, amount, period_days, description, due_at)
       select $1, $2, s.id, s.plan_id, $4, 'renewal', $3, $3, 30, 'Home 10', now() from subscriptions s where s.customer_id = $2`,
      [t.tenantId, id, amount, uniq('INV-')],
    );
  /** One credited payment, by the same path as every real one. */
  async function pay(customerId: string, amount = 1500) {
    const [p] = await q<{ id: string }>(
      `insert into payments (tenant_id, customer_id, provider, method, status, amount) values ($1, $2, 'manual', 'cash', 'pending', $3) returning id`,
      [t.tenantId, customerId, amount],
    );
    const code = receipt();
    const confirm = () => ctx.app.get(DatabaseService).withTenant(t.tenantId, (tx) => ctx.app.get(PaymentLedger).confirm(tx, p.id, { amountReceived: amount, receipt: code }));
    // The database may stop one of two payments at the same moment; providers send it again, as here.
    const r = await confirm().catch(confirm).catch(confirm);
    return { id: p.id, outcome: r.outcome };
  }
  const program = (patch: string) =>
    q(
      `insert into referral_programs (tenant_id, is_active, reward_type, reward_value) values ($1, true, 'credit', 500) on conflict (tenant_id) do nothing`,
      [t.tenantId],
    ).then(() => q(`update referral_programs set is_active = true, qualifying_payment_count = 1, max_referrals_per_month = 100, linked_voucher_id = null where tenant_id = $1`, [t.tenantId]))
      .then(() => q(`update referral_programs set ${patch} where tenant_id = $1`, [t.tenantId]));
  async function referral(referrerId: string, refereeId: string) {
    const [r] = await q<{ id: string }>(
      `insert into referrals (tenant_id, program_id, referrer_customer_id, referee_customer_id, code, status)
       select $1, id, $2, $3, $4, 'signed_up' from referral_programs where tenant_id = $1 returning id`,
      [t.tenantId, referrerId, refereeId, uniq('R-')],
    );
    return r.id;
  }
  /** Rewards wait 14 days: the hourly job, as if that time has passed. Two at once, as with two workers. */
  const waitOver = () => Promise.all([1, 2].map(() => ctx.app.get(ReferralRewardsService).run(new Date(Date.now() + 15 * 24 * HOUR))));
  const rewards = (customerId: string) => q<{ id: string; status: string; voucher_id: string | null }>(`select * from referral_rewards where customer_id = $1`, [customerId]);
  const rewardCredit = async (customerId: string) => q<{ amount: number }>(`select amount from customer_credits where customer_id = $1 and kind = 'referral_reward'`, [customerId]);

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: 1500 });
    messaging = ctx.app.get(MessagingService);
    billing = ctx.app.get(BillingCycleProcessor);
    // Nothing may leave this computer: WhatsApp is replaced, SMS and email are captured.
    wa = jest.spyOn(ctx.app.get(WaTemplatesService), 'sendNotice').mockResolvedValue(null);
  });
  afterAll(async () => ctx?.close());
  beforeEach(async () => {
    wa.mockReset().mockResolvedValue(null);
    ctx.queue.jobs.length = 0;
    await prefs({});
  });

  describe('marketing goes only to people who agreed', () => {
    const offer = (rules: Record<string, unknown>, title = 'Weekend deal') =>
      q(
        `insert into campaigns (tenant_id, title, description, cta_label, offer_rules, starts_at, ends_at)
         values ($1, $2, 'Renew early and save', 'Renew', $3::jsonb, now() - interval '1 day', now() + interval '5 days')`,
        [t.tenantId, title, JSON.stringify(rules)],
      );
    afterEach(() => q(`delete from campaigns where tenant_id = $1`, [t.tenantId]));

    it('offers reach only customers who agreed, once, with a way out and the real amount', async () => {
      const yes = await customer(new Date(Date.now() + 200 * HOUR));
      const no = await customer(new Date(Date.now() + 200 * HOUR));
      await consent(yes.id, true);
      await offer({ audience: 'active', offerType: 'amount_off_fixed', offerValue: 200 });
      const offers = ctx.app.get(OffersService);
      await Promise.all([offers.notifyEligible(t.tenantId), offers.notifyEligible(t.tenantId)]);
      await offers.notifyEligible(t.tenantId);

      expect(await q(`select id from notifications where customer_id = $1 and type = 'promo'`, [no.id])).toHaveLength(0);
      expect(smsTo(no.phone)).toHaveLength(0);
      const [sms, ...more] = smsTo(yes.phone);
      expect(more).toHaveLength(0);
      expect(sms.messageClass).toBe('marketing');
      expect(sms.message).toContain('KES 200 off');
      expect(sms.message).toMatch(/opt out/i);
      expect(sms.message.match(/Weekend deal/g)).toHaveLength(1);
      expect(await q(`select id from notifications where customer_id = $1 and type = 'promo'`, [yes.id])).toHaveLength(1);

      // Someone who agrees later still gets it; nobody gets two offers on one day.
      await consent(no.id, true);
      await offer({ audience: 'active', offerType: 'percent_off', offerValue: 10 }, 'Second deal');
      await offers.notifyEligible(t.tenantId);
      expect(smsTo(no.phone)).toHaveLength(1);
      expect(smsTo(yes.phone)).toHaveLength(1);
    });

    it('blocks marketing on every channel, and still sends service messages', async () => {
      const no = await customer();
      await prefs({ whatsappFirst: true });
      wa.mockResolvedValue('wamid.1');
      const base = { tenantId: t.tenantId, customerId: no.id, title: 'Deal', body: 'Half price', smsTo: no.phone, whatsapp: { eventKey: 'broadcast', vars: {} } };
      expect(await messaging.notifyCustomer({ ...base, type: 'promo' })).toBe(false);
      expect(await messaging.notifyCustomer({ ...base, type: 'system', messageClass: 'marketing', respectPrefs: false })).toBe(false);
      expect(wa).not.toHaveBeenCalled();
      expect(smsTo(no.phone)).toHaveLength(0);

      await q(`update customers set email = 'no@example.test' where id = $1`, [no.id]);
      const mail = jest.spyOn(messaging['email'], 'send').mockResolvedValue(undefined);
      await messaging.processEmailJob({ to: 'no@example.test', subject: 'Deal', text: 'Half price', tenantId: t.tenantId, messageClass: 'marketing' });
      expect(mail).not.toHaveBeenCalled();
      await messaging.processEmailJob({ to: 'no@example.test', subject: 'Receipt', text: 'Paid', tenantId: t.tenantId, messageClass: 'lifecycle' });
      expect(mail).toHaveBeenCalledTimes(1);
      mail.mockRestore();

      await prefs({});
      for (const eventKey of ['payment_success', 'renewal_reminder_1d', 'expiry_today', 'service_suspended', 'service_restored', 'outage'] as const) {
        expect(await messaging.notifyTemplated({ tenantId: t.tenantId, customerId: no.id, eventKey, vars: { name: 'Jane', amount: '1,500' }, smsTo: no.phone })).toBe(true);
      }
      expect(smsTo(no.phone)).toHaveLength(6);
    });

    it('a promotion still waiting in the queue is not sent after the customer opts out', async () => {
      const c = await customer();
      await consent(c.id, true);
      await messaging.queueSms(c.phone, 'Deal', { tenantId: t.tenantId, messageClass: 'marketing' });
      await consent(c.id, false);
      const before = ctx.sms.sent.length;
      await messaging.processSmsJob(smsTo(c.phone)[0]);
      expect(ctx.sms.sent.length).toBe(before);
      await messaging.processSmsJob({ to: c.phone, message: 'Your code is 111222', tenantId: t.tenantId, messageClass: 'otp' });
      expect(ctx.sms.sent.length).toBe(before + 1);
    });
  });

  describe('one reminder, once', () => {
    it('is not repeated by later runs or two workers when the ISP uses WhatsApp or SMS only', async () => {
      await prefs({ enableInApp: false, whatsappFirst: true });
      wa.mockResolvedValue('wamid.2');
      const c = await customer(new Date(NOON.getTime() + 20 * HOUR));
      await invoice(c.id, 1500);
      await Promise.all([billing.runTenant(t.tenantId, NOON), billing.runTenant(t.tenantId, NOON)]);
      await billing.runTenant(t.tenantId, new Date(NOON.getTime() + 15 * 60_000));
      expect(wa.mock.calls.filter((x) => x[2] === c.phone)).toHaveLength(1);

      // The marker is not shown to the customer, who has the inbox switched off.
      const token = await subscriberLogin(ctx, t, c.phone);
      const inbox = await ctx.http().get('/me/notifications').set(auth(token)).expect(200);
      expect(inbox.body.data).toEqual([]);
      expect(inbox.body.unread).toBe(0);
    });

    it('is not repeated after a failed send', async () => {
      await prefs({ enableInApp: false, whatsappFirst: true });
      wa.mockRejectedValue(new Error('provider down'));
      const c = await customer(new Date(NOON.getTime() + 60 * HOUR));
      await invoice(c.id, 1500);
      await billing.runTenant(t.tenantId, NOON);
      await billing.runTenant(t.tenantId, new Date(NOON.getTime() + 15 * 60_000));
      expect(wa.mock.calls.filter((x) => x[2] === c.phone)).toHaveLength(1);
      expect(smsTo(c.phone)).toHaveLength(1);
    });

    it('is tried again when nothing could be handed over', async () => {
      await prefs({ enableInApp: false });
      const c = await customer(new Date(NOON.getTime() + 60 * HOUR));
      await invoice(c.id, 1500);
      const add = jest.spyOn(ctx.queue, 'add').mockRejectedValue(new Error('queue down'));
      await billing.runTenant(t.tenantId, NOON).catch(() => undefined);
      add.mockRestore();
      expect(smsTo(c.phone)).toHaveLength(0);
      await billing.runTenant(t.tenantId, NOON);
      expect(smsTo(c.phone)).toHaveLength(1);
    });
  });

  describe('messages have no gaps', () => {
    it('a disconnection message asks for the real amount, never KES 0', async () => {
      const c = await customer(new Date(NOON.getTime() - 48 * HOUR));
      await billing.runTenant(t.tenantId, NOON);
      const [n] = await q<{ body: string }>(`select body from notifications where customer_id = $1 and dedupe_key like 'expired:%'`, [c.id]);
      const texts = [n.body, ...smsTo(c.phone).map((j) => j.message)];
      expect(texts).toHaveLength(2);
      for (const text of texts) {
        expect(text).not.toMatch(/KES 0\b/);
        expect(text).toContain('KES 1,500');
      }
    });

    it('leaves out what is not known instead of printing an empty value', async () => {
      const c = await customer();
      await q(`insert into message_templates (tenant_id, event_key, channel, body) values ($1, 'outage', 'sms', 'Hi {{name}}. Back by {{due_date}}. Ref {{nonsense}}. Account {{account}}.')
               on conflict do nothing`, [t.tenantId]);
      await q(`update message_templates set body = 'Hi {{name}}. Back by {{due_date}}. Ref {{nonsense}}. Account {{account}}.' where tenant_id = $1 and event_key = 'outage' and channel = 'sms'`, [t.tenantId]);
      await messaging.notifyTemplated({ tenantId: t.tenantId, customerId: c.id, eventKey: 'outage', vars: { name: '', amount: '0' }, smsTo: c.phone });
      const [sms] = smsTo(c.phone);
      expect(sms.message).toContain(c.accountNumber);
      expect(sms.message).not.toMatch(/\{\{|KES 0|by \.|Hi \./);
    });

    it('uses SMS when an approved WhatsApp template needs a value that is not known', async () => {
      await prefs({ whatsappFirst: true });
      wa.mockResolvedValue('wamid.3');
      const c = await customer(new Date(Date.now() - 48 * HOUR), 'expired');
      await q(
        `insert into whatsapp_templates (tenant_id, event_key, language, name, body, params, status) values ($1, 'payment_success', 'en', 'np_payment_success', 'Hello {{1}}, active until {{2}}. Thank you.', $2, 'approved')`,
        [t.tenantId, ['name', 'due_date']],
      );
      const send = () => messaging.notifyTemplated({ tenantId: t.tenantId, customerId: c.id, eventKey: 'payment_success', vars: { name: 'Jane', amount: '100', due_date: '' }, smsTo: c.phone });
      await send();
      expect(wa).not.toHaveBeenCalled();
      expect(smsTo(c.phone)).toHaveLength(1);
      await q(`update subscriptions set status = 'active', expires_at = now() + interval '10 days' where customer_id = $1`, [c.id]);
      await send();
      expect(wa).toHaveBeenCalledTimes(1);
      expect((wa.mock.calls[0][3] as { due_date: string }).due_date).toMatch(/\d/);
    });

    it('refuses a broadcast that would show {{name}} to everyone', async () => {
      const res = await ctx.http().post('/broadcasts').set(auth(t.ownerToken)).send({ type: 'system', title: 'Hello', body: 'Hi {{name}}, news.', segment: 'all', channels: ['in_app'] });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('BROADCAST_HAS_PLACEHOLDERS');
    });
  });

  describe('referral rewards are given exactly once', () => {
    it('credit goes through the ledger once, with two payments at the same moment and later ones', async () => {
      await program(`reward_type = 'credit', reward_value = 500`);
      const [a, b] = [await customer(), await customer()];
      await referral(a.id, b.id);
      await Promise.all([pay(b.id), pay(b.id)]);
      await pay(b.id);
      expect(await rewardCredit(a.id)).toEqual([]);
      await waitOver();
      expect(await rewardCredit(a.id)).toEqual([{ amount: 500 }]);
      expect(await rewards(a.id)).toHaveLength(1);
      const token = await subscriberLogin(ctx, t, a.phone);
      const mine = await ctx.http().get('/me/referrals/rewards').set(auth(token)).expect(200);
      expect(mine.body.data[0].givenAt).toEqual(expect.any(String));
    });

    it('free days are added to the plan once', async () => {
      await program(`reward_type = 'free_days', reward_value = 7`);
      const end = new Date(Date.now() + 100 * HOUR);
      const [a, b] = [await customer(end), await customer()];
      await referral(a.id, b.id);
      await Promise.all([pay(b.id), pay(b.id)]);
      await waitOver();
      const [s] = await q<{ expires_at: Date }>(`select expires_at from subscriptions where customer_id = $1`, [a.id]);
      expect(s.expires_at.getTime() - end.getTime()).toBe(7 * 24 * HOUR);
      expect(await q(`select id from service_extensions where customer_id = $1`, [a.id])).toHaveLength(1);
    });

    it('free days on a paused plan are kept, and the plan stays paused', async () => {
      await program(`reward_type = 'free_days', reward_value = 7`);
      const end = new Date(Date.now() + 100 * HOUR);
      const [a, b] = [await customer(end), await customer()];
      await q(`update subscriptions set status = 'paused', paused_at = now(), paused_until = now() + interval '5 days' where customer_id = $1`, [a.id]);
      await referral(a.id, b.id);
      await pay(b.id);
      await waitOver();
      const [s] = await q<{ expires_at: Date; status: string }>(`select expires_at, status from subscriptions where customer_id = $1`, [a.id]);
      expect(s.status).toBe('paused');
      expect(s.expires_at.getTime() - end.getTime()).toBe(7 * 24 * HOUR);
    });

    it('a discount becomes a personal code that works once', async () => {
      await program(`reward_type = 'discount', reward_value = 25`);
      const [a, b] = [await customer(), await customer()];
      await referral(a.id, b.id);
      await Promise.all([pay(b.id), pay(b.id)]);
      await waitOver();
      const token = await subscriberLogin(ctx, t, a.phone);
      const [mine] = (await ctx.http().get('/me/referrals/rewards').set(auth(token)).expect(200)).body.data as { voucherCode: string; status: string }[];
      expect(mine.voucherCode).toMatch(/^REF-/);
      const other = await subscriberLogin(ctx, t, b.phone);
      const quote = (who: string) => ctx.http().post('/me/vouchers/quote').set(auth(who)).send({ code: mine.voucherCode, planId: t.planId });
      expect((await quote(token)).body).toMatchObject({ ok: true, quote: { discount: 375 } });
      expect((await quote(other)).body.ok).toBe(false);
      expect(await q(`select id from vouchers where tenant_id = $1 and assigned_customer_ids @> $2::jsonb`, [t.tenantId, JSON.stringify([a.id])])).toHaveLength(1);
    });

    it('a voucher reward is a personal copy, even when the original ran out', async () => {
      const [v] = await q<{ id: string }>(
        `insert into vouchers (tenant_id, code, type, value, valid_from, valid_until, max_redemptions, is_active) values ($1, $2, 'fixed', 300, now() - interval '9 days', now() - interval '1 day', 1, false) returning id`,
        [t.tenantId, uniq('OLD').toUpperCase()],
      );
      await program(`reward_type = 'voucher', reward_value = 0, linked_voucher_id = '${v.id}'`);
      const [a, b] = [await customer(), await customer()];
      await referral(a.id, b.id);
      await pay(b.id);
      await waitOver();
      const [r] = await rewards(a.id);
      const [copy] = await q<{ type: string; value: number; is_active: boolean }>(`select type, value, is_active from vouchers where id = $1`, [r.voucher_id]);
      expect(r.voucher_id).not.toBe(v.id);
      expect(copy).toEqual({ type: 'fixed', value: 300, is_active: true });
    });

    it('counts only money really credited: not a duplicate, not a reversed payment', async () => {
      await program(`reward_type = 'credit', reward_value = 500, qualifying_payment_count = 2`);
      const [a, b] = [await customer(), await customer()];
      await referral(a.id, b.id);
      const first = await pay(b.id);
      await q(`insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received) values ($1, $2, 'manual', 'cash', 'success', 100, 100)`, [t.tenantId, b.id]);
      await q(`update payments set status = 'reversed' where id = $1`, [first.id]);
      await pay(b.id);
      expect(await rewards(a.id)).toHaveLength(0);
      const last = await pay(b.id);
      await waitOver();
      expect(await rewardCredit(a.id)).toHaveLength(1);
      // Reversed afterwards, then paid again: still one reward.
      await q(`update payments set status = 'reversed' where id = $1`, [last.id]);
      await pay(b.id);
      await pay(b.id);
      await waitOver();
      // Given once, taken back once (the payment is gone), and never given again.
      expect(await rewardCredit(a.id)).toEqual([{ amount: 500 }, { amount: -500 }]);
    });

    it('keeps to the monthly limit when two friends pay at the same moment', async () => {
      await program(`reward_type = 'credit', reward_value = 500, max_referrals_per_month = 1`);
      const [a, b, c] = [await customer(), await customer(), await customer()];
      await referral(a.id, b.id);
      await referral(a.id, c.id);
      await Promise.all([pay(b.id), pay(c.id)]);
      await waitOver();
      expect(await rewardCredit(a.id)).toHaveLength(1);
    });
  });

  describe('the release itself', () => {
    it('sends nothing and pays no old reward; it only shows how many are owed', async () => {
      await prefs({ enableInApp: false, whatsappFirst: true });
      wa.mockResolvedValue('wamid.4');
      const soon = await customer(new Date(Date.now() + 20 * HOUR));
      await invoice(soon.id, 1500);
      await program(`reward_type = 'free_days', reward_value = 7`);
      const [a, b, c] = [await customer(new Date(Date.now() + 200 * HOUR)), await customer(), await customer()];
      const owed = await referral(a.id, b.id);
      const paid = await referral(a.id, c.id);
      await q(`update referrals set status = 'qualified' where id = any($1)`, [[owed, paid]]);
      await q(`insert into referral_rewards (tenant_id, referral_id, customer_id, reward_type, reward_value) values ($1, $2, $3, 'free_days', 7)`, [t.tenantId, owed, a.id]);
      await q(`insert into referral_rewards (tenant_id, referral_id, customer_id, reward_type, reward_value) values ($1, $2, $3, 'credit', 500)`, [t.tenantId, paid, a.id]);
      await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, note) select $1, $2, 500, 'referral_reward', 'Referral reward (' || code || ')' from referrals where id = $3`, [t.tenantId, a.id, paid]);
      const state = async () =>
        q(`select (select count(*)::int from customer_credits where tenant_id = $1) credits, (select coalesce(sum(amount), 0)::int from customer_credits where tenant_id = $1) total,
                  (select count(*)::int from vouchers where tenant_id = $1) vouchers, (select count(*)::int from service_extensions where tenant_id = $1) days`, [t.tenantId]);
      const before = await state();

      // The migration again, on a database that already has rows (it must be safe to repeat).
      const owner = await ctx.admin.connect();
      for (const part of readFileSync(join(__dirname, '../drizzle/0050_messages_rewards.sql'), 'utf8').split('--> statement-breakpoint')) await owner.query(part);
      await owner.query(`select set_config('app.bypass_rls', 'on', false)`);
      owner.release();
      await billing.runTenant(t.tenantId, new Date());

      expect(await state()).toEqual(before);
      expect(wa.mock.calls.filter((x) => x[2] === soon.phone)).toHaveLength(0);
      expect(smsTo(soon.phone)).toHaveLength(0);
      const kpis = await ctx.http().get('/referrals/kpis').set(auth(t.ownerToken)).expect(200);
      expect(kpis.body.rewardsOwed).toBe(1);
    });
  });

  describe('safe RouterOS versions', () => {
    let owner: string;
    const put = (token: string, body: Record<string, unknown>) => ctx.http().put('/network/updates/safe-versions').set(auth(token)).send(body);
    const statusOf = async () => ((await ctx.http().get('/network/updates').set(auth(t.ownerToken)).expect(200)).body as { routers: { status: string }[] }).routers[0].status;
    beforeAll(async () => {
      const email = `${uniq('root')}@example.test`;
      await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
      const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body as { challenge: string };
      const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200);
      const done = await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) }).expect(200);
      owner = done.body.accessToken as string;
      await q(`insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, router_os_version) values ($1, 'Tower 1', 'tower.test.invalid', 'netport', '', '7.25.3 (stable)')`, [t.tenantId]);
      await q(`insert into routeros_releases (channel, version, latest) values ('stable', '7.25.4', true)`);
    });

    // Files of one run share a database: leave no version list behind.
    afterAll(async () => void (await q('delete from routeros_releases')));

    it('platform staff change the list, with checks and an audit line, and no router is updated', async () => {
      expect((await ctx.http().get('/network/updates/safe-versions').set(auth(owner)).expect(200)).body).toMatchObject({ source: 'built_in' });
      expect(await statusOf()).toBe('update_available');
      for (const versions of [[], ['7.25'], ['garbage'], ['7.25.1rc1', '7.24.8'], ['7.25.4', '7.25.5']]) expect((await put(owner, { versions })).status).toBe(400);
      expect((await put(t.ownerToken, { versions: ['7.25.4'] })).status).toBe(403);

      const saved = await put(owner, { versions: ['7.25.4', '7.24.9'], note: 'New notice' }).expect(200);
      expect(saved.body).toMatchObject({ source: 'platform', versions: ['7.24.9', '7.25.4'] });
      expect(await statusOf()).toBe('security_update');
      const [log] = await q<{ metadata: Record<string, unknown>; actor_name: string }>(`select metadata, actor_name from audit_logs where action = 'routeros.safe_versions_changed'`);
      expect(log).toMatchObject({ actor_name: 'Root Person', metadata: { after: ['7.24.9', '7.25.4'], note: 'New notice' } });
      expect(await q(`select id from router_update_runs where tenant_id = $1`, [t.tenantId])).toHaveLength(0);
      expect(await q(`select id from router_update_items where tenant_id = $1`, [t.tenantId])).toHaveLength(0);
    });

    it('falls back to the built-in list when the setting is broken or removed', async () => {
      await q(`update routeros_safe_versions set versions = '{"oops": true}'::jsonb`);
      expect((await ctx.http().get('/network/updates/safe-versions').set(auth(owner)).expect(200)).body).toMatchObject({ source: 'built_in', broken: true });
      expect(await statusOf()).toBe('update_available');
      await put(owner, { versions: null }).expect(200);
      expect((await ctx.http().get('/network/updates/safe-versions').set(auth(owner)).expect(200)).body).toMatchObject({ source: 'built_in', broken: false });
    });
  });
});
