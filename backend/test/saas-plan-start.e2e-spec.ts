import { hashPassword } from '../src/auth/passwords';
import { MockPaystackClient, PaystackClient } from '../src/payments/paystack/paystack.client';
import { SaasInvoicingService } from '../src/platform/saas-invoicing.service';
import { auth, createCustomer, createTestContext, nextTotp, PASSWORD, setupTenant, totpSecrets, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const SECRET = `sk_test_${'f6e5d4c3b2'.repeat(4)}`;

/**
 * Paying NetPort from the Billing menu: start a plan by paying its first month (taken off later
 * bills), top up SMS by amount, and send a receipt code only for a payment that never showed.
 */
describe('Billing: plan start, SMS top-up, reconciliation (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let root: string;
  let paystack: MockPaystackClient;
  const platform = () => auth(root);
  const q = (text: string, v: unknown[] = []) => ctx.admin.query(text, v);

  /** Pays a Paystack checkout in full and comes back to the billing page. */
  async function payOnPaystack(t: TenantFixture, reference: string, amount: number) {
    paystack.results.set(reference, { status: 'success', amount, currency: 'KES', id: uniq('') });
    return (await ctx.http().post(`/saas-billing/checkout/${reference}/confirm`).set(auth(t.ownerToken)).send({}).expect(201)).body.status as string;
  }
  const summary = async (t: TenantFixture) => (await ctx.http().get('/saas-billing').set(auth(t.ownerToken)).expect(200)).body;

  beforeAll(async () => {
    ctx = await createTestContext();
    paystack = ctx.app.get(PaystackClient);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    const email = `root-${Date.now()}@netport.test`;
    await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const res = await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200);
    const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge: res.body.challenge }).expect(200);
    const done = await ctx
      .http()
      .post('/auth/login/enroll/totp/confirm')
      .send({ challenge: res.body.challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) })
      .expect(200);
    totpSecrets.set(email, start.body.secret);
    root = done.body.accessToken as string;
    await ctx.http().put('/platform/receiving').set(platform()).send({ paystackSecretKey: SECRET, paystackEnabled: true }).expect(200);
    for (const t of [a, b]) {
      await q(`update tenants set status = 'trial', plan_tier = 'scale', trial_ends_at = now() + interval '20 days', created_at = '2026-01-01' where id = $1`, [t.tenantId]);
    }
  });
  // NetPort's receiving settings are one row shared by every test file: put Paystack back as we found it.
  afterAll(async () => {
    await q(`update platform_receiving_settings set paystack_enabled = false, paystack_secret_enc = null, paystack_secret_last4 = null`);
    await ctx.close();
  });

  it('starts a plan from the trial by paying its first month, once', async () => {
    const before = await summary(a);
    expect(before.canStartPlan).toBe(true);
    const quote = await ctx.http().get('/saas-billing/plan/starter/quote').set(auth(a.ownerToken)).expect(200);
    expect(quote.body).toMatchObject({ amountKes: 1000, planName: 'Starter', minimumKes: 1000 });
    await ctx.http().get('/saas-billing/plan/nope/quote').set(auth(a.ownerToken)).expect(400);

    const start = await ctx.http().post('/saas-billing/plan/starter/checkout').set(auth(a.ownerToken)).send({}).expect(201);
    expect(start.body.reference).toMatch(/^np_pln_[0-9a-f]{18}$/);
    expect(paystack.checkouts.at(-1)).toMatchObject({ amount: 1000, reference: start.body.reference });
    expect(await payOnPaystack(a, start.body.reference, 1000)).toBe('paid');

    const after = await summary(a);
    expect(after.tenant).toMatchObject({ status: 'active', planTier: 'starter' });
    expect(after.canStartPlan).toBe(false);
    expect(after.creditKes).toBe(1000);
    // The receipt is a paid invoice of its own; it is never something to pay.
    expect(after.openInvoice).toBeNull();
    expect(after.invoices[0]).toMatchObject({ kind: 'advance', status: 'paid', amountKes: 1000 });
    // Billing starts after the trial, not today.
    expect(new Date(after.tenant.billingPeriodEnd).getTime()).toBeGreaterThan(Date.now() + 40 * 86_400_000);

    const again = await ctx.http().get('/saas-billing/plan/growth/quote').set(auth(a.ownerToken)).expect(409);
    expect(again.body.error).toBe('ALREADY_ON_PLAN');
  });

  it('prices the first month at today\'s home customers when that is more than the minimum', async () => {
    const t = await setupTenant(ctx);
    await q(`update tenants set status = 'trial', trial_ends_at = now() + interval '5 days' where id = $1`, [t.tenantId]);
    const plan = (await q(`insert into plans (tenant_id, name, kind, speed_mbps, price) values ($1, 'Home', 'pppoe', 5, 1500) returning id`, [t.tenantId])).rows[0].id;
    await q(
      `with c as (insert into customers (tenant_id, account_number, full_name, phone) select $1, 'P' || g, 'C ' || g, '25479' || lpad(g::text, 7, '0') from generate_series(1, 60) g returning id)
       insert into subscriptions (tenant_id, customer_id, plan_id, status, started_at, expires_at) select $1, id, $2, 'active', now() - interval '1 day', now() + interval '29 days' from c`,
      [t.tenantId, plan],
    );
    const quote = await ctx.http().get('/saas-billing/plan/starter/quote').set(auth(t.ownerToken)).expect(200);
    expect(quote.body).toMatchObject({ amountKes: 60 * 25, homeCustomers: 60 });
  });

  it('takes the advance off month-end bills, and gives it back if a bill is voided', async () => {
    const svc = ctx.app.get(SaasInvoicingService);
    const now = new Date('2026-12-05T06:00:00Z');
    await q(`update tenants set trial_ends_at = '2026-10-01', billing_model_override = 'flat_monthly', billing_rate_kes_override = 700 where id = $1`, [a.tenantId]);
    await svc.generateMonthly({ automatic: false, now });
    const [covered] = (await q(`select * from platform_invoices where tenant_id = $1 and billing_basis->>'periodLabel' = '2026-11'`, [a.tenantId])).rows;
    // 700 due, all of it from the 1,000 paid in advance: nothing to pay, nothing to review.
    expect(covered).toMatchObject({ status: 'paid', amount_kes: 0, reference: 'ADVANCE' });
    expect(covered.billing_basis).toMatchObject({ grossKes: 700, creditAppliedKes: 700 });
    expect((await summary(a)).creditKes).toBe(300);

    await q(`update platform_invoices set status = 'void' where id = $1`, [covered.id]);
    expect((await summary(a)).creditKes).toBe(1000);
    await q(`update tenants set billing_rate_kes_override = 2500 where id = $1`, [a.tenantId]);
    await svc.generateMonthly({ automatic: false, now });
    const rows = (await q(`select * from platform_invoices where tenant_id = $1 and billing_basis->>'periodLabel' = '2026-11' and status <> 'void'`, [a.tenantId])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount_kes: 1500, status: 'draft' });
    expect(rows[0].billing_basis).toMatchObject({ grossKes: 2500, creditAppliedKes: 1000 });
    expect((await summary(a)).creditKes).toBe(0);
  });

  it('tops up SMS by amount in shillings', async () => {
    const s = await summary(b);
    const price = s.sms.priceKesPerSegment as number;
    const start = await ctx.http().post('/saas-billing/sms-credits/checkout').set(auth(b.ownerToken)).send({ amountKes: 1000 }).expect(201);
    expect(start.body.amountKes).toBe(1000);
    expect(paystack.checkouts.at(-1)!.callbackUrl).toContain('/admin/billing/sms?checkout=');
    const before = s.sms.balanceSegments as number;
    expect(await payOnPaystack(b, start.body.reference, 1000)).toBe('paid');
    expect((await summary(b)).sms.balanceSegments).toBe(before + Math.floor(1000 / price));

    expect((await ctx.http().post('/saas-billing/sms-credits/checkout').set(auth(b.ownerToken)).send({ amountKes: 10 }).expect(400)).body).toBeTruthy();
    await ctx.http().post('/saas-billing/sms-credits/checkout').set(auth(b.ownerToken)).send({ amountKes: 500, segments: 5 }).expect(400);
    const est = await ctx.http().post('/saas-billing/sms-credits/estimate').set(auth(b.ownerToken)).send({ amountKes: 250 }).expect(201);
    expect(est.body).toMatchObject({ estimatedKes: 250, segments: Math.floor(250 / price) });
  });

  it('asks for a receipt code only for a payment that never showed, and checks it once', async () => {
    const inv = (
      await q(`insert into platform_invoices (tenant_id, number, amount_kes, status, due_at) values ($1, $2, 900, 'open', now() + interval '7 days') returning id`, [
        b.tenantId,
        uniq('INV-'),
      ])
    ).rows[0].id as string;
    const start = await ctx.http().post(`/saas-billing/invoices/${inv}/checkout`).set(auth(b.ownerToken)).send({}).expect(201);
    const id = start.body.paymentId as string;

    // Following the payment: still waiting on Paystack.
    expect((await ctx.http().get(`/saas-billing/payments/${id}`).set(auth(b.ownerToken)).expect(200)).body.status).toBe('processing');
    await ctx.http().get(`/saas-billing/payments/${id}`).set(auth(a.ownerToken)).expect(404);

    const claim = (t: TenantFixture, pid: string, reference: string) => ctx.http().post(`/saas-billing/payments/${pid}/claim`).set(auth(t.ownerToken)).send({ reference });
    await claim(a, id, 'QAZ1WSX2ED').expect(404);
    expect((await claim(b, id, 'qaz1wsx2ed').expect(201)).body).toMatchObject({ status: 'pending_approval', providerReceipt: 'QAZ1WSX2ED' });
    expect((await claim(b, id, 'QAZ1WSX2ED').expect(409)).body.error).toBe('ALREADY_CLAIMED');

    // The same code can't be used for another payment.
    const other = await ctx.http().post('/saas-billing/sms-credits/checkout').set(auth(b.ownerToken)).send({ amountKes: 100 }).expect(201);
    expect((await claim(b, other.body.paymentId, 'QAZ1WSX2ED').expect(409)).body.error).toBe('REFERENCE_ALREADY_USED');

    await ctx.http().post(`/platform/payments/${id}/approve`).set(platform()).send({}).expect(201);
    const [row] = (await q(`select status from platform_invoices where id = $1`, [inv])).rows;
    expect(row.status).toBe('paid');
  });

  it('confirms a Paystack payment while the page follows it', async () => {
    const start = await ctx.http().post('/saas-billing/sms-credits/checkout').set(auth(b.ownerToken)).send({ amountKes: 200 }).expect(201);
    paystack.results.set(start.body.reference, { status: 'success', amount: 200, currency: 'KES', id: uniq('') });
    expect((await ctx.http().get(`/saas-billing/payments/${start.body.paymentId}`).set(auth(b.ownerToken)).expect(200)).body.status).toBe('success');
  });

  describe('removing a router', () => {
    it('asks for the customers to be moved first, then moves them with it', async () => {
      const make = async (name: string) =>
        (await ctx.http().post('/network/routers').set(auth(b.ownerToken)).send({ name, role: 'pppoe', mode: 'radius' }).expect(201)).body.router.id as string;
      const [oldId, newId] = [await make(uniq('Old-')), await make(uniq('New-'))];
      const c = await createCustomer(ctx, b, b.planId);
      await ctx
        .http()
        .post('/network/service-accounts')
        .set(auth(b.ownerToken))
        .send({ customerId: c.id, nasId: oldId, type: 'pppoe', username: uniq('mv'), password: 'Initial-pw1' })
        .expect(201);

      expect((await ctx.http().get(`/network/nas/${oldId}/removal-check`).set(auth(b.ownerToken)).expect(200)).body).toMatchObject({ logins: 1, customers: 1 });
      await ctx.http().get(`/network/nas/${oldId}/removal-check`).set(auth(a.ownerToken)).expect(404);
      expect((await ctx.http().delete(`/network/nas/${oldId}`).set(auth(b.ownerToken)).expect(409)).body.error).toBe('NAS_IN_USE');
      expect((await ctx.http().delete(`/network/nas/${oldId}?moveTo=${oldId}`).set(auth(b.ownerToken)).expect(400)).body.error).toBe('MOVE_TO_SAME');

      await ctx.http().delete(`/network/nas/${oldId}?moveTo=${newId}`).set(auth(b.ownerToken)).expect(200);
      const moved = await q(`select nas_id from service_accounts where customer_id = $1`, [c.id]);
      expect(moved.rows.map((r) => r.nas_id)).toEqual([newId]);
      expect((await q(`select count(*)::int as n from nas_devices where id = $1`, [oldId])).rows[0].n).toBe(0);
    });
  });
});
