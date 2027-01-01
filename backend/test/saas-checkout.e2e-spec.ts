import { createHmac } from 'node:crypto';
import { hashPassword } from '../src/auth/passwords';
import { MockPaystackClient, PaystackClient } from '../src/payments/paystack/paystack.client';
import { auth, createTestContext, nextTotp, PASSWORD, setupTenant, totpSecrets, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const SECRET = `sk_test_${'a1b2c3d4e5'.repeat(4)}`;

/** ISPs pay NetPort on Paystack's page; nothing is marked paid until Paystack's verify call says so. */
describe('Paying NetPort online (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let rootToken: string;
  let paystack: MockPaystackClient;

  async function invoice(t: TenantFixture, amount: number) {
    const { rows } = await ctx.admin.query<{ id: string }>(
      `insert into platform_invoices (tenant_id, number, amount_kes, status, due_at) values ($1, $2, $3, 'open', now() + interval '7 days') returning id`,
      [t.tenantId, uniq('INV-'), amount],
    );
    return rows[0].id;
  }
  const status = async (id: string) => (await ctx.admin.query<{ status: string }>(`select status from platform_invoices where id = $1`, [id])).rows[0].status;
  const signed = (body: object, key = SECRET) => {
    const raw = JSON.stringify(body);
    return { raw, sig: createHmac('sha512', key).update(raw).digest('hex') };
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    paystack = ctx.app.get(PaystackClient);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    const email = `root-${Date.now()}@netport.test`;
    await ctx.admin.query(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const res = await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200);
    const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge: res.body.challenge }).expect(200);
    const done = await ctx
      .http()
      .post('/auth/login/enroll/totp/confirm')
      .send({ challenge: res.body.challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) })
      .expect(200);
    totpSecrets.set(email, start.body.secret);
    rootToken = done.body.accessToken as string;
  });
  afterAll(() => ctx.close());

  it('is unavailable until NetPort saves a Paystack key, and refuses a key that is not one', async () => {
    const inv = await invoice(a, 1000);
    expect((await ctx.http().post(`/saas-billing/invoices/${inv}/checkout`).set(auth(a.ownerToken)).send({}).expect(409)).body.error).toBe('CHECKOUT_UNAVAILABLE');
    await ctx.http().put('/platform/receiving').set(auth(rootToken)).send({ paystackSecretKey: 'pk_live_nope', paystackEnabled: true }).expect(400);
    await ctx.http().put('/platform/receiving').set(auth(rootToken)).send({ paystackEnabled: true }).expect(400);
    const saved = await ctx.http().put('/platform/receiving').set(auth(rootToken)).send({ paystackSecretKey: SECRET, paystackEnabled: true }).expect(200);
    expect(saved.body.paystack).toMatchObject({ enabled: true, configured: true });
    expect(JSON.stringify(saved.body)).not.toContain(SECRET);
    const billing = await ctx.http().get('/saas-billing').set(auth(a.ownerToken)).expect(200);
    expect(billing.body.receiving.checkoutAvailable).toBe(true);
  });

  it('opens Paystack, waits, then marks the invoice paid only when Paystack confirms the full amount', async () => {
    const inv = await invoice(a, 2500);
    const start = await ctx.http().post(`/saas-billing/invoices/${inv}/checkout`).set(auth(a.ownerToken)).send({}).expect(201);
    expect(start.body.url).toMatch(/^https:\/\/checkout\.paystack\.com\//);
    const sent = paystack.checkouts.at(-1)!;
    expect(sent).toMatchObject({ amount: 2500, secretKey: SECRET, reference: start.body.reference });
    expect(sent.callbackUrl).toContain(`/admin/billing?checkout=${start.body.reference}`);

    const ref = start.body.reference as string;
    expect((await ctx.http().post(`/saas-billing/checkout/${ref}/confirm`).set(auth(a.ownerToken)).send({}).expect(201)).body.status).toBe('pending');
    expect(await status(inv)).toBe('open');

    // Another ISP can't see or confirm it.
    await ctx.http().post(`/saas-billing/checkout/${ref}/confirm`).set(auth(b.ownerToken)).send({}).expect(404);

    paystack.results.set(ref, { status: 'success', amount: 2500, currency: 'KES', id: '991' });
    expect((await ctx.http().post(`/saas-billing/checkout/${ref}/confirm`).set(auth(a.ownerToken)).send({}).expect(201)).body.status).toBe('paid');
    expect(await status(inv)).toBe('paid');
    // Confirming twice changes nothing.
    expect((await ctx.http().post(`/saas-billing/checkout/${ref}/confirm`).set(auth(a.ownerToken)).send({}).expect(201)).body.status).toBe('paid');
    const pays = await ctx.admin.query(`select count(*)::int as n from platform_payments where invoice_id = $1 and status = 'success'`, [inv]);
    expect(pays.rows[0].n).toBe(1);
  });

  it('holds an underpaid checkout for a person instead of marking it paid', async () => {
    const inv = await invoice(a, 3000);
    const start = await ctx.http().post(`/saas-billing/invoices/${inv}/checkout`).set(auth(a.ownerToken)).send({}).expect(201);
    paystack.results.set(start.body.reference, { status: 'success', amount: 30, currency: 'KES', id: '992' });
    expect((await ctx.http().post(`/saas-billing/checkout/${start.body.reference}/confirm`).set(auth(a.ownerToken)).send({}).expect(201)).body.status).toBe('pending');
    expect(await status(inv)).toBe('open');
    const p = await ctx.admin.query(`select status from platform_payments where checkout_request_id = $1`, [start.body.reference]);
    expect(p.rows[0].status).toBe('pending_approval');
  });

  it('settles from a signed webhook even if the ISP closed the tab, and rejects unsigned ones', async () => {
    const inv = await invoice(b, 1800);
    const start = await ctx.http().post(`/saas-billing/invoices/${inv}/checkout`).set(auth(b.ownerToken)).send({}).expect(201);
    const event = { event: 'charge.success', data: { reference: start.body.reference, amount: 180000, status: 'success' } };

    const forged = signed(event, `sk_test_${'x'.repeat(40)}`);
    await ctx.http().post('/webhooks/paystack-platform').set('content-type', 'application/json').set('x-paystack-signature', forged.sig).send(forged.raw).expect(401);
    await ctx.http().post('/webhooks/paystack-platform').set('content-type', 'application/json').send(JSON.stringify(event)).expect(401);

    // The event alone doesn't count: Paystack's verify call still says "ongoing".
    const ok = signed(event);
    await ctx.http().post('/webhooks/paystack-platform').set('content-type', 'application/json').set('x-paystack-signature', ok.sig).send(ok.raw).expect(200);
    expect(await status(inv)).toBe('open');

    paystack.results.set(start.body.reference, { status: 'success', amount: 1800, currency: 'KES', id: '993' });
    await ctx.http().post('/webhooks/paystack-platform').set('content-type', 'application/json').set('x-paystack-signature', ok.sig).send(ok.raw).expect(200);
    expect(await status(inv)).toBe('paid');
  });

  it('sells SMS credits the same way', async () => {
    const before = (await ctx.http().get('/saas-billing').set(auth(a.ownerToken)).expect(200)).body.sms.balanceKes as number;
    const start = await ctx.http().post('/saas-billing/sms-credits/checkout').set(auth(a.ownerToken)).send({ segments: 200 }).expect(201);
    paystack.results.set(start.body.reference, { status: 'success', amount: start.body.amountKes, currency: 'KES', id: '994' });
    await ctx.http().post(`/saas-billing/checkout/${start.body.reference}/confirm`).set(auth(a.ownerToken)).send({}).expect(201);
    const after = (await ctx.http().get('/saas-billing').set(auth(a.ownerToken)).expect(200)).body.sms.balanceKes as number;
    expect(after - before).toBeCloseTo(200 * 0.6, 2);
  });
});
