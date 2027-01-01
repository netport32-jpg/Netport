import { createHmac } from 'node:crypto';
import { runWithStore } from '../src/common/context';
import { encryptSecret } from '../src/common/crypto';
import { ADAPTERS, GATEWAY_IDS, GatewayError, type StartInput } from '../src/payments/gateways/gateway-providers';
import { PaymentsService } from '../src/payments/payments.service';
import { MockPaystackClient, PaystackClient } from '../src/payments/paystack/paystack.client';
import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

const KEY = 'sk_test_0123456789abcdefABCDEF';
const NEW_KEY = 'sk_test_ZZZZ456789abcdefABWXYZ';
const SECRETS: Record<string, object> = { paystack: { secretKey: KEY } };

/** Every way the ISP switched on is offered, works without an email, and says why when it is not. */
describe('Ways to pay', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let paystack: MockPaystackClient;
  let token: string;
  let customer: { id: string; accountNumber: string; phone: string };

  const get = (path: string, as = t.ownerToken) => ctx.http().get(path).set(auth(as)).expect(200);
  const shown = async () => (await get('/tenant/pay-methods/shown')).body.methods as { name: string; detail: string | null; state: string; reason: string | null }[];
  const offered = async () => (await get('/me/payment-instructions', token)).body;
  const view = async () => ((await get('/tenant/payment-gateways')).body.gateways as { provider: string; prompt?: object; webhookUrl: string; configured: boolean }[]).find((g) => g.provider === 'paystack')!;
  const prompts = (enabled: boolean) => ctx.http().patch('/tenant/payment-gateways/paystack/prompt').set(auth(t.ownerToken)).send({ enabled }).expect(200);
  const checkout = (provider: string) =>
    ctx.http().post('/payments/checkout').set(auth(token)).send({ provider, idempotencyKey: uniq('gw-key-'), planId: t.planId, returnOrigin: 'http://localhost:8080' });
  const addGateway = (provider: string, config: object = {}) =>
    ctx.admin.query(`insert into payment_gateways (tenant_id, provider, secrets_enc, config, webhook_token) values ($1, $2, $3, $4, $5)`, [
      t.tenantId,
      provider,
      encryptSecret(JSON.stringify(SECRETS[provider] ?? { k: 'v' }), t.tenantId),
      config,
      uniq('gw').replace(/[^A-Za-z0-9]/g, '').padEnd(24, '0'),
    ]);

  beforeAll(async () => {
    ctx = await createTestContext();
    paystack = ctx.app.get(PaystackClient);
    t = await setupTenant(ctx);
    customer = await createCustomer(ctx, t, t.planId);
    expect((await ctx.admin.query('select email from customers where id = $1', [customer.id])).rows[0].email).toBeNull();
    token = await subscriberLogin(ctx, t, customer.phone);
  });
  beforeEach(async () => {
    // The app allows a few payment starts a minute; each test is its own minute.
    await ctx.admin.query(`update payments set status = 'cancelled' where tenant_id = $1 and status in ('pending', 'processing')`, [t.tenantId]);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => ctx?.close());

  it.each(GATEWAY_IDS)('%s opens for a customer without an email, who is never asked for one', async (provider) => {
    await addGateway(provider, { kesPerUsd: 130 });
    const sent: StartInput[] = [];
    jest.spyOn(ADAPTERS[provider], 'start').mockImplementation((_s: unknown, _c: unknown, i: StartInput) => {
      sent.push(i);
      return Promise.resolve({ providerRef: i.reference, url: 'https://pay.example.test/x' });
    });
    const principal = { type: 'subscriber' as const, id: customer.id, sessionId: 's', tenantId: t.tenantId, name: 'Jane', accountNumber: customer.accountNumber, mustChangePassword: false, tenantStatus: 'active' as const };
    // Called directly: the app allows five payment starts a minute, and there are six providers.
    const p = await runWithStore({ tenantId: t.tenantId }, () =>
      ctx.app.get(PaymentsService).initiate(principal, { idempotencyKey: uniq('every-'), planId: t.planId }, { gateway: { provider, returnOrigin: 'http://localhost:8080' } }),
    );
    expect(p).toMatchObject({ status: 'processing', checkoutUrl: 'https://pay.example.test/x' });
    const standIn = `${customer.accountNumber.toLowerCase().replace(/[^a-z0-9]/g, '')}.${t.slug.replace(/[^a-z0-9]/g, '')}@pay.netport.co.ke`;
    expect(sent.map((i) => i.email)).toEqual([provider === 'paystack' || provider === 'flutterwave' ? standIn : null]);
    expect(sent[0].phone).toBe(customer.phone);
  });

  it('an email the provider refuses is replaced once, and the payment opens', async () => {
    await ctx.admin.query(`update customers set email = 'jane@wrong' where id = $1`, [customer.id]);
    const emails: (string | null)[] = [];
    jest.spyOn(ADAPTERS.paystack, 'start').mockImplementation((_s: unknown, _c: unknown, i: StartInput) => {
      emails.push(i.email);
      return i.email === 'jane@wrong' ? Promise.reject(new GatewayError('Paystack: Invalid Email Address Passed')) : Promise.resolve({ providerRef: i.reference, url: 'https://pay.example.test/x' });
    });
    await checkout('paystack').expect(201);
    expect(emails).toEqual(['jane@wrong', expect.stringMatching(/@pay\.netport\.co\.ke$/)]);
    await ctx.admin.query('update customers set email = null where id = $1', [customer.id]);
  });

  it('a provider that fails takes nothing, leaves the bill and the other ways, and tells the ISP once', async () => {
    jest.spyOn(ADAPTERS.stripe, 'start').mockRejectedValue(new GatewayError('Stripe: Invalid API Key provided'));
    const invoices = async () => (await ctx.admin.query(`select id, amount, status from invoices where customer_id = $1 order by id`, [customer.id])).rows;
    const before = await invoices();
    const res = await checkout('stripe').expect(502);
    expect(res.body.message).toBe('Stripe is not working right now. Nothing was taken and your bill is the same. Please pay another way.');
    expect(JSON.stringify(res.body)).not.toMatch(/API Key/);
    await checkout('stripe').expect(502);
    expect(await invoices()).toEqual(before);
    expect((await offered()).gateways).toHaveLength(GATEWAY_IDS.length);
    const keys = ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === t.ownerEmail && String(j.data.subject).includes('could not pay with Stripe')).map((j) => j.data.key);
    expect(new Set(keys).size).toBe(1);
  });

  it('a rejected key or a switched-off method disappears, is refused at payment time, and the reason is shown', async () => {
    const set = (sql: string) => ctx.admin.query(`update payment_gateways set ${sql} where tenant_id = $1 and provider = 'dpo'`, [t.tenantId]);
    const dpo = async () => (await shown()).find((m) => m.name.includes('DPO'));
    expect(await dpo()).toMatchObject({ state: 'shown', reason: null });
    await set(`last_error = 'DPO could not be reached (ETIMEDOUT)'`);
    expect(await dpo()).toMatchObject({ state: 'shown' });
    await set(`last_error = 'DPO: Company token does not exist'`);
    expect(await dpo()).toMatchObject({ state: 'hidden', reason: 'The last check failed. DPO: Company token does not exist' });
    expect((await offered()).gateways.map((g: { provider: string }) => g.provider)).not.toContain('dpo');
    await set(`last_error = null, enabled = false`);
    expect(await dpo()).toMatchObject({ state: 'hidden', reason: 'Switched off' });
    const res = await checkout('dpo').expect(400);
    expect(res.body.message).toBe('This payment method is not available');
  });

  it('one Paystack key: prompts switch on beside the Paybill, and a new key reaches both', async () => {
    await ctx.admin.query(`update tenant_collection_accounts set collection_mode = 'instructions_only' where tenant_id = $1`, [t.tenantId]);
    expect((await offered()).mpesa).toMatchObject({ type: 'paybill', paybill: t.shortcode, stkEnabled: false });
    expect((await view()).prompt).toEqual({ configured: false, enabled: false });
    expect((await prompts(true)).body.prompt).toEqual({ configured: true, enabled: true });

    const both = (await offered()).mpesa;
    expect(both).toMatchObject({ type: 'paybill', paybill: t.shortcode, accountReference: customer.accountNumber, stkEnabled: true, collectionMode: 'stk_live', autoConfirm: false });
    const list = await shown();
    expect(list.find((m) => m.detail === 'Through Paystack')).toMatchObject({ state: 'shown' });
    expect(list.find((m) => m.name === `M-Pesa Paybill ${t.shortcode}`)).toMatchObject({ state: 'shown' });

    await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('pr-key-'), planId: t.planId }).expect(201);
    expect(paystack.charges.at(-1)).toMatchObject({ secretKey: KEY, phone: customer.phone, email: expect.stringMatching(/@pay\.netport\.co\.ke$/) });

    jest.spyOn(ADAPTERS.paystack, 'test').mockResolvedValue(undefined);
    await ctx.http().put('/tenant/payment-gateways/paystack').set(auth(t.ownerToken)).send({ secrets: { secretKey: NEW_KEY } }).expect(200);
    await ctx.admin.query(`update payments set status = 'cancelled' where tenant_id = $1 and status in ('pending', 'processing')`, [t.tenantId]);
    await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('pr-key-'), planId: t.planId }).expect(201);
    expect(paystack.charges.at(-1)).toMatchObject({ secretKey: NEW_KEY });
  });

  it("either Paystack address settles both: the page on the prompts' one, the prompt on the page's one", async () => {
    jest.spyOn(ADAPTERS.paystack, 'start').mockImplementation((_s: unknown, _c: unknown, i: StartInput) => Promise.resolve({ providerRef: i.reference, url: 'https://pay.example.test/x' }));
    const page = (await checkout('paystack').expect(201)).body.id as string;
    const ref = `np_${page.replace(/-/g, '')}`;
    jest.spyOn(ADAPTERS.paystack, 'verify').mockResolvedValue({ state: 'paid', currency: 'KES', amount: t.planPrice, receipt: 'PSKPAGE1', paidAt: new Date() });
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: ref, status: 'success', amount: t.planPrice * 100, currency: 'KES', id: 1 } });
    const path = new URL((await view()).webhookUrl).pathname;
    expect(path).toMatch(/^\/webhooks\/paystack\//);
    const send = (key: string) => ctx.http().post(path).set('Content-Type', 'application/json').set('x-paystack-signature', createHmac('sha512', key).update(raw).digest('hex')).send(raw);
    await send('sk_test_someone_elses_key_0000').expect(401);
    const status = async (id: string) => (await ctx.admin.query('select status from payments where id = $1', [id])).rows[0].status;
    expect(await status(page)).toBe('processing');
    await send(NEW_KEY).expect(200);
    expect(await status(page)).toBe('success');

    const prompt = (await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('pr-key-'), planId: t.planId }).expect(201)).body.id as string;
    const promptRef = `np_${prompt.replace(/-/g, '')}`;
    paystack.results.set(promptRef, { status: 'success', amount: t.planPrice, id: '777', currency: 'KES' });
    const hook = (await ctx.admin.query(`select webhook_token w from payment_gateways where tenant_id = $1 and provider = 'paystack'`, [t.tenantId])).rows[0].w as string;
    await ctx.http().post(`/webhooks/gateways/${hook}`).send({ data: { reference: promptRef } }).expect(200);
    expect(await status(prompt)).toBe('success');
  });

  it('prompts off again: the Paybill stays; a key saved only for prompts opens the page without typing it again', async () => {
    expect((await prompts(false)).body.prompt).toEqual({ configured: true, enabled: false });
    expect((await offered()).mpesa).toMatchObject({ type: 'paybill', stkEnabled: false });
    await ctx.admin.query(`delete from payment_gateways where tenant_id = $1 and provider = 'paystack'`, [t.tenantId]);
    const test = jest.spyOn(ADAPTERS.paystack, 'test').mockResolvedValue(undefined);
    await ctx.http().put('/tenant/payment-gateways/paystack').set(auth(t.ownerToken)).send({ config: {} }).expect(200);
    expect(test.mock.calls[0][0]).toEqual({ secretKey: NEW_KEY });
  });

  it("an account kept for a router is not offered to everyone", async () => {
    await prompts(true);
    const id = (await ctx.admin.query(`select id from tenant_collection_accounts where tenant_id = $1 and type = 'paystack'`, [t.tenantId])).rows[0].id as string;
    await ctx.admin.query(`insert into sites (tenant_id, name, collection_account_id) values ($1, 'Far site', $2)`, [t.tenantId, id]);
    expect((await offered()).mpesa.stkEnabled).toBe(false);
    expect((await shown()).find((m) => m.detail === 'Through Paystack')).toMatchObject({ state: 'some' });
  });

  it('nothing switched on: every line says why, and the ISP is told', async () => {
    await ctx.admin.query('update payment_gateways set enabled = false where tenant_id = $1', [t.tenantId]);
    await ctx.admin.query('update tenant_collection_accounts set is_active = false where tenant_id = $1', [t.tenantId]);
    expect(await offered()).toMatchObject({ mpesa: null, banks: [], gateways: [], otherMethods: [] });
    const list = await shown();
    expect(list.every((m) => m.state === 'hidden' && !!m.reason)).toBe(true);
    expect(ctx.queue.jobs.some((j) => j.name === 'email' && j.data.to === t.ownerEmail && j.data.subject === 'Your customers have no way to pay you')).toBe(true);
  });
});
