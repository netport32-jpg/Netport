import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { BillingService } from '../src/billing/billing.service';
import { encryptSecret } from '../src/common/crypto';
import { DatabaseService } from '../src/database/database.service';
import { AccessProcessor } from '../src/network/access.processor';
import { RouterAdapterFactory, RouterError } from '../src/network/adapters';
import { HubClient } from '../src/network/hub.client';
import { PAID_CHECK_PER_ROUTER, ReconcilerService } from '../src/network/reconciler.service';
import { auth, createCustomer, createTestContext, receipt, setupTenant, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

const DAY = 86_400_000;
const BASIC = 1500;
const PRO = 3000;

jest.setTimeout(120_000);

/**
 * What a payment buys, and that the customer is online afterwards. Numbers in the test names are
 * the cases of the payment integrity plan.
 */
describe('Payments: service time and access', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let proId: string;
  let radius: { id: string; tunnelIp: string };
  let disconnect: jest.SpyInstance;

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    disconnect = jest.spyOn(ctx.app.get(HubClient), 'disconnect');
    t = await setupTenant(ctx, { planPrice: BASIC });
    // These tests give many customers credit in one day; the daily staff limit has its own tests.
    await ctx.http().put('/approvals/credit-limit').set(auth(t.ownerToken)).send({ limitKes: 1_000_000 }).expect(200);
    proId = (await ctx.http().post('/plans').set(auth(t.ownerToken)).send({ name: 'Pro 20', speedMbps: 20, price: PRO, billingCycleDays: 30 }).expect(201)).body.id;
    radius = (await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201)).body.router;
  });
  beforeEach(() => disconnect.mockReset().mockResolvedValue({ acked: true }));
  afterAll(async () => ctx?.close());

  /** The sums that must hold after every payment, refund or change. */
  afterEach(async () => {
    const wrongInvoices = await rows(
      `select i.number, i.status, i.amount, coalesce(sum(c.amount) filter (where c.kind = 'invoice_settlement'), 0)::int as used
         from invoices i left join customer_credits c on c.invoice_id = i.id where i.tenant_id = $1 group by i.id
       having coalesce(sum(c.amount) filter (where c.kind = 'invoice_settlement'), 0) <> case when i.status = 'paid' then -i.amount else 0 end`,
      [t.tenantId],
    );
    expect(wrongInvoices).toEqual([]);
    const wrongPayments = await rows(
      `select p.id from payments p left join customer_credits c on c.payment_id = p.id and c.kind = 'payment'
        where p.tenant_id = $1 and p.credited_at is not null group by p.id having count(c.id) <> 1 or sum(c.amount) <> p.amount_received`,
      [t.tenantId],
    );
    expect(wrongPayments).toEqual([]);
    const totals = await rows(`select customer_id, sum(amount)::int as total from customer_credits where tenant_id = $1 group by 1`, [t.tenantId]);
    for (const r of totals) {
      const res = await ctx.http().get(`/customers/${r.customer_id}`).set(auth(t.ownerToken));
      if (res.status === 200) expect({ id: r.customer_id, credit: res.body.credit }).toEqual({ id: r.customer_id, credit: r.total });
    }
  });

  const rows = async (q: string, p: unknown[] = []) => (await ctx.admin.query(q, p)).rows as Record<string, any>[];
  const detail = async (id: string) => (await ctx.http().get(`/customers/${id}`).set(auth(t.ownerToken)).expect(200)).body;
  const daysLeft = (iso: string) => (new Date(iso).getTime() - Date.now()) / DAY;
  const giveCredit = (id: string, amount: number) => ctx.http().post(`/customers/${id}/credit`).set(auth(t.ownerToken)).send({ amount, note: 'cash at office' }).expect(201);
  const choose = async (id: string, planId: string) => (await ctx.http().post(`/customers/${id}/subscription`).set(auth(t.ownerToken)).send({ planId }).expect(201)).body;

  /** Paybill payment, matched by account number. */
  const paybill = (c: { accountNumber: string; phone: string }, amount: number) =>
    ctx
      .http()
      .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
      .send({ TransactionType: 'Pay Bill', TransID: receipt(), TransTime: '20261123101500', TransAmount: String(amount), BusinessShortCode: t.shortcode, BillRefNumber: c.accountNumber, MSISDN: c.phone, FirstName: 'JANE' })
      .expect(200);

  /** The M-Pesa prompt: returns what the customer was asked for, after paying exactly that. */
  async function payPrompt(c: { phone: string }, token: string, body: { planId?: string; invoiceId?: string }) {
    const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('idem-'), ...body }).expect(201);
    const push = ctx.daraja.pushes.at(-1)!;
    expect(push.amount).toBe(res.body.amount);
    await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(push.checkoutRequestId, { amount: push.amount, receipt: receipt(), phone: c.phone })).expect(200);
    return res.body.amount as number;
  }

  /** Paid customer on Basic with a PPPoE login on the RADIUS router (or on `nasId`). */
  async function customer(opts: { nasId?: string } = {}) {
    const c = await createCustomer(ctx, t, t.planId);
    await giveCredit(c.id, BASIC);
    const username = uniq('ppp-');
    const sa = await ctx
      .http()
      .post('/network/service-accounts')
      .set(auth(t.ownerToken))
      .send({ customerId: c.id, nasId: opts.nasId ?? radius.id, type: 'pppoe', username, password: 'S3cret-pw' })
      .expect(201);
    return { ...c, accountId: sa.body.id as string, username };
  }
  type Customer = Awaited<ReturnType<typeof customer>>;

  /** The paid time ended three days ago and the billing run has switched the customer off. */
  async function expire(c: Customer) {
    const noon = new Date();
    noon.setUTCHours(9, 0, 0, 0);
    await ctx.admin.query(`update subscriptions set expires_at = $2 where customer_id = $1`, [c.id, new Date(noon.getTime() - 3 * DAY)]);
    await ctx.app.get(BillingCycleProcessor).runTenant(t.tenantId, noon);
    expect((await detail(c.id)).customer.status).toBe('expired');
  }

  /** Every waiting order for this customer, through the worker. */
  async function work(c: Customer) {
    for (const r of await rows(`select id from access_commands where customer_id = $1 and status = 'queued' order by created_at`, [c.id])) {
      await ctx.app.get(AccessProcessor).execute(t.tenantId, r.id).catch(() => undefined);
    }
  }
  const lastCommand = async (c: Customer) => (await rows(`select * from access_commands where customer_id = $1 order by created_at desc limit 1`, [c.id]))[0];
  const login = async (c: Customer) =>
    (
      await ctx
        .http()
        .post('/radius/authorize')
        .set('Authorization', 'Bearer test-hub-token-test-hub-token-0123456789')
        .send({ 'NAS-IP-Address': radius.tunnelIp, 'User-Name': c.username })
    ).body;

  /** NetPort says active, the login is allowed at full speed, and the router was told. */
  async function expectOnline(c: Customer) {
    await work(c);
    const d = await detail(c.id);
    expect({ customer: d.customer.status, subscription: d.subscription.status, account: d.serviceAccounts[0].status }).toEqual({ customer: 'active', subscription: 'active', account: 'active' });
    expect((await login(c))['reply:Mikrotik-Rate-Limit']?.value).toBeDefined();
    expect(await lastCommand(c)).toMatchObject({ action: 'restore', status: 'applied' });
  }
  const session = (c: Customer, status: 'Start' | 'Stop') =>
    ctx
      .http()
      .post('/radius/accounting')
      .set('Authorization', 'Bearer test-hub-token-test-hub-token-0123456789')
      .send({ 'NAS-IP-Address': radius.tunnelIp, 'User-Name': c.username, 'Acct-Session-Id': `s-${c.username}`, 'Acct-Status-Type': status, 'Acct-Session-Time': 60 })
      .expect(204);

  describe('an upgrade that was waiting when the service ended', () => {
    it('11: paying what is asked gives a full period on the new package, from now, online', async () => {
      const c = await customer();
      const upgrade = await choose(c.id, proId);
      expect(upgrade).toMatchObject({ status: 'open' });
      await expire(c);
      const token = await subscriberLogin(ctx, t, c.phone);
      const asked = await payPrompt(c, token, { planId: proId });
      const s = (await detail(c.id)).subscription;
      expect(s.plan.id).toBe(proId);
      expect(daysLeft(s.expiresAt)).toBeCloseTo(30, 0);
      expect(asked).toBe(PRO);
      await expectOnline(c);
    });

    it('11: the amount due shown after expiry is the full price, and paying it at the Paybill works', async () => {
      const c = await customer();
      await choose(c.id, proId);
      await expire(c);
      expect((await detail(c.id)).subscription.outstandingBalance).toBe(PRO);
      await paybill(c, PRO);
      const d = await detail(c.id);
      expect(d.subscription.plan.id).toBe(proId);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
      expect(d.credit).toBe(0);
      await expectOnline(c);
    });

    it('11: paying the full price just after the end, before any billing run, still gives a full period', async () => {
      const c = await customer();
      await choose(c.id, proId);
      await ctx.admin.query(`update subscriptions set expires_at = now() - interval '5 minutes' where customer_id = $1`, [c.id]);
      await paybill(c, PRO);
      const d = await detail(c.id);
      expect(d.subscription.plan.id).toBe(proId);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
      expect(d.credit).toBe(0);
      await expectOnline(c);
    });

    it('11: only the old price difference arrives: it stays as credit, and the rest buys the full month', async () => {
      const c = await customer();
      await ctx.admin.query(`update subscriptions set expires_at = now() + interval '10 days' where customer_id = $1`, [c.id]);
      const upgrade = await choose(c.id, proId);
      await ctx.admin.query(`update subscriptions set expires_at = now() - interval '5 minutes' where customer_id = $1`, [c.id]);
      await paybill(c, upgrade.amount);
      const d = await detail(c.id);
      expect(upgrade.amount).toBe(500);
      expect(d.credit).toBe(upgrade.amount);
      expect(d.subscription.leftToPay).toMatchObject({ planId: proId, price: PRO, amount: PRO - upgrade.amount, dueNow: true });
      expect(daysLeft(d.subscription.expiresAt)).toBeLessThan(0);
      await paybill(c, PRO - upgrade.amount);
      const after = await detail(c.id);
      expect(after.subscription.plan.id).toBe(proId);
      expect(after.credit).toBe(0);
      expect(daysLeft(after.subscription.expiresAt)).toBeCloseTo(30, 0);
      await expectOnline(c);
    });
  });

  describe('a paused package', () => {
    const pause = async (c: Customer) => {
      await ctx.http().post(`/customers/${c.id}/pause`).set(auth(t.ownerToken)).send({ days: 10 }).expect((r) => expect(r.status).toBeLessThan(300));
      await work(c);
      expect((await detail(c.id)).subscription.status).toBe('paused');
    };

    it('12: paying from the app ends the pause, keeps the days left and reconnects', async () => {
      const c = await customer();
      const token = await subscriberLogin(ctx, t, c.phone);
      await pause(c);
      await payPrompt(c, token, { planId: t.planId });
      expect(daysLeft((await detail(c.id)).subscription.expiresAt)).toBeCloseTo(60, 0);
      await expectOnline(c);
    });

    it('12: paying at the Paybill, with no invoice waiting, does the same', async () => {
      const c = await customer();
      await pause(c);
      await paybill(c, BASIC);
      expect(daysLeft((await detail(c.id)).subscription.expiresAt)).toBeCloseTo(60, 0);
      await expectOnline(c);
    });

    it('12: too little money stays as credit and the pause goes on', async () => {
      const c = await customer();
      await pause(c);
      await paybill(c, 100);
      expect(await detail(c.id)).toMatchObject({ credit: 100, subscription: { status: 'paused' } });
    });
  });

  describe('a suspended customer', () => {
    const suspend = async (c: Customer, suspensionReason: string) => {
      await ctx.http().patch(`/customers/${c.id}/status`).set(auth(t.ownerToken)).send({ status: 'suspended', suspensionReason, reason: 'Told by phone' }).expect(200);
      await work(c);
    };

    it('13: suspended for abuse: the money is credited, the customer stays suspended until staff lift it', async () => {
      const c = await customer();
      await expire(c);
      await suspend(c, 'abuse');
      await paybill(c, BASIC);
      await work(c);
      const d = await detail(c.id);
      expect(d.customer.status).toBe('suspended');
      expect(d.serviceAccounts[0].status).toBe('suspended');
      expect(d.credit).toBe(BASIC);

      // Lifting it uses the money that waited: a full period from that day.
      await ctx.http().patch(`/customers/${c.id}/status`).set(auth(t.ownerToken)).send({ status: 'active' }).expect(200);
      const after = await detail(c.id);
      expect(daysLeft(after.subscription.expiresAt)).toBeCloseTo(30, 0);
      expect(after.credit).toBe(0);
      await expectOnline(c);
    });

    it('14: suspended for debt: paying part changes nothing, paying enough reconnects', async () => {
      const c = await customer();
      await expire(c);
      await suspend(c, 'non_payment');
      await paybill(c, 500);
      expect(await detail(c.id)).toMatchObject({ credit: 500, customer: { status: 'suspended' } });
      await paybill(c, BASIC - 500);
      expect(daysLeft((await detail(c.id)).subscription.expiresAt)).toBeCloseTo(30, 0);
      await expectOnline(c);
    });

    it('14: suspended for an old debt with paid days left: paying the debt gives those days back', async () => {
      const c = await customer();
      await oldDebt(c.id, 700);
      await suspend(c, 'non_payment');
      await paybill(c, 700);
      const d = await detail(c.id);
      expect(d.credit).toBe(0);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
      await expectOnline(c);
    });
  });

  describe('suspension details', () => {
    it('a reason is required, staff see it, the customer does not, and it can be changed', async () => {
      const c = await customer();
      const token = await subscriberLogin(ctx, t, c.phone);
      const patch = (body: object) => ctx.http().patch(`/customers/${c.id}/status`).set(auth(t.ownerToken)).send(body);
      expect((await patch({ status: 'suspended' }).expect(400)).body.error).toBe('SUSPENSION_REASON_REQUIRED');
      expect((await patch({ status: 'suspended', suspensionReason: 'abuse', reason: 'Resells' }).expect(200)).body.suspension).toMatchObject({ reason: 'abuse', note: 'Resells' });
      await patch({ status: 'suspended', suspensionReason: 'non_payment' }).expect(200);
      expect((await detail(c.id)).customer.suspension).toMatchObject({ reason: 'non_payment' });
      expect(await rows(`select id from access_commands where customer_id = $1 and action = 'suspend'`, [c.id])).toHaveLength(1);
      const me = await ctx.http().get('/me').set(auth(token));
      expect(JSON.stringify(me.body)).not.toContain('non_payment');
      await patch({ status: 'active' }).expect(200);
      expect((await detail(c.id)).customer).toMatchObject({ status: 'active', suspension: null });
      await expectOnline(c);
    });

    it('suspended before reasons existed: a payment reconnects, as before', async () => {
      const c = await customer();
      await expire(c);
      await ctx.admin.query(`update customers set status = 'suspended' where id = $1`, [c.id]);
      expect((await detail(c.id)).customer.suspension).toMatchObject({ reason: null });
      await paybill(c, BASIC);
      await expectOnline(c);
    });

    it('extra time and the end of a pause do not lift a suspension for abuse', async () => {
      const c = await customer();
      await ctx.http().post(`/customers/${c.id}/pause`).set(auth(t.ownerToken)).send({ days: 5 });
      await ctx.http().patch(`/customers/${c.id}/status`).set(auth(t.ownerToken)).send({ status: 'suspended', suspensionReason: 'abuse' }).expect(200);
      await ctx.http().post(`/customers/${c.id}/resume`).set(auth(t.ownerToken));
      await ctx.http().post(`/customers/${c.id}/extend`).set(auth(t.ownerToken)).send({ amount: 2, unit: 'days', reason: 'outage' }).expect(200);
      const d = await detail(c.id);
      expect({ customer: d.customer.status, sub: d.subscription.status, account: d.serviceAccounts[0].status }).toEqual({ customer: 'suspended', sub: 'suspended', account: 'suspended' });
    });
  });

  it('a dearer package was chosen but only the usual price arrives: the usual package runs, the customer is online', async () => {
    const c = await customer();
    await choose(c.id, proId);
    await expire(c);
    await paybill(c, BASIC);
    const d = await detail(c.id);
    expect(d.subscription.plan.id).toBe(t.planId);
    expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
    expect(d.credit).toBe(0);
    await expectOnline(c);
  });

  it('choosing a package that the credit does not cover never buys another one', async () => {
    const c = await customer();
    await expire(c);
    await ctx.admin.query(`insert into customer_credits (tenant_id, customer_id, amount, kind, note) values ($1, $2, $3, 'adjustment', 'paid ahead')`, [t.tenantId, c.id, BASIC]);
    expect(await choose(c.id, proId)).toMatchObject({ status: 'open', amount: PRO });
    expect(await detail(c.id)).toMatchObject({ credit: BASIC, customer: { status: 'expired' } });
  });

  it('15: too little, then the rest: online after the second payment', async () => {
    const c = await customer();
    await expire(c);
    await paybill(c, 900);
    expect(await detail(c.id)).toMatchObject({ credit: 900, customer: { status: 'expired' }, subscription: { outstandingBalance: 600 } });
    await paybill(c, 600);
    await expectOnline(c);
  });

  it('16: too much: one period, the rest is credit', async () => {
    const c = await customer();
    await expire(c);
    await paybill(c, BASIC + 400);
    expect((await detail(c.id)).credit).toBe(400);
    expect(daysLeft((await detail(c.id)).subscription.expiresAt)).toBeCloseTo(30, 0);
    await expectOnline(c);
  });

  /** What an import leaves for a customer who owed money in the old system. */
  const oldDebt = (customerId: string, amount: number) =>
    ctx.admin.query(
      `insert into invoices (tenant_id, customer_id, number, kind, subtotal, amount, period_days, description, due_at) values ($1, $2, $3, 'manual', $4, $4, 0, 'Opening balance', now())`,
      [t.tenantId, customerId, uniq('OLD-'), amount],
    );

  describe('a customer in debt', () => {
    /** What the pay screen works out: package price less the credit (or plus the debt) it was given. */
    async function shown(token: string, planId: string) {
      const quote = await ctx.http().get('/me/plan-change/quote').query({ planId }).set(auth(token)).expect(200);
      const info = await ctx.http().get('/me/payment-instructions').set(auth(token)).expect(200);
      return Math.max(0, quote.body.amount - info.body.creditBalance);
    }

    it('17: the prompt asks for the older debt too, the screen shows the same amount, and paying it reconnects', async () => {
      const c = await customer();
      await expire(c);
      await oldDebt(c.id, 500);
      const token = await subscriberLogin(ctx, t, c.phone);
      const onScreen = await shown(token, t.planId);
      const asked = await payPrompt(c, token, { planId: t.planId });
      expect(asked).toBe(BASIC + 500);
      expect(onScreen).toBe(asked);
      const d = await detail(c.id);
      expect(d.credit).toBe(0);
      expect(d.subscription.outstandingBalance).toBe(0);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(30, 0);
      await expectOnline(c);
    });

    it('17: a balance below zero is part of the amount', async () => {
      const c = await customer();
      await expire(c);
      await giveCredit(c.id, -300);
      const token = await subscriberLogin(ctx, t, c.phone);
      const onScreen = await shown(token, t.planId);
      expect(await payPrompt(c, token, { planId: t.planId })).toBe(BASIC + 300);
      expect(onScreen).toBe(BASIC + 300);
      await expectOnline(c);
    });

    it('17: credit that covers the package but not the older debt is not called paid', async () => {
      const c = await customer();
      await ctx.admin.query(`insert into customer_credits (tenant_id, customer_id, amount, kind, note) values ($1, $2, $3, 'adjustment', 'paid ahead')`, [t.tenantId, c.id, BASIC]);
      await oldDebt(c.id, 500);
      const token = await subscriberLogin(ctx, t, c.phone);
      expect(await payPrompt(c, token, { planId: t.planId })).toBe(500);
      const d = await detail(c.id);
      expect(d.credit).toBe(0);
      expect(daysLeft(d.subscription.expiresAt)).toBeCloseTo(60, 0);
    });
  });

  it('payments for one customer at the same moment never block each other', async () => {
    const deadlocks = async () => (await rows(`select deadlocks::int as n from pg_stat_database where datname = current_database()`))[0].n as number;
    const before = await deadlocks();
    for (let round = 0; round < 6; round++) {
      const c = await createCustomer(ctx, t, t.planId);
      await Promise.all(Array.from({ length: 6 }, () => paybill(c, 500)));
      expect((await rows(`select coalesce(sum(amount), 0)::int as paid from customer_credits where customer_id = $1 and kind = 'payment'`, [c.id]))[0].paid).toBe(3000);
    }
    await new Promise((r) => setTimeout(r, 1500)); // the database publishes its counters about once a second
    expect((await deadlocks()) - before).toBe(0);
  });

  it('a deleted customer who pays is not reconnected; the money stays on the account', async () => {
    const c = await customer();
    await expire(c);
    await ctx.http().delete(`/customers/${c.id}`).set(auth(t.ownerToken)).expect(200);
    await ctx.admin.query(`insert into customer_credits (tenant_id, customer_id, amount, kind, note) values ($1, $2, $3, 'adjustment', 'late money')`, [t.tenantId, c.id, BASIC]);
    await ctx.app.get(DatabaseService).withTenant(t.tenantId, (tx) => ctx.app.get(BillingService).settle(tx, t.tenantId, c.id));
    expect(await rows(`select status from subscriptions where customer_id = $1`, [c.id])).toEqual([{ status: 'cancelled' }]);
    expect(await rows(`select status from service_accounts where customer_id = $1`, [c.id])).toEqual([{ status: 'suspended' }]);
  });

  it('paying for another package after staff gave a few free days: the paid package is what the customer gets', async () => {
    const c = await customer();
    await expire(c);
    await choose(c.id, proId);
    await ctx.http().post(`/customers/${c.id}/extend`).set(auth(t.ownerToken)).send({ amount: 2, unit: 'days', reason: 'goodwill' }).expect(200);
    await paybill(c, PRO);
    const s = (await detail(c.id)).subscription;
    expect(s.scheduledChange?.plan.id).toBe(proId);
    expect(daysLeft(s.expiresAt)).toBeGreaterThan(29.9);
  });

  describe('the hub or the router does not answer', () => {
    /** Tries until the worker gives up. */
    async function giveUp(c: Customer) {
      for (let i = 0; i < 6; i++) await work(c);
    }
    const check = async () => {
      // Pretend five minutes passed since the last try.
      await ctx.admin.query(`alter table access_commands disable trigger user`).catch(() => undefined);
      await ctx.admin.query(`update access_commands set updated_at = now() - interval '6 minutes' where tenant_id = $1`, [t.tenantId]);
      await ctx.admin.query(`alter table access_commands enable trigger user`).catch(() => undefined);
      return ctx.app.get(ReconcilerService).checkPaidAccess();
    };

    it('20: the hub is off during the payment and comes back after all tries: online without staff', async () => {
      const c = await customer();
      await expire(c);
      await work(c);
      await session(c, 'Start');
      disconnect.mockReset().mockRejectedValue(new Error('hub unreachable'));
      await paybill(c, BASIC);
      await giveUp(c);
      expect(await lastCommand(c)).toMatchObject({ action: 'restore', status: 'failed' });
      // Still off: one more try each time, and never "done".
      expect((await check()).queued).toBeGreaterThanOrEqual(1);
      await work(c);
      expect(await lastCommand(c)).toMatchObject({ action: 'restore', status: 'failed' });

      disconnect.mockReset().mockResolvedValue({ acked: true });
      await check();
      await work(c);
      await session(c, 'Stop'); // the router closes the old session
      await expectOnline(c);
      // Nothing left to repair.
      await check();
      expect((await rows(`select 1 from access_commands where customer_id = $1 and status = 'queued'`, [c.id])).length).toBe(0);
    });

    it('20: the same for a router that NetPort controls directly', async () => {
      const [nas] = await rows(
        `insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, mode) values ($1, 'edge', '10.64.0.90', 'api', $2, 'api') returning id`,
        [t.tenantId, encryptSecret('router-pw', t.tenantId)],
      );
      const c = await customer({ nasId: nas.id });
      const setEnabled = jest.fn().mockRejectedValue(new RouterError('Router unreachable: timeout'));
      const core = jest.spyOn(ctx.app.get(RouterAdapterFactory), 'core').mockImplementation(() => ({ setEnabled }) as never);
      await expire(c);
      await paybill(c, BASIC);
      await giveUp(c);
      expect(await lastCommand(c)).toMatchObject({ action: 'restore', status: 'failed' });
      setEnabled.mockReset().mockResolvedValue({ changed: true });
      await check();
      await work(c);
      expect(setEnabled).toHaveBeenCalledWith('pppoe', c.username, true);
      expect(await lastCommand(c)).toMatchObject({ action: 'restore', status: 'applied' });
      core.mockRestore();
    });

    it('20: an account switched off by the system for a customer who has paid is switched on; one staff switched off is not', async () => {
      const c = await customer();
      const manual = await customer();
      await ctx.http().post(`/network/service-accounts/${manual.accountId}/suspend`).set(auth(t.ownerToken)).expect(201);
      await ctx.http().post(`/customers/${c.id}/pause`).set(auth(t.ownerToken)).send({ days: 5 });
      await work(c);
      await work(manual);
      // What a payment during a pause used to leave behind.
      await ctx.admin.query(`update subscriptions set status = 'active', paused_at = null, paused_until = null where customer_id = $1`, [c.id]);
      await check();
      await expectOnline(c);
      expect((await detail(manual.id)).serviceAccounts[0].status).toBe('suspended');
    });

    it('20: a router that comes back gets its paid customers a part at a time', async () => {
      const [nas] = await rows(`insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, mode) values ($1, 'busy', '10.64.0.91', 'api', 'x', 'api') returning id`, [t.tenantId]);
      const extra = 7;
      await ctx.admin.query(
        `with c as (
           insert into customers (tenant_id, account_number, full_name, phone, status)
           select $1, 'BUSY' || n, 'Busy ' || n, '2541' || lpad(n::text, 8, '0'), 'active' from generate_series(1, $4::int) n returning id
         ), s as (
           insert into subscriptions (tenant_id, customer_id, plan_id, status, expires_at) select $1, id, $2, 'active', now() + interval '20 days' from c returning id
         ), a as (
           insert into service_accounts (tenant_id, customer_id, nas_id, type, username) select $1, id, $3, 'pppoe', 'busy-' || id from c returning id, customer_id
         )
         insert into access_commands (tenant_id, customer_id, target_type, target_id, action, status, attempts, idempotency_key, requested_by_type)
         select $1, customer_id, 'service_account', id, 'restore', 'failed', 5, 'busy-' || id, 'system' from a`,
        [t.tenantId, t.planId, nas.id, PAID_CHECK_PER_ROUTER + extra],
      );
      const left = async () => (await rows(`select count(*)::int as n from access_commands where status = 'failed' and idempotency_key like 'busy-%'`))[0].n;
      await check();
      expect(await left()).toBe(extra);
      await check();
      expect(await left()).toBe(0);
    });

    it('21: the router says there is no such session: done, without further tries', async () => {
      const c = await customer();
      await expire(c);
      await work(c);
      disconnect.mockReset().mockResolvedValue({ acked: false });
      await paybill(c, BASIC);
      await expectOnline(c);
      expect(disconnect).toHaveBeenCalledTimes(1);
      await check();
      expect(await lastCommand(c)).toMatchObject({ action: 'restore', status: 'applied', attempts: 1 });
    });

    it('21: a session is still open and the router does not confirm: not shown as done, and tried again', async () => {
      const c = await customer();
      await expire(c);
      await work(c);
      await session(c, 'Start');
      disconnect.mockReset().mockResolvedValue({ acked: false });
      await paybill(c, BASIC);
      await work(c);
      const cmd = await lastCommand(c);
      expect(cmd.status).not.toBe('applied');
      expect(cmd).toMatchObject({ status: 'queued', last_error: expect.stringMatching(/did not confirm/i) });
      disconnect.mockReset().mockResolvedValue({ acked: true });
      await work(c);
      await session(c, 'Stop');
      await expectOnline(c);
    });
  });
});
