import axios from 'axios';
import { ADAPTERS, GATEWAYS, refsFromWebhook, usdFor } from './gateway-providers';

jest.mock('axios');
const request = axios.request as jest.Mock;
const reply = (status: number, data: unknown) => request.mockResolvedValueOnce({ status, data });

beforeEach(() => request.mockReset());

describe('payment gateways', () => {
  it('lists the online providers, each with a secret field', () => {
    expect(GATEWAYS.map((g) => g.id)).toEqual(['paystack', 'flutterwave', 'pesapal', 'paypal', 'stripe', 'dpo']);
    for (const g of GATEWAYS) expect(g.fields.some((f) => f.secret && f.required)).toBe(true);
  });

  it('converts shillings to dollars rounding up to the cent', () => {
    expect(usdFor(1000, 130)).toBe(7.7);
    expect(usdFor(1001, 130)).toBe(7.7);
    expect(usdFor(1002, 130)).toBe(7.71);
    expect(usdFor(700, 100)).toBe(7);
    expect(() => usdFor(1000, 0)).toThrow(/rate/);
  });

  it('finds the checkout id in each provider webhook', () => {
    expect(refsFromWebhook({ event: 'charge.success', data: { reference: 'np_abc' } }, {})).toEqual(['np_abc']);
    expect(refsFromWebhook({ event: 'charge.completed', data: { tx_ref: 'np_abc', id: 5 } }, {})).toEqual(['np_abc']);
    expect(refsFromWebhook({ type: 'checkout.session.completed', data: { object: { id: 'cs_1' } } }, {})).toEqual(['cs_1']);
    expect(refsFromWebhook({ resource: { id: 'CAP1', supplementary_data: { related_ids: { order_id: 'ORD1' } } } }, {})).toEqual(['CAP1', 'ORD1']);
    expect(refsFromWebhook({}, { OrderTrackingId: 'trk-1' })).toEqual(['trk-1']);
  });

  it('reads Paystack: success is paid in KES, abandoned is still pending', async () => {
    reply(200, { data: { status: 'success', amount: 150000, currency: 'KES', id: 9, paid_at: '2026-12-22T10:00:00Z' } });
    await expect(ADAPTERS.paystack.verify({ secretKey: 'sk' }, {}, 'np_1')).resolves.toMatchObject({ state: 'paid', amount: 1500, currency: 'KES', receipt: 'PSK9' });
    reply(200, { data: { status: 'abandoned' } });
    await expect(ADAPTERS.paystack.verify({ secretKey: 'sk' }, {}, 'np_1')).resolves.toEqual({ state: 'pending' });
  });

  it('reads Flutterwave and ignores a transaction for another reference', async () => {
    reply(200, { data: { status: 'successful', tx_ref: 'np_1', amount: 500, currency: 'KES', id: 77 } });
    await expect(ADAPTERS.flutterwave.verify({ secretKey: 's' }, {}, 'np_1')).resolves.toMatchObject({ state: 'paid', amount: 500, receipt: 'FLW77' });
    reply(200, { data: { status: 'successful', tx_ref: 'np_other', amount: 500, currency: 'KES' } });
    await expect(ADAPTERS.flutterwave.verify({ secretKey: 's' }, {}, 'np_1')).resolves.toEqual({ state: 'pending' });
  });

  it('reads Pesapal status codes', async () => {
    reply(200, { token: 't' });
    reply(200, { status_code: 1, amount: 1000, currency: 'KES', confirmation_code: 'QWE123' });
    await expect(ADAPTERS.pesapal.verify({ consumerKey: 'k', consumerSecret: 's' }, { mode: 'live' }, 'trk')).resolves.toMatchObject({ state: 'paid', receipt: 'QWE123' });
    reply(200, { token: 't' });
    reply(200, { status_code: 2, payment_status_description: 'Failed' });
    await expect(ADAPTERS.pesapal.verify({ consumerKey: 'k', consumerSecret: 's' }, { mode: 'live' }, 'trk')).resolves.toMatchObject({ state: 'failed' });
    reply(200, { token: 't' });
    reply(200, { status_code: 3, payment_status_description: 'Reversed' });
    await expect(ADAPTERS.pesapal.verify({ consumerKey: 'k', consumerSecret: 's' }, { mode: 'live' }, 'trk')).resolves.toMatchObject({ state: 'reversed' });
  });

  it('captures an approved PayPal order before calling it paid', async () => {
    reply(200, { access_token: 'a' });
    reply(200, { id: 'ORD', status: 'APPROVED' });
    reply(201, { id: 'ORD', status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'C1', status: 'COMPLETED', amount: { currency_code: 'USD', value: '7.70' } }] } }] });
    await expect(ADAPTERS.paypal.verify({ clientId: 'i', clientSecret: 's' }, { mode: 'test', kesPerUsd: 130 }, 'ORD')).resolves.toMatchObject({ state: 'paid', currency: 'USD', amount: 7.7, receipt: 'PPC1' });
    expect(request.mock.calls[2][0].url).toMatch(/\/v2\/checkout\/orders\/ORD\/capture$/);
  });

  it('reads Stripe checkout sessions', async () => {
    reply(200, { payment_status: 'paid', currency: 'kes', amount_total: 120000, payment_intent: 'pi_123456789012345' });
    await expect(ADAPTERS.stripe.verify({ secretKey: 'sk' }, {}, 'cs_1')).resolves.toMatchObject({ state: 'paid', currency: 'KES', amount: 1200 });
    reply(200, { payment_status: 'unpaid', status: 'expired' });
    await expect(ADAPTERS.stripe.verify({ secretKey: 'sk' }, {}, 'cs_1')).resolves.toMatchObject({ state: 'failed' });
  });
});

describe('DPO Pay', () => {
  it('treats result 000 as paid and 900 as still waiting', async () => {
    reply(200, '<API3G><Result>000</Result><TransactionAmount>1500.00</TransactionAmount><TransactionCurrency>KES</TransactionCurrency><TransactionApproval>AB12</TransactionApproval></API3G>');
    await expect(ADAPTERS.dpo.verify({ companyToken: 'c' }, {}, 'tok')).resolves.toMatchObject({ state: 'paid', amount: 1500, currency: 'KES', receipt: 'DPOAB12' });
    reply(200, '<API3G><Result>900</Result><ResultExplanation>Transaction not paid yet</ResultExplanation></API3G>');
    await expect(ADAPTERS.dpo.verify({ companyToken: 'c' }, {}, 'tok')).resolves.toEqual({ state: 'pending' });
  });

  it('escapes values it puts in the XML', async () => {
    reply(200, '<API3G><Result>000</Result><TransToken>T1</TransToken></API3G>');
    await ADAPTERS.dpo.start({ companyToken: 'c&<x>' }, { serviceType: '5525' }, { reference: 'np_1', amountKes: 100, email: 'a@b.co', phone: '254700000000', name: 'A B', description: 'Home <10Mbps>', ispName: 'X', returnUrl: 'https://a/b?x=1&y=2', cancelUrl: 'https://a/c', webhookUrl: 'https://w' });
    const xml = request.mock.calls[0][0].data as string;
    expect(xml).toContain('c&amp;&lt;x&gt;');
    expect(xml).toContain('Home &lt;10Mbps&gt;');
    expect(xml).toContain('x=1&amp;y=2');
  });
});
