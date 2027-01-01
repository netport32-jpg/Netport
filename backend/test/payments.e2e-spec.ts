import { PaymentsService } from '../src/payments/payments.service';
import {
  auth,
  createCustomer,
  createTestContext,
  enrollTotp,
  inviteStaff,
  receipt,
  setupTenant,
  stkCallback,
  subscriberLogin,
  uniq,
  type TenantFixture,
  type TestContext,
} from './helpers';

const DAY = 86_400_000;

describe('Payments (mocked Daraja, real Postgres + RLS)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx, { planPrice: 1500 });
    b = await setupTenant(ctx, { planPrice: 2000 });
  });
  afterAll(async () => ctx?.close());

  async function startStk(t: TenantFixture, opts: { planId?: string } = {}) {
    const customer = await createCustomer(ctx, t, t.planId);
    const token = await subscriberLogin(ctx, t, customer.phone);
    const res = await ctx
      .http()
      .post('/payments/initiate')
      .set(auth(token))
      .send({ idempotencyKey: uniq('idem-'), planId: opts.planId ?? t.planId })
      .expect(201);
    expect(res.body.status).toBe('processing');
    expect(res.body.amount).toBe(t.planPrice);
    const push = ctx.daraja.pushes.at(-1)!;
    expect(push.amount).toBe(t.planPrice);
    expect(push.accountReference.length).toBeLessThanOrEqual(12);
    return { customer, token, paymentId: res.body.id as string, checkoutRequestId: push.checkoutRequestId };
  }

  const sendStk = (t: TenantFixture, body: object) =>
    ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(body).expect(200, { ResultCode: 0, ResultDesc: 'Accepted' });

  async function creditRows(paymentId: string) {
    const { rows } = await ctx.admin.query('select amount from customer_credits where payment_id = $1', [paymentId]);
    return rows as { amount: number }[];
  }

  it('duplicate STK callbacks credit exactly once and extend service once', async () => {
    const s = await startStk(a);
    const cb = stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: receipt(), phone: s.customer.phone });

    await sendStk(a, cb);
    const first = await ctx.http().get('/me/subscription').set(auth(s.token)).expect(200);
    await sendStk(a, cb);
    await sendStk(a, cb);

    const payment = await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token)).expect(200);
    expect(payment.body.status).toBe('success');
    expect(payment.body.amountReceived).toBe(a.planPrice);
    expect(await creditRows(s.paymentId)).toHaveLength(1);

    const sub = await ctx.http().get('/me/subscription').set(auth(s.token)).expect(200);
    expect(sub.body.subscription.status).toBe('active');
    expect(sub.body.subscription.expiresAt).toBe(first.body.subscription.expiresAt);
    const days = (new Date(sub.body.subscription.expiresAt).getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect(sub.body.subscription.outstandingBalance).toBe(0);

    const { rows } = await ctx.admin.query(`select result from mpesa_callbacks where checkout_request_id = $1 order by created_at, processed_at`, [
      s.checkoutRequestId,
    ]);
    expect(rows.map((r: { result: string }) => r.result)).toEqual(['accepted', 'duplicate', 'duplicate']);
  });

  it('a short payment becomes credit and does not extend service', async () => {
    const s = await startStk(a);
    await sendStk(a, stkCallback(s.checkoutRequestId, { amount: 1000, receipt: receipt(), phone: s.customer.phone }));

    const payment = await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token)).expect(200);
    expect(payment.body.status).toBe('success');
    expect(payment.body.amountReceived).toBe(1000);

    const sub = await ctx.http().get('/me/subscription').set(auth(s.token)).expect(200);
    expect(sub.body.subscription.status).not.toBe('active');
    expect(sub.body.subscription.expiresAt).toBeNull();
    expect(sub.body.subscription.creditBalance).toBe(1000);
    expect(sub.body.subscription.outstandingBalance).toBe(500);

    const invoices = await ctx.http().get('/me/invoices').set(auth(s.token)).expect(200);
    expect(invoices.body.data.find((i: { status: string }) => i.status === 'open')).toBeDefined();
  });

  it('rejects a callback for another tenant’s payment (cross-tenant)', async () => {
    const s = await startStk(a);
    // Tenant B's webhook token carrying tenant A's CheckoutRequestID.
    await sendStk(b, stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: receipt(), phone: s.customer.phone }));

    const payment = await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token)).expect(200);
    expect(payment.body.status).toBe('processing');
    expect(await creditRows(s.paymentId)).toHaveLength(0);
    const { rows } = await ctx.admin.query(`select result, tenant_id from mpesa_callbacks where checkout_request_id = $1`, [s.checkoutRequestId]);
    expect(rows).toEqual([{ result: 'rejected', tenant_id: b.tenantId }]);

    // An unknown token is rejected outright.
    await ctx
      .http()
      .post(`/webhooks/lnm/stk/${'x'.repeat(32)}`)
      .send(stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: receipt(), phone: s.customer.phone }))
      .expect(200);
    expect((await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token))).body.status).toBe('processing');
  });

  it('a late success callback after expiry still credits exactly once', async () => {
    const s = await startStk(a);
    await ctx.app.get(PaymentsService).expireStk(a.tenantId, s.paymentId);
    expect((await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token))).body.status).toBe('expired');

    const cb = stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: receipt(), phone: s.customer.phone });
    await sendStk(a, cb);
    await sendStk(a, cb);

    const payment = await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token)).expect(200);
    expect(payment.body.status).toBe('success');
    expect(await creditRows(s.paymentId)).toHaveLength(1);
    const sub = await ctx.http().get('/me/subscription').set(auth(s.token)).expect(200);
    expect(sub.body.subscription.status).toBe('active');
  });

  it('expiring after success never downgrades the payment', async () => {
    const s = await startStk(a);
    await sendStk(a, stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: receipt(), phone: s.customer.phone }));
    await ctx.app.get(PaymentsService).expireStk(a.tenantId, s.paymentId);
    expect((await ctx.http().get(`/payments/${s.paymentId}`).set(auth(s.token))).body.status).toBe('success');
  });

  const c2b = (t: TenantFixture, body: object) =>
    ctx.http().post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`).send(body).expect(200, { ResultCode: 0, ResultDesc: 'Accepted' });
  const c2bBody = (t: TenantFixture, o: { transId: string; amount: number; ref: string; phone: string; shortcode?: string }) => ({
    TransactionType: 'Pay Bill',
    TransID: o.transId,
    TransTime: '20261123101500',
    TransAmount: String(o.amount),
    BusinessShortCode: o.shortcode ?? t.shortcode,
    BillRefNumber: o.ref,
    MSISDN: o.phone,
    FirstName: 'JANE',
  });

  it.each(['stk-first', 'c2b-first'] as const)('an STK payment echoed as a C2B confirmation credits once (%s)', async (order) => {
    const s = await startStk(a);
    const push = ctx.daraja.pushes.at(-1)!;
    const transId = receipt();
    const stk = () => sendStk(a, stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: transId, phone: s.customer.phone }));
    const conf = () => c2b(a, c2bBody(a, { transId, amount: a.planPrice, ref: push.accountReference, phone: s.customer.phone }));
    if (order === 'stk-first') {
      await stk();
      await conf();
    } else {
      await conf();
      await stk();
    }
    expect(await creditRows(s.paymentId)).toHaveLength(1);
    const { rows } = await ctx.admin.query(`select count(*)::int as n from payments where provider_receipt = $1`, [transId]);
    expect(rows[0].n).toBe(1);
    expect((await ctx.http().get('/me/subscription').set(auth(s.token))).body.subscription.status).toBe('active');
  });

  it('C2B paybill payment matched by account number auto-credits; unmatched waits for staff', async () => {
    const customer = await createCustomer(ctx, a, a.planId);
    const matched = receipt();
    await c2b(a, c2bBody(a, { transId: matched, amount: a.planPrice, ref: customer.accountNumber.toLowerCase(), phone: customer.phone }));
    await c2b(a, c2bBody(a, { transId: matched, amount: a.planPrice, ref: customer.accountNumber, phone: customer.phone }));
    const { rows } = await ctx.admin.query(`select status, customer_id from payments where provider_receipt = $1`, [matched]);
    expect(rows).toEqual([{ status: 'success', customer_id: customer.id }]);

    const unmatched = receipt();
    await c2b(a, c2bBody(a, { transId: unmatched, amount: 700, ref: 'WRONGREF', phone: customer.phone }));
    const u = await ctx.admin.query(`select status, customer_id from payments where provider_receipt = $1`, [unmatched]);
    expect(u.rows).toEqual([{ status: 'pending_approval', customer_id: null }]);

    // A confirmation for a shortcode that is not this account's is rejected.
    const foreign = receipt();
    await c2b(a, c2bBody(a, { transId: foreign, amount: 700, ref: customer.accountNumber, phone: customer.phone, shortcode: '999999' }));
    expect((await ctx.admin.query(`select 1 from payments where provider_receipt = $1`, [foreign])).rowCount).toBe(0);
  });

  it('initiation is idempotent per caller + key', async () => {
    const customer = await createCustomer(ctx, a, a.planId);
    const token = await subscriberLogin(ctx, a, customer.phone);
    const key = uniq('idem-');
    const pushesBefore = ctx.daraja.pushes.length;
    const one = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: key, planId: a.planId }).expect(201);
    const two = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: key, planId: a.planId }).expect(201);
    expect(two.body.id).toBe(one.body.id);
    expect(ctx.daraja.pushes.length).toBe(pushesBefore + 1);
  });

  it('maker-checker: the requester cannot approve their own reversal; a second staff member can', async () => {
    const s = await startStk(a);
    await sendStk(a, stkCallback(s.checkoutRequestId, { amount: a.planPrice, receipt: receipt(), phone: s.customer.phone }));

    const maker = await inviteStaff(ctx, a, 'accounting');
    const checker = await inviteStaff(ctx, a, 'accounting');
    // Approving money asks who is there.
    for (const p of [maker, checker]) await enrollTotp(ctx, p.token, p.email);

    const req = await ctx
      .http()
      .post(`/payments/${s.paymentId}/reversals`)
      .set(auth(maker.token))
      .send({ reason: 'Customer paid twice by mistake' })
      .expect(201);
    expect(req.body.status).toBe('requested');

    const self = await ctx.http().post(`/payments/reversals/${req.body.id}/approve`).set(auth(maker.token)).send({}).expect(403);
    expect(self.body.error).toBe('MAKER_CHECKER');

    const ok = await ctx.http().post(`/payments/reversals/${req.body.id}/approve`).set(auth(checker.token)).send({}).expect(201);
    expect(ok.body.status).toBe('approved');
    const payment = await ctx.http().get(`/payments/${s.paymentId}`).set(auth(checker.token)).expect(200);
    expect(payment.body.status).toBe('reversed');
  });

  it('maker-checker: a manual payment needs a different staff member to approve', async () => {
    const customer = await createCustomer(ctx, a, a.planId);
    const maker = await inviteStaff(ctx, a, 'accounting');
    const checker = await inviteStaff(ctx, a, 'accounting');
    // Approving money asks who is there.
    for (const p of [maker, checker]) await enrollTotp(ctx, p.token, p.email);
    const manual = await ctx
      .http()
      .post('/payments/manual')
      .set(auth(maker.token))
      .send({ customerId: customer.id, amount: a.planPrice, provider: 'bank', reference: 'BANKREF001' })
      .expect(201);
    expect(manual.body.status).toBe('pending_approval');

    const self = await ctx.http().post(`/payments/${manual.body.id}/approve`).set(auth(maker.token)).send({}).expect(403);
    expect(self.body.error).toBe('MAKER_CHECKER');
    const ok = await ctx.http().post(`/payments/${manual.body.id}/approve`).set(auth(checker.token)).send({}).expect(201);
    expect(ok.body.status).toBe('success');
  });

  it('a suspended tenant cannot initiate payments', async () => {
    const t = await setupTenant(ctx);
    const customer = await createCustomer(ctx, t, t.planId);
    const token = await subscriberLogin(ctx, t, customer.phone);
    await ctx.admin.query(`update tenants set status = 'suspended' where id = $1`, [t.tenantId]);

    const pushesBefore = ctx.daraja.pushes.length;
    const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('idem-'), planId: t.planId }).expect(403);
    expect(res.body.error).toBe('TENANT_SUSPENDED');
    expect(ctx.daraja.pushes.length).toBe(pushesBefore);
  });
});
