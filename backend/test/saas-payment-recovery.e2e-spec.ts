import { createHmac } from 'node:crypto';
import { MessagingCreditsService } from '../src/messaging/messaging-credits.service';
import { MockPaystackClient, PaystackClient } from '../src/payments/paystack/paystack.client';
import { PlatformLifecycleService } from '../src/platform/platform-lifecycle.service';
import { PlatformPaymentsService } from '../src/platform/platform-payments.service';
import { PlatformReceivingService } from '../src/platform/platform-receiving.service';
import { auth, createTestContext, nextPhone, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const SECRET = `sk_test_${'0f1e2d3c4b'.repeat(4)}`;

/**
 * An ISP that paid NetPort always gets what it paid for, exactly once: after a crash half-way, a
 * lost callback, a wrong "failed" answer, or the same confirmation arriving several times.
 */
describe('Paying NetPort: crashes and lost confirmations (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let service: PlatformPaymentsService;
  let paystack: MockPaystackClient;
  let hook: string;
  const q = (text: string, v: unknown[] = []) => ctx.admin.query(text, v);
  const payment = async (id: string) => (await q(`select * from platform_payments where id = $1`, [id])).rows[0];
  const balance = async () => Number((await q(`select balance_cents from tenant_message_balances where tenant_id = $1`, [a.tenantId])).rows[0].balance_cents);
  /** As if the prompt was sent this long ago and nobody has asked about it since. */
  const age = (id: string, minutes: number) =>
    q(`update platform_payments set created_at = now() - make_interval(mins => $2), updated_at = now() - make_interval(mins => $2) where id = $1`, [id, minutes]);

  async function buySms() {
    const res = await ctx.http().post('/saas-billing/sms-credits/stk').set(auth(a.ownerToken)).send({ amountKes: 100, phone: nextPhone() }).expect(201);
    return { id: res.body.id as string, checkout: res.body.checkoutRequestId as string, cents: Math.round(res.body.creditKes * 100) };
  }
  async function payInvoice(amount = 1500) {
    const inv = (await q(`insert into platform_invoices (tenant_id, number, amount_kes, status, due_at) values ($1, $2, $3, 'open', now() + interval '7 days') returning id`, [a.tenantId, uniq('INV-'), amount])).rows[0].id as string;
    const res = await ctx.http().post(`/saas-billing/invoices/${inv}/stk`).set(auth(a.ownerToken)).send({ phone: nextPhone() }).expect(201);
    return { inv, id: res.body.id as string, checkout: res.body.checkoutRequestId as string };
  }
  const invoiceStatus = async (id: string) => (await q(`select status from platform_invoices where id = $1`, [id])).rows[0].status as string;
  const callback = (checkout: string, code: number, receipt?: string, amount = 100) =>
    ctx
      .http()
      .post(`/webhooks/lnm/platform/stk/${hook}`)
      .send({
        Body: {
          stkCallback: {
            CheckoutRequestID: checkout,
            ResultCode: code,
            ResultDesc: code ? 'Failed' : 'Processed',
            ...(code ? {} : { CallbackMetadata: { Item: [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }] } }),
          },
        },
      })
      .expect(200);

  beforeAll(async () => {
    ctx = await createTestContext();
    service = ctx.app.get(PlatformPaymentsService);
    paystack = ctx.app.get(PaystackClient);
    a = await setupTenant(ctx);
    const receiving = ctx.app.get(PlatformReceivingService);
    const row = await receiving.ensureRow();
    hook = row.webhookToken;
    jest.spyOn(receiving, 'resolveCredentials').mockResolvedValue({
      creds: { consumerKey: 'k', consumerSecret: 's', passkey: 'p', environment: 'sandbox' },
      row,
      businessShortCode: '600000',
      partyB: '600000',
      transactionType: 'CustomerPayBillOnline',
      callbackUrl: 'https://example.test/callback',
    });
    jest.spyOn(receiving, 'paystackSecret').mockResolvedValue(SECRET);
    jest.spyOn(receiving, 'paystackSecretForWebhook').mockResolvedValue(SECRET);
  });
  afterAll(() => ctx.close());

  it('undoes the payment when adding the credits fails, then credits once on the next check', async () => {
    const before = await balance();
    const p = await buySms();
    const credits = ctx.app.get(MessagingCreditsService);
    const real = credits.credit.bind(credits);
    const crash = jest.spyOn(credits, 'credit').mockImplementationOnce(async (...args) => {
      await real(...args);
      throw new Error('server stopped here');
    });
    await callback(p.checkout, 0, uniq('RCP').toUpperCase());
    expect(crash).toHaveBeenCalledTimes(1);
    crash.mockRestore();
    // Neither half is saved.
    expect((await payment(p.id)).status).toBe('processing');
    expect(await balance()).toBe(before);

    ctx.daraja.queryResults.set(p.checkout, { resultCode: '0', resultDesc: 'ok' });
    await age(p.id, 5);
    await service.recheckUnanswered();
    expect((await payment(p.id)).status).toBe('success');
    expect(await balance()).toBe(before + p.cents);

    // The callback finally arrives: nothing is added twice, but its receipt code is kept.
    const receipt = uniq('RCP').toUpperCase();
    await callback(p.checkout, 0, receipt);
    await service.recheckUnanswered();
    expect(await balance()).toBe(before + p.cents);
    expect((await payment(p.id)).provider_receipt).toBe(receipt);
  });

  it('a top-up started before the balance was money still gives the SMS it promised, once', async () => {
    const before = await balance();
    const p = await buySms();
    await q(`update platform_payments set credit_cents = null, segments = 350 where id = $1`, [p.id]);
    const code = uniq('RCP').toUpperCase();
    await Promise.all([callback(p.checkout, 0, code), callback(p.checkout, 0, code)]);
    await callback(p.checkout, 0, code);
    expect(await balance()).toBe(before + 350 * 60);
  });

  it('keeps the invoice open when switching the ISP on fails, then settles both together', async () => {
    const p = await payInvoice();
    const crash = jest.spyOn(ctx.app.get(PlatformLifecycleService), 'activateOnSaasPayment').mockRejectedValueOnce(new Error('server stopped here'));
    const receipt = uniq('RCP').toUpperCase();
    await callback(p.checkout, 0, receipt, 1500);
    crash.mockRestore();
    expect(await invoiceStatus(p.inv)).toBe('open');
    expect((await payment(p.id)).status).toBe('processing');

    await q(`update tenants set status = 'suspended' where id = $1`, [a.tenantId]);
    await callback(p.checkout, 0, receipt, 1500);
    expect(await invoiceStatus(p.inv)).toBe('paid');
    expect((await payment(p.id)).status).toBe('success');
    expect((await q(`select status from tenants where id = $1`, [a.tenantId])).rows[0].status).toBe('active');
    const audits = await q(`select count(*)::int as n from audit_logs where tenant_id = $1 and action = 'saas.activated'`, [a.tenantId]);
    expect(audits.rows[0].n).toBe(1);
  });

  it('finds a paid prompt whose callback was lost, with the page closed, and does not ask on every run', async () => {
    const p = await payInvoice();
    const ask = jest.spyOn(ctx.daraja, 'stkQuery');
    const asked = () => ask.mock.calls.filter((c) => c[2] === p.checkout).length;
    await service.recheckUnanswered();
    expect(asked()).toBe(0); // the callback gets a head start

    await age(p.id, 60);
    await service.recheckUnanswered();
    await service.recheckUnanswered();
    expect(asked()).toBe(1);
    expect((await payment(p.id)).status).toBe('processing');

    // "Still processing" is not a failure.
    ctx.daraja.queryResults.set(p.checkout, { resultCode: '4999', resultDesc: 'still under processing' });
    await age(p.id, 60);
    await service.recheckUnanswered();
    expect((await payment(p.id)).status).toBe('processing');

    ctx.daraja.queryResults.set(p.checkout, { resultCode: '0', resultDesc: 'ok' });
    await age(p.id, 60);
    await service.recheckUnanswered();
    expect(await invoiceStatus(p.inv)).toBe('paid');
    ask.mockRestore();
  });

  it('credits once when the same confirmation arrives many times at once', async () => {
    const before = await balance();
    const p = await buySms();
    const receipt = uniq('RCP').toUpperCase();
    ctx.daraja.queryResults.set(p.checkout, { resultCode: '0', resultDesc: 'ok' });
    await age(p.id, 5);
    await Promise.all([callback(p.checkout, 0, receipt), service.recheckUnanswered(), callback(p.checkout, 0, receipt), service.recheckUnanswered(), callback(p.checkout, 0, receipt)]);
    expect(await balance()).toBe(before + p.cents);
    const ledger = await q(`select count(*)::int as n from tenant_message_ledger where ref_id = $1`, [p.id]);
    expect(ledger.rows[0].n).toBe(1);
  });

  it('a late "failed" never undoes a payment, and a real confirmation rescues one marked failed', async () => {
    const before = await balance();
    const p = await buySms();
    await callback(p.checkout, 1037);
    expect((await payment(p.id)).status).toBe('failed');
    await callback(p.checkout, 0, uniq('RCP').toUpperCase());
    expect((await payment(p.id)).status).toBe('success');
    await callback(p.checkout, 1037);
    expect((await payment(p.id)).status).toBe('success');
    expect(await balance()).toBe(before + p.cents);
  });

  it('stops asking after three days, but a confirmation after that still counts', async () => {
    const p = await payInvoice();
    await age(p.id, 3 * 24 * 60 + 5);
    await service.recheckUnanswered();
    expect(await payment(p.id)).toMatchObject({ status: 'failed', raw: expect.objectContaining({ unanswered: true }) });
    await callback(p.checkout, 0, uniq('RCP').toUpperCase(), 1500);
    expect(await invoiceStatus(p.inv)).toBe('paid');
  });

  it('holds a payment whose receipt the ISP already sent as a separate claim', async () => {
    const before = await balance();
    const p = await buySms();
    const receipt = uniq('RCP').toUpperCase();
    await ctx.http().post('/saas-billing/sms-credits/claim').set(auth(a.ownerToken)).send({ amountKes: 100, provider: 'mpesa', reference: receipt }).expect(201);
    await callback(p.checkout, 0, receipt);
    expect((await payment(p.id)).status).toBe('pending_approval');
    expect(await balance()).toBe(before);
  });

  it('settles months paid ahead from the Paystack webhook, and finds a lost one by itself', async () => {
    await q(`update tenants set status = 'active', plan_tier = 'starter' where id = $1`, [a.tenantId]);
    const start = () => ctx.http().post('/saas-billing/prepay/checkout').set(auth(a.ownerToken)).send({ months: 3 }).expect(201);
    const advances = async () => (await q(`select count(*)::int as n from platform_invoices where tenant_id = $1 and billing_basis->>'kind' = 'advance'`, [a.tenantId])).rows[0].n as number;
    const n = await advances();

    const one = (await start()).body as { reference: string; amountKes: number };
    paystack.results.set(one.reference, { status: 'success', amount: one.amountKes, currency: 'KES', id: uniq('') });
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: one.reference } });
    const sig = createHmac('sha512', SECRET).update(raw).digest('hex');
    for (let i = 0; i < 2; i++) await ctx.http().post('/webhooks/paystack-platform').set('content-type', 'application/json').set('x-paystack-signature', sig).send(raw).expect(200);
    expect(await advances()).toBe(n + 1);

    const two = (await start()).body as { paymentId: string; reference: string; amountKes: number };
    paystack.results.set(two.reference, { status: 'success', amount: two.amountKes, currency: 'KES', id: uniq('') });
    await age(two.paymentId, 5);
    await service.recheckUnanswered();
    expect(await payment(two.paymentId)).toMatchObject({ status: 'success', invoice_id: expect.any(String) });
    expect(await advances()).toBe(n + 2);
  });
});
