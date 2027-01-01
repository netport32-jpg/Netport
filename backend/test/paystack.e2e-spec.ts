import { createHmac } from 'node:crypto';
import { PaystackClient, MockPaystackClient } from '../src/payments/paystack/paystack.client';
import { PaymentsService } from '../src/payments/payments.service';
import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

const SK = 'sk_test_0123456789abcdefABCDEF';
const WHSEC = 'whsec_test_signing_secret_01';

/** Paystack rail (decision D2): M-Pesa prompts through the ISP's own Paystack account. */
describe('Paystack rail', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let paystack: MockPaystackClient;
  let accountId: string;
  let webhookPath: string;

  const signed = (body: object, secret = WHSEC, t = Math.floor(Date.now() / 1000)) => {
    const raw = JSON.stringify(body);
    const sig = createHmac('sha512', secret).update(`${t}.`).update(raw).digest('hex');
    return { raw, header: `t=${t},v1=whk_test:${sig}` };
  };
  const post = (path: string, raw: string, header?: string) => {
    const req = ctx.http().post(path).set('Content-Type', 'application/json');
    if (header) req.set('Paystack-Signature', header);
    return req.send(raw);
  };
  const charge = (reference: string, amountKes: number, status = 'success', event = 'charge.success') => ({
    event,
    data: { id: 4099260516, status, reference, amount: amountKes * 100, currency: 'KES', channel: 'mobile_money', gateway_response: 'Approved', paid_at: new Date().toISOString(), authorization: { mobile_money_number: '+254712000111' } },
  });
  const statusOf = async (paymentId: string) =>
    (await ctx.admin.query('select status, amount_received, provider, provider_receipt, credited_at from payments where id = $1', [paymentId])).rows[0];

  async function buyPlan(t: TenantFixture) {
    const c = await createCustomer(ctx, t, t.planId);
    const token = await subscriberLogin(ctx, t, c.phone);
    const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: `ps-${Date.now()}-${Math.random()}`, planId: t.planId }).expect(201);
    const ref = (await ctx.admin.query('select checkout_request_id from payments where id = $1', [res.body.id])).rows[0].checkout_request_id as string;
    return { customer: c, token, payment: res.body, ref };
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    paystack = ctx.app.get(PaystackClient);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(async () => ctx?.close());

  it('validates the account and never returns secrets', async () => {
    const base = { type: 'paystack', displayName: 'Paystack M-Pesa', collectionMode: 'stk_live', isDefault: true };
    const missing = await ctx.http().post('/tenant/collection-accounts').set(auth(a.ownerToken)).send(base).expect(400);
    expect(missing.body.error).toBe('PAYSTACK_SECRET_MISSING');
    await ctx.http().post('/tenant/collection-accounts').set(auth(a.ownerToken)).send({ ...base, paystackSecretKey: 'pk_live_wrongkind123456789' }).expect(400);
    const unsupported = await ctx.http().post('/tenant/collection-accounts').set(auth(a.ownerToken)).send({ ...base, collectionMode: 'c2b_confirmation', paystackSecretKey: SK }).expect(400);
    expect(unsupported.body.error).toBe('PAYSTACK_MODE_UNSUPPORTED');

    const res = await ctx.http().post('/tenant/collection-accounts').set(auth(a.ownerToken)).send({ ...base, paystackSecretKey: SK, paystackWebhookSecret: WHSEC }).expect(201);
    expect(res.body).toMatchObject({ type: 'paystack', shortcode: null, credentials: { paystackSecretKey: { configured: true, last4: 'CDEF' }, paystackWebhookSecret: { configured: true } } });
    expect(JSON.stringify(res.body)).not.toMatch(/sk_test_|whsec_/);
    accountId = res.body.id;
    webhookPath = new URL(res.body.paystackWebhookUrl).pathname;
    expect(webhookPath).toMatch(/^\/webhooks\/paystack\/[A-Za-z0-9_-]{16,64}$/);

    const test = await ctx.http().post(`/tenant/collection-accounts/${accountId}/test`).set(auth(a.ownerToken)).expect(201);
    expect(test.body).toEqual({ ok: true, message: 'Paystack secret key is valid' });
    // Daraja-only operations refuse a Paystack account.
    const c2b = await ctx.http().post(`/tenant/collection-accounts/${accountId}/register-c2b`).set(auth(a.ownerToken));
    expect(c2b.status).toBe(400);
    expect(c2b.body.error).toBe('NOT_A_DARAJA_ACCOUNT');
  });

  it('charges M-Pesa through Paystack, credits once on a signed webhook, and ignores replays and forgeries', async () => {
    const { customer, payment, ref } = await buyPlan(a);
    const sent = paystack.charges.at(-1)!;
    expect(sent).toMatchObject({ secretKey: SK, amount: a.planPrice, phone: customer.phone, reference: ref });
    expect(sent.email).toMatch(/^[a-z0-9]+\.[a-z0-9]+@pay\.netport\.co\.ke$/);
    expect(await statusOf(payment.id)).toMatchObject({ status: 'processing', provider: 'paystack' });

    const event = charge(ref, a.planPrice);
    // Unsigned, tampered, wrong secret, stale: all 401 and nothing changes.
    await post(webhookPath, JSON.stringify(event)).expect(401);
    const good = signed(event);
    await post(webhookPath, good.raw.replace(`${a.planPrice * 100}`, '100'), good.header).expect(401);
    await post(webhookPath, signed(event, 'whsec_wrong_secret_000').raw, signed(event, 'whsec_wrong_secret_000').header).expect(401);
    const stale = signed(event, WHSEC, Math.floor(Date.now() / 1000) - 600);
    await post(webhookPath, stale.raw, stale.header).expect(401);
    expect((await statusOf(payment.id)).status).toBe('processing');

    await post(webhookPath, good.raw, good.header).expect(200);
    const done = await statusOf(payment.id);
    expect(done).toMatchObject({ status: 'success', amount_received: a.planPrice, provider_receipt: 'PSK4099260516' });
    expect(done.credited_at).not.toBeNull();
    const sub = await ctx.http().get(`/customers/${customer.id}`).set(auth(a.ownerToken)).expect(200);
    expect(sub.body.subscription).toMatchObject({ status: 'active' });

    // Replay (Paystack retries): acknowledged, credited exactly once.
    await post(webhookPath, good.raw, good.header).expect(200);
    const credits = await ctx.admin.query(`select count(*)::int as n from customer_credits where payment_id = $1`, [payment.id]);
    expect(credits.rows[0].n).toBe(1);
  });

  it("another ISP's webhook URL cannot settle this ISP's payment", async () => {
    const bAccount = await ctx
      .http()
      .post('/tenant/collection-accounts')
      .set(auth(b.ownerToken))
      .send({ type: 'paystack', displayName: 'B Paystack', collectionMode: 'stk_live', paystackSecretKey: SK, paystackWebhookSecret: WHSEC, isDefault: true })
      .expect(201);
    const bPath = new URL(bAccount.body.paystackWebhookUrl).pathname;
    const { payment, ref } = await buyPlan(a);
    const s = signed(charge(ref, a.planPrice));
    await post(bPath, s.raw, s.header).expect(200); // authentic for B, but the reference isn't B's
    expect((await statusOf(payment.id)).status).toBe('processing');
  });

  it('settles from the verify fallback when the webhook never arrives', async () => {
    const { payment, ref } = await buyPlan(a);
    paystack.results.set(ref, { status: 'ongoing' });
    expect(await ctx.app.get(PaymentsService).queryStk(a.tenantId, payment.id)).toBe('pending');
    paystack.results.set(ref, { status: 'success', amount: a.planPrice, id: '555', currency: 'KES' });
    expect(await ctx.app.get(PaymentsService).queryStk(a.tenantId, payment.id)).toBe('final');
    expect(await statusOf(payment.id)).toMatchObject({ status: 'success', provider_receipt: 'PSK555' });
  });

  it('marks a declined prompt as failed', async () => {
    const { payment, ref } = await buyPlan(a);
    const s = signed(charge(ref, a.planPrice, 'failed', 'charge.failed'));
    await post(webhookPath, s.raw, s.header).expect(200);
    expect((await statusOf(payment.id)).status).toBe('failed');
  });

  it('a Paystack outage fails the payment cleanly with a 502', async () => {
    paystack.failNextCharge = 'Service unavailable';
    const c = await createCustomer(ctx, a, a.planId);
    const token = await subscriberLogin(ctx, a, c.phone);
    const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: `ps-fail-${Date.now()}`, planId: a.planId }).expect(502);
    expect(res.body.error).toBe('MPESA_REQUEST_FAILED');
  });
});
