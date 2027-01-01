import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { DatabaseService } from '../src/database/database.service';
import { ReferralRewardsService } from '../src/marketing/referral-rewards.service';
import { OffersService } from '../src/marketing/offers.service';
import { noNotices, PaymentLedger } from '../src/payments/payment-ledger.service';
import { ReversalsService } from '../src/payments/reversals.service';
import { auth, createCustomer, createTestContext, inviteStaff, receipt, setupTenant, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(180_000);
const DAY = 86_400_000;
const BASIC = 1000;
const PRO = 3000;
type Row = Record<string, any>;
type Customer = Awaited<ReturnType<typeof createCustomer>>;

describe('Money rules: full price, friend rewards, one offer a day', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;
  let proId: string;
  const rows = async (q: string, p: unknown[] = []) => (await ctx.admin.query(q, p)).rows as Row[];
  const api = (token = t.ownerToken) => ({
    get: async (path: string) => (await ctx.http().get(path).set(auth(token)).expect(200)).body as Row,
    post: (path: string, body: object = {}) => ctx.http().post(path).set(auth(token)).send(body),
  });
  const plan = async (body: object) => (await api().post('/plans', { name: uniq('Plan '), speedMbps: 10, price: BASIC, billingCycleDays: 30, ...body }).expect(201)).body.id as string;
  const detail = (c: Customer) => api().get(`/customers/${c.id}`);
  const daysLeft = (iso: string | null) => (iso ? (new Date(iso).getTime() - Date.now()) / DAY : 0);
  const sms = (c: Customer) => ctx.queue.jobs.filter((j) => j.name === 'sms' && j.data.to === c.phone).map((j) => String(j.data.message));
  const ends = (c: Customer, days: number) => rows(`update subscriptions set expires_at = now() + make_interval(mins => $2) where customer_id = $1`, [c.id, Math.round(days * 1440)]);

  /** Money at the Paybill, by account number; the same code twice is the provider sending it again. */
  const paybill = (c: Customer, amount: number | string, code = receipt()) =>
    ctx
      .http()
      .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
      .send({ TransactionType: 'Pay Bill', TransID: code, TransTime: '20261123101500', TransAmount: String(amount), BusinessShortCode: t.shortcode, BillRefNumber: c.accountNumber, MSISDN: c.phone, FirstName: 'JANE' })
      .expect(200);

  /** What the customer, the pay screen and staff are shown is always the same figure. */
  async function left(c: Customer) {
    const d = await detail(c);
    const mine = api(await subscriberLogin(ctx, t, c.phone));
    expect((await mine.get('/me/subscription')).subscription.leftToPay).toEqual(d.subscription.leftToPay);
    expect((await mine.get('/me/payment-instructions')).leftToPay).toEqual(d.subscription.leftToPay);
    return d.subscription.leftToPay as Row;
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: BASIC });
    other = await setupTenant(ctx, { planPrice: BASIC });
    // SMS to customers is the ISP's choice, and off at the start.
    await ctx.http().patch('/tenant/config').set(auth(t.ownerToken)).send({ notificationPrefs: { enableSmsRenewals: true } }).expect(200);
    proId = await plan({ name: 'Pro 20', price: PRO });
  });
  afterAll(async () => ctx?.close());

  /** Money in = credit + what paid invoices took, for everybody, after every test. */
  afterEach(async () => {
    expect(
      await rows(`select i.id from invoices i left join customer_credits c on c.invoice_id = i.id and c.kind = 'invoice_settlement' group by i.id
        having coalesce(sum(c.amount), 0) <> case when i.status = 'paid' then -i.amount else 0 end`),
    ).toEqual([]);
    expect(
      await rows(`select p.id from payments p left join customer_credits c on c.payment_id = p.id and c.kind = 'payment' where p.credited_at is not null group by p.id
        having count(c.id) <> 1 or sum(c.amount) <> p.amount_received`),
    ).toEqual([]);
  });

  describe('service starts only when the full price is covered', () => {
    it('a part, then the rest: no time for the part, a full month after the rest, and the SMS says what is left', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      const code = receipt();
      await paybill(c, 600, code);
      await paybill(c, 600, code);
      let d = await detail(c);
      expect(d.credit).toBe(600);
      expect(daysLeft(d.subscription.expiresAt)).toBeLessThanOrEqual(0);
      expect(await left(c)).toMatchObject({ amount: 400, price: BASIC, credit: 600, planId: t.planId, dueNow: true });
      const told = sms(c).filter((m) => m.includes('We received KES 600. KES 400 is left to pay for Home 10.'));
      expect(told).toHaveLength(1);

      await paybill(c, 400);
      d = await detail(c);
      expect(d.credit).toBe(0);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
      expect(sms(c).filter((m) => m.includes('is left to pay'))).toHaveLength(1);
      expect(await left(c)).toMatchObject({ dueNow: false });
    });

    it('two halves at the same moment buy one month; too much stays as credit', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await Promise.all([paybill(c, 500), paybill(c, 700)]);
      const d = await detail(c);
      expect(d.credit).toBe(200);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
      expect(await rows(`select id from invoices where customer_id = $1 and status = 'paid'`, [c.id])).toHaveLength(1);
    });

    it('a part while still online changes nothing today, and the rest renews after the end', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await paybill(c, BASIC);
      await ends(c, 2);
      const before = (await detail(c)).subscription.expiresAt;
      await paybill(c, 300);
      let d = await detail(c);
      expect(d.subscription).toMatchObject({ status: 'active', expiresAt: before });
      expect(await left(c)).toMatchObject({ amount: 700, credit: 300, dueNow: false });

      await ends(c, -3);
      await ctx.app.get(BillingCycleProcessor).runTenant(t.tenantId, new Date(new Date().setUTCHours(9, 0, 0, 0)));
      d = await detail(c);
      expect(d.credit).toBe(300);
      expect(daysLeft(d.subscription.expiresAt)).toBeLessThan(0);
      expect(await left(c)).toMatchObject({ amount: 700, dueNow: true });
      await paybill(c, 700);
      d = await detail(c);
      expect(d).toMatchObject({ credit: 0, customer: { status: 'active' } });
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
    });

    it('an upgrade paid before the end keeps the end date', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await paybill(c, BASIC);
      await ends(c, 10);
      const inv = (await api().post(`/customers/${c.id}/subscription`, { planId: proId }).expect(201)).body;
      await paybill(c, inv.amount - 100);
      expect((await detail(c)).subscription.plan.id).toBe(t.planId);
      expect(await left(c)).toMatchObject({ amount: 100, planId: proId });
      await paybill(c, 100);
      const d = await detail(c);
      expect(d.subscription.plan.id).toBe(proId);
      expect(d.credit).toBe(0);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(10, 0);
    });

    it('an upgrade difference paid after the end, in two payments at once, never buys a cheap month', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await paybill(c, BASIC);
      await ends(c, 10);
      const { amount } = (await api().post(`/customers/${c.id}/subscription`, { planId: proId }).expect(201)).body;
      expect(amount).toBeLessThan(BASIC);
      await ends(c, -0.01);
      await Promise.all([paybill(c, 200), paybill(c, amount - 200)]);
      expect((await detail(c)).credit).toBe(amount);
      expect(daysLeft((await detail(c)).subscription.expiresAt)).toBeLessThan(0);
      expect(await left(c)).toMatchObject({ amount: PRO - amount, price: PRO, planId: proId });
      await paybill(c, PRO - amount);
      const d = await detail(c);
      expect(d.subscription.plan.id).toBe(proId);
      expect(d.credit).toBe(0);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
    });

    it('a booked package asks for its own full price at the end', async () => {
      const small = await plan({ price: 500 });
      const c = await createCustomer(ctx, t, t.planId);
      await paybill(c, BASIC);
      await paybill(c, 100);
      await api().post(`/customers/${c.id}/subscription`, { planId: small });
      await paybill(c, 400);
      const d = await detail(c);
      expect(d.subscription.scheduledChange?.plan.id).toBe(small);
      expect(d.subscription.plan.id).toBe(t.planId);
      expect(d.credit).toBe(0);
    });

    it('offer days are added only when the (lower) price is fully paid', async () => {
      const mine = await plan({ price: 800 });
      await rows(
        `insert into campaigns (tenant_id, title, description, cta_label, offer_rules, starts_at, ends_at)
         values ($1, 'Extra days', 'x', 'Pay', '{"audience":"active","offerType":"extra_days","offerValue":5}', now() - interval '1 day', now() + interval '2 days')`,
        [t.tenantId],
      );
      const c = await createCustomer(ctx, t, mine);
      await rows(`update customers set status = 'active' where id = $1`, [c.id]);
      const app = api(await subscriberLogin(ctx, t, c.phone));
      const ask = async (body: object) => {
        const r = await app.post('/payments/initiate', { idempotencyKey: uniq('idem-'), ...body }).expect(201);
        const push = ctx.daraja.pushes.at(-1)!;
        expect(push.amount).toBe(r.body.amount);
        await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(push.checkoutRequestId, { amount: push.amount, receipt: receipt(), phone: c.phone })).expect(200);
        return r.body.amount as number;
      };
      // The customer may pay less than the sheet suggests; the next time it asks for the rest.
      expect(await ask({ planId: mine, amount: 300 })).toBe(300);
      expect(daysLeft((await detail(c)).subscription.expiresAt)).toBeLessThanOrEqual(0);
      expect(await left(c)).toMatchObject({ amount: 500 });
      expect(await ask({ planId: mine })).toBe(500);
      const days = daysLeft((await detail(c)).subscription.expiresAt);
      expect([30, 35]).toContain(Math.round(days));
      await rows(`update campaigns set ends_at = now() where tenant_id = $1`, [t.tenantId]);
    });

    it('a free package needs no money', async () => {
      const free = await plan({ price: 0 });
      const c = await createCustomer(ctx, t, t.planId);
      await api().post(`/customers/${c.id}/subscription`, { planId: free }).expect(201);
      const l = await left(c);
      expect(l).toMatchObject({ amount: 0, planId: free });
    });

    it('part shillings are kept on the payment and do not make up a missing shilling', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await paybill(c, '499.50');
      await paybill(c, '500.50');
      expect((await detail(c)).credit).toBe(999);
      expect(await left(c)).toMatchObject({ amount: 1 });
      expect((await rows(`select amount_received_cents::int as cents from payments where customer_id = $1 order by 1`, [c.id])).map((r) => r.cents)).toEqual([49950, 50050]);
      await paybill(c, 1);
      expect(daysLeft((await detail(c)).subscription.expiresAt)).toBeCloseTo(30, 0);
    });

    it('a one-hour hotspot package: half the price gives no internet', async () => {
      const hour = await plan({ kind: 'hotspot', price: 20, billingCycleDays: undefined, validity: { unit: 'hours', value: 1 } });
      const c = await createCustomer(ctx, t, hour);
      await paybill(c, 10);
      expect(daysLeft((await detail(c)).subscription.expiresAt)).toBeLessThanOrEqual(0);
      await paybill(c, 10);
      expect(daysLeft((await detail(c)).subscription.expiresAt) * 24).toBeCloseTo(1, 0);
    });

    it('another ISP and a customer without rights see nothing of it', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await ctx.http().get(`/customers/${c.id}`).set(auth(other.ownerToken)).expect(404);
      const s = await subscriberLogin(ctx, t, c.phone);
      await ctx.http().get(`/customers/${c.id}`).set(auth(s)).expect(403);
    });
  });

  describe('friend rewards wait 14 days and can be taken back', () => {
    const rewardsJob = (days = 0) => ctx.app.get(ReferralRewardsService).run(new Date(Date.now() + days * DAY));
    const program = (type: string, value: number) =>
      rows(
        `insert into referral_programs (tenant_id, is_active, reward_type, reward_value, qualifying_payment_count, max_referrals_per_month) values ($1, true, $2, $3, 1, 100)
         on conflict (tenant_id) do update set is_active = true, reward_type = excluded.reward_type, reward_value = excluded.reward_value, qualifying_payment_count = 1, max_referrals_per_month = 100`,
        [t.tenantId, type, value],
      );
    /** A referrer with paid internet, and a friend who has not paid yet. */
    async function pair(type: string, value: number) {
      await program(type, value);
      const [referrer, friend] = [await createCustomer(ctx, t, t.planId), await createCustomer(ctx, t, t.planId)];
      await paybill(referrer, BASIC);
      await rows(
        `insert into referrals (tenant_id, program_id, referrer_customer_id, referee_customer_id, code, status) select $1, id, $2, $3, $4, 'signed_up' from referral_programs where tenant_id = $1`,
        [t.tenantId, referrer.id, friend.id, uniq('R-')],
      );
      return { referrer, friend };
    }
    const reward = async (c: Customer) => (await rows(`select r.*, f.status as referral_status from referral_rewards r join referrals f on f.id = r.referral_id where r.customer_id = $1`, [c.id]))[0];
    const payment = async (c: Customer) => (await rows(`select id from payments where customer_id = $1 and credited_at is not null order by created_at desc limit 1`, [c.id]))[0].id as string;
    /** The only person at this ISP asks for the refund and approves it. */
    async function refund(c: Customer, amount?: number) {
      const r = await api().post(`/payments/${await payment(c)}/reversals`, { reason: 'Paid by mistake', ...(amount ? { amount } : {}) }).expect(201);
      await api().post(`/payments/reversals/${r.body.id}/approve`).expect(201);
      await api().post(`/payments/reversals/${r.body.id}/complete`, { reference: receipt() }).expect(201);
    }

    it('waits, shows the date to both sides, and is given once by two jobs at the same moment', async () => {
      const { referrer, friend } = await pair('credit', 200);
      await paybill(friend, 400);
      expect(await reward(referrer)).toBeUndefined();
      await paybill(friend, 600);
      const r = await reward(referrer);
      expect(daysLeft(r.give_after)).toBeCloseTo(14, 1);
      await rewardsJob(13);
      expect((await detail(referrer)).credit).toBe(0);

      const mine = api(await subscriberLogin(ctx, t, referrer.phone));
      expect((await mine.get('/me/referrals/rewards')).data[0]).toMatchObject({ state: 'waiting', waitingUntil: r.give_after.toISOString(), givenAt: null });
      const seen = (await api().get('/referrals')).data.find((x: Row) => x.reward && x.reward.waitingUntil === r.give_after.toISOString());
      expect(seen.reward).toMatchObject({ state: 'waiting', toRecover: 0 });
      expect((await api().get('/referrals/kpis')).rewardsWaiting).toBeGreaterThanOrEqual(1);

      await Promise.all([rewardsJob(15), rewardsJob(15)]);
      await rewardsJob(16);
      expect((await detail(referrer)).credit).toBe(200);
      expect(await reward(referrer)).toMatchObject({ referral_status: 'rewarded', taken_back_at: null });
    });

    it('a part refund changes nothing; a full one cancels a waiting reward for good', async () => {
      const { referrer, friend } = await pair('credit', 200);
      await paybill(friend, BASIC);
      await refund(friend, 100);
      expect((await reward(referrer)).taken_back_at).toBeNull();
      await refund(friend);
      expect(await reward(referrer)).toMatchObject({ status: 'revoked', taken_back_reason: 'payment_reversed', recover_cents: '0', referral_status: 'rejected' });
      await paybill(friend, 2 * BASIC);
      await rewardsJob(40);
      expect((await detail(referrer)).credit).toBe(0);
      expect(await rows(`select id from customer_credits where customer_id = $1 and kind = 'referral_reward'`, [referrer.id])).toHaveLength(0);
    });

    it('given and not used: taken back by a linked line, once, also when the provider says it again', async () => {
      const { referrer, friend } = await pair('credit', 200);
      await paybill(friend, BASIC);
      await rewardsJob(15);
      const id = await payment(friend);
      const back = () =>
        ctx.app.get(DatabaseService).withTenant(t.tenantId, async (tx) => {
          return ctx.app.get(ReversalsService).applyProviderReversal(tx, id, { reference: `REV-${id}`, amount: null, reason: 'Reversed by M-Pesa' }, noNotices());
        });
      await Promise.all([back(), back()]);
      await rewardsJob(20);
      const r = await reward(referrer);
      expect(r).toMatchObject({ status: 'revoked', recover_cents: '0' });
      const lines = await rows(`select id, amount from customer_credits where customer_id = $1 and kind = 'referral_reward' order by amount`, [referrer.id]);
      expect(lines.map((l) => l.amount)).toEqual([-200, 200]);
      expect(r.taken_back_credit_id).toBe(lines[0].id);
      expect((await detail(referrer)).credit).toBe(0);
    });

    it('given and already spent: shown as to recover, the referrer stays online and owes nothing', async () => {
      const { referrer, friend } = await pair('credit', 200);
      await paybill(friend, BASIC);
      await rewardsJob(15);
      await ends(referrer, -0.01);
      await paybill(referrer, 800); // 800 + the 200 reward buys a month
      await paybill(referrer, 50); // their own money, paid later
      const before = await detail(referrer);
      expect(before.credit).toBe(50);
      await refund(friend);
      const after = await detail(referrer);
      expect(after.credit).toBe(50);
      expect(after.subscription).toMatchObject({ status: 'active', expiresAt: before.subscription.expiresAt });
      expect(await reward(referrer)).toMatchObject({ recover_cents: '20000' });
      expect((await api().get('/referrals/kpis')).rewardsToRecover).toBeGreaterThanOrEqual(200);
      const row = (await api().get('/referrals')).data.find((x: Row) => x.reward?.toRecover === 200);
      expect(row.reward).toMatchObject({ state: 'cancelled', reason: 'payment_reversed' });
    });

    it('free days: removed while they are ahead, recorded when used', async () => {
      const a = await pair('free_days', 5);
      await paybill(a.friend, BASIC);
      await rewardsJob(15);
      expect(daysLeft((await detail(a.referrer)).subscription.expiresAt)).toBeCloseTo(35, 0);
      await refund(a.friend);
      expect(daysLeft((await detail(a.referrer)).subscription.expiresAt)).toBeCloseTo(30, 0);
      expect(await reward(a.referrer)).toMatchObject({ recover_cents: '0' });

      const b = await pair('free_days', 5);
      await paybill(b.friend, BASIC);
      await rewardsJob(15);
      await ends(b.referrer, 2);
      await refund(b.friend);
      expect(daysLeft((await detail(b.referrer)).subscription.expiresAt)).toBeCloseTo(2, 0);
      expect(Number((await reward(b.referrer)).recover_cents)).toBe(Math.round((5 * BASIC * 100) / 30));
    });

    it('a discount code stops working', async () => {
      const { referrer, friend } = await pair('discount', 20);
      await paybill(friend, BASIC);
      await rewardsJob(15);
      const code = (await rows(`select code from vouchers where id = $1`, [(await reward(referrer)).voucher_id]))[0].code;
      const mine = api(await subscriberLogin(ctx, t, referrer.phone));
      const quote = async () => (await mine.post('/me/vouchers/quote', { code, planId: t.planId })).body.ok;
      expect(await quote()).toBe(true);
      await refund(friend);
      expect(await quote()).toBe(false);
      expect((await reward(referrer)).recover_cents).toBe('0');
    });

    it('undoing a statement import takes the reward back too', async () => {
      const { referrer, friend } = await pair('credit', 200);
      const at = new Date(Date.now() + 3 * 3_600_000 - 3_600_000).toISOString();
      const csv = ['Organisation,TEST ISP,Short Code,' + t.shortcode, 'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,Balance,Other Party Info,A/C No.', `${receipt()},${at.slice(8, 10)}-${at.slice(5, 7)}-${at.slice(0, 4)} ${at.slice(11, 19)},Pay Bill,Completed,"${BASIC}",,0,JANE,${friend.accountNumber}`].join('\n');
      const imported = (await api().post('/payments/statements/import', { csv }).expect(201)).body;
      expect(await reward(referrer)).toMatchObject({ status: 'pending' });
      await api().post(`/payments/statements/${imported.id}/undo`, { reason: 'Wrong Paybill' }).expect(201);
      if ((await reward(referrer)).taken_back_at === null) await api().post(`/payments/statements/${imported.id}/undo/approve`).expect(201);
      expect(await reward(referrer)).toMatchObject({ status: 'revoked', taken_back_reason: 'payment_reversed' });
    });

    it('a friend who left earns nothing, and rewards from before this rule are never touched', async () => {
      const gone = await pair('credit', 200);
      await paybill(gone.friend, BASIC);
      await rows(`update customers set deleted_at = now() where id = $1`, [gone.friend.id]);
      const old = await pair('credit', 200);
      await paybill(old.friend, BASIC);
      await rows(`update referral_rewards set give_after = null where customer_id = $1`, [old.referrer.id]);
      await rewardsJob(15);
      expect(await reward(gone.referrer)).toMatchObject({ status: 'revoked', taken_back_reason: 'friend_left' });
      await refund(old.friend);
      await rewardsJob(20);
      expect(await reward(old.referrer)).toMatchObject({ status: 'pending', given_at: null, taken_back_at: null });
    });
  });

  describe('one offer a day per customer', () => {
    const yes = async () => {
      const c = await createCustomer(ctx, other, other.planId);
      await rows(`update customers set status = 'active', marketing_consent = true where id = $1`, [c.id]);
      return c;
    };
    const message = (body: object = {}) => api(other.ownerToken).post('/broadcasts', { kind: 'offer', type: 'promo', title: 'Big sale', body: 'Half price today', segment: 'all', channels: ['in_app'], ...body });
    const got = async (c: Customer, type = 'promo') => (await rows(`select id from notifications where customer_id = $1 and type = $2`, [c.id, type])).length;
    const audience = (q = 'kind=offer&type=promo') => api(other.ownerToken).get(`/broadcasts/audience?segment=all&${q}`);

    it('holds when a bulk offer and a campaign run at the same moment; notices always go out', async () => {
      const c = await yes();
      const no = await createCustomer(ctx, other, other.planId);
      await rows(
        `insert into subscriptions (tenant_id, customer_id, plan_id, status, expires_at) values ($1, $2, $3, 'active', now() + interval '9 days')
         on conflict (tenant_id, customer_id) do update set status = 'active', expires_at = excluded.expires_at`,
        [other.tenantId, c.id, other.planId],
      );
      await rows(
        `insert into campaigns (tenant_id, title, description, cta_label, offer_rules, starts_at, ends_at)
         values ($1, 'Weekend deal', 'Renew early', 'Renew', '{"audience":"active","offerType":"amount_off_fixed","offerValue":100}', now() - interval '1 day', now() + interval '5 days')`,
        [other.tenantId],
      );
      expect(await audience()).toMatchObject({ kind: 'offer', total: 2, recipients: 1, excludedNoConsent: 1, excludedOfferToday: 0 });
      const offers = ctx.app.get(OffersService);
      await Promise.all([message(), message({ title: 'Second sale' }), offers.notifyEligible(other.tenantId), offers.notifyEligible(other.tenantId)]);
      expect(await got(c)).toBe(1);
      expect(await got(no)).toBe(0);
      expect(await rows(`select id from offer_sends where customer_id = $1`, [c.id])).toHaveLength(1);
      expect(await audience()).toMatchObject({ recipients: 0, excludedNoConsent: 1, excludedOfferToday: 1 });

      const notice = await message({ kind: 'notice', type: 'outage', title: 'Planned work' }).expect(201);
      expect(notice.body).toMatchObject({ kind: 'notice', recipientCount: 2 });
      expect([await got(c, 'outage'), await got(no, 'outage')]).toEqual([1, 1]);

      // The next day they can get one again.
      await rows(`update offer_sends set day = day - 1 where customer_id = $1`, [c.id]);
      await rows(`update campaign_events set created_at = created_at - interval '1 day' where customer_id = $1`, [c.id]);
      expect(await audience()).toMatchObject({ recipients: 1, excludedOfferToday: 0 });
    });

    it('older apps that do not say: a promotion is an offer, all else a notice; a promotion cannot be called a notice', async () => {
      const c = await yes();
      expect((await message({ kind: undefined }).expect(201)).body.kind).toBe('offer');
      expect((await message({ kind: undefined, type: 'system' }).expect(201)).body.kind).toBe('notice');
      expect((await message({ kind: 'notice' }).expect(400)).body.error).toBe('BROADCAST_KIND_MISMATCH');
      expect([await got(c), await got(c, 'system')]).toEqual([1, 1]);
    });

    it('needs the permission, and one ISP does not use up another ISP’s offer', async () => {
      const tech = await inviteStaff(ctx, other, 'tech_support');
      await api(tech.token).post('/broadcasts', { kind: 'offer', type: 'promo', title: 'Big sale', body: 'x', segment: 'all', channels: ['in_app'] }).expect(403);
      expect(await rows(`select id from offer_sends where tenant_id = $1`, [t.tenantId])).toHaveLength(0);
    });
  });

  it('the release reports only read, name nobody, and find no differences', async () => {
    const run = (what: string) => execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/cli/money-rules.ts', what], { cwd: resolve(__dirname, '..'), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    const c = await createCustomer(ctx, t, t.planId);
    await paybill(c, 600);
    const state = () => rows(`select (select count(*) from customer_credits) credits, (select count(*) from invoices) invoices, (select max(updated_at) from payments) payments`);
    const before = await state();
    const affected = run('affected');
    const balances = run('balances');
    expect(await state()).toEqual(before);
    for (const text of [affected, balances]) {
      expect(text).toContain(t.slug);
      expect(text).not.toContain(c.phone);
      expect(text).not.toContain('Jane');
    }
    expect(affected).toContain('part_paid_invoices');
    expect(balances).toContain('No differences.');
    // A payment that never reached the customer's account is listed.
    const [odd] = await rows(`insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, credited_at) values ($1, $2, 'manual', 'cash', 'success', 7, 7, now()) returning id`, [t.tenantId, c.id]);
    expect(run('balances')).toContain(odd.id);
    await rows(`update payments set status = 'failed', credited_at = null where id = $1`, [odd.id]);
  });

  it('confirm twice at once credits once', async () => {
    const c = await createCustomer(ctx, t, t.planId);
    const [p] = await rows(`insert into payments (tenant_id, customer_id, provider, method, status, amount) values ($1, $2, 'manual', 'cash', 'pending', 600) returning id`, [t.tenantId, c.id]);
    const code = receipt();
    const go = () => ctx.app.get(DatabaseService).withTenant(t.tenantId, (tx) => ctx.app.get(PaymentLedger).confirm(tx, p.id, { amountReceived: 600, receipt: code }));
    await Promise.allSettled([go(), go()]);
    expect((await detail(c)).credit).toBe(600);
  });
});
