import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import type { GatewayProvider } from '../../database/schema';

/**
 * Hosted-checkout adapters. The customer pays on the provider's page; we never see card details.
 * A payment counts only when the provider's own API, called with the ISP's secret key, says it
 * is paid (`verify`). Webhooks and return pages only tell us when to ask.
 */

export class GatewayError extends Error {}

export interface GatewayField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  help?: string;
  /** For a choice: the allowed values. */
  options?: { value: string; label: string }[];
  type?: 'text' | 'number';
}

export interface GatewayInfo {
  id: GatewayProvider;
  name: string;
  /** What customers can pay with. */
  pays: string;
  /** Short line for the ISP: who it suits, where to find keys. */
  blurb: string;
  keysUrl: string;
  defaultLabel: string;
  fields: GatewayField[];
  /** Paste this URL into the provider's dashboard (optional: we also check by polling). */
  webhookHelp: string | null;
}

const MODE: GatewayField = {
  key: 'mode',
  label: 'Mode',
  secret: false,
  required: true,
  options: [
    { value: 'live', label: 'Live' },
    { value: 'test', label: 'Test (sandbox)' },
  ],
};

export const GATEWAYS: GatewayInfo[] = [
  {
    id: 'paystack',
    name: 'Paystack',
    pays: 'Card, M-Pesa, Airtel Money, Apple Pay, bank',
    blurb: 'Kenyan business account; pays out to your bank. Find keys under Settings → API Keys & Webhooks.',
    keysUrl: 'https://dashboard.paystack.com/#/settings/developers',
    defaultLabel: 'Card or mobile money',
    fields: [{ key: 'secretKey', label: 'Secret key', secret: true, required: true, placeholder: 'sk_live_…' }],
    webhookHelp: 'Paystack → Settings → API Keys & Webhooks → Webhook URL',
  },
  {
    id: 'flutterwave',
    name: 'Flutterwave',
    pays: 'Card, M-Pesa, bank transfer, Apple Pay, Google Pay',
    blurb: 'Takes cards from anywhere; settles in KES or USD. Keys are under Settings → API Keys.',
    keysUrl: 'https://app.flutterwave.com/dashboard/settings/apis/live',
    defaultLabel: 'Card, M-Pesa or bank',
    fields: [{ key: 'secretKey', label: 'Secret key', secret: true, required: true, placeholder: 'FLWSECK-…' }],
    webhookHelp: 'Flutterwave → Settings → Webhooks → URL',
  },
  {
    id: 'pesapal',
    name: 'Pesapal',
    pays: 'M-Pesa, Airtel Money, Visa, Mastercard',
    blurb: 'Kenyan provider, popular with local businesses. Ask Pesapal for your consumer key and secret.',
    keysUrl: 'https://www.pesapal.com/dashboard/account-settings',
    defaultLabel: 'Pesapal (M-Pesa or card)',
    fields: [
      { key: 'consumerKey', label: 'Consumer key', secret: true, required: true },
      { key: 'consumerSecret', label: 'Consumer secret', secret: true, required: true },
      MODE,
    ],
    webhookHelp: null,
  },
  {
    id: 'paypal',
    name: 'PayPal',
    pays: 'PayPal balance and cards worldwide',
    blurb: 'For customers abroad or paying in dollars. PayPal has no shillings, so you set the rate used to convert.',
    keysUrl: 'https://developer.paypal.com/dashboard/applications/live',
    defaultLabel: 'PayPal',
    fields: [
      { key: 'clientId', label: 'Client ID', secret: true, required: true },
      { key: 'clientSecret', label: 'Secret', secret: true, required: true },
      MODE,
      { key: 'kesPerUsd', label: 'Shillings per US dollar', secret: false, required: true, type: 'number', placeholder: '130', help: 'Customers are charged the KES amount ÷ this rate, rounded up to the cent.' },
    ],
    webhookHelp: null,
  },
  {
    id: 'stripe',
    name: 'Stripe',
    pays: 'Cards, Apple Pay, Google Pay',
    blurb: 'Needs a Stripe account in a supported country. Use a restricted or secret key.',
    keysUrl: 'https://dashboard.stripe.com/apikeys',
    defaultLabel: 'Card',
    fields: [{ key: 'secretKey', label: 'Secret key', secret: true, required: true, placeholder: 'sk_live_… or rk_live_…' }],
    webhookHelp: 'Stripe → Developers → Webhooks → add endpoint, event checkout.session.completed',
  },
  {
    id: 'dpo',
    name: 'DPO Pay',
    pays: 'Card, M-Pesa, Airtel Money, PayPal, bank',
    blurb: 'Network International’s African gateway, used by many Kenyan businesses. DPO gives you a company token and service type.',
    keysUrl: 'https://dpogroup.com/',
    defaultLabel: 'Card or mobile money (DPO)',
    fields: [
      { key: 'companyToken', label: 'Company token', secret: true, required: true },
      { key: 'serviceType', label: 'Service type', secret: false, required: true, placeholder: 'e.g. 5525', help: 'The service number DPO set up for your account.' },
    ],
    webhookHelp: null,
  },
];

export const GATEWAY_IDS = GATEWAYS.map((g) => g.id) as [GatewayProvider, ...GatewayProvider[]];
/** They refuse a payment without an email. */
export const NEEDS_EMAIL: ReadonlySet<GatewayProvider> = new Set<GatewayProvider>(['paystack', 'flutterwave']);
export const gatewayInfo = (id: GatewayProvider) => GATEWAYS.find((g) => g.id === id)!;

export interface StartInput {
  /** Our reference for this payment (unique). */
  reference: string;
  amountKes: number;
  /** Null when we hold none and the provider does not need one. */
  email: string | null;
  phone: string;
  name: string;
  description: string;
  ispName: string;
  returnUrl: string;
  cancelUrl: string;
  webhookUrl: string;
}

export interface StartResult {
  /** The provider's id for this checkout, used to verify it later. */
  providerRef: string;
  url: string;
  /** What the customer is charged when it isn't KES (PayPal). */
  charged?: { currency: string; amount: number };
  /** Config to remember (Pesapal's notification id). */
  configPatch?: Record<string, string>;
}

export interface VerifyResult {
  /** `reversed`: paid, then all of it sent back. */
  state: 'paid' | 'failed' | 'pending' | 'reversed';
  receipt?: string | null;
  currency?: string;
  /** In `currency`, major units. */
  amount?: number;
  message?: string | null;
  paidAt?: Date | null;
}

export type Secrets = Record<string, string>;
export type Config = Record<string, string | number | null>;

const TIMEOUT = 15_000;
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const date = (v: unknown) => {
  const d = v ? new Date(str(v)) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

async function call<T = Record<string, unknown>>(cfg: AxiosRequestConfig, who: string): Promise<{ status: number; data: T }> {
  try {
    const r = await axios.request<T>({ timeout: TIMEOUT, maxRedirects: 0, validateStatus: () => true, ...cfg });
    return { status: r.status, data: r.data };
  } catch (err) {
    const e = err as AxiosError;
    throw new GatewayError(`${who} could not be reached (${e.code ?? e.message})`);
  }
}

function fail(who: string, status: number, data: unknown): never {
  const d = obj(data);
  const msg = str(d.message) || str(d.error_description) || str(obj(d.error).message) || str(d.error) || str(obj(obj(d.details)[0]).description);
  throw new GatewayError(`${who}: ${msg || `HTTP ${status}`}`);
}

// ---------------------------------------------------------------- Paystack

const paystack = {
  async start(s: Secrets, _c: Config, i: StartInput): Promise<StartResult> {
    const r = await call(
      {
        method: 'POST',
        url: 'https://api.paystack.co/transaction/initialize',
        headers: { Authorization: `Bearer ${s.secretKey}` },
        data: { email: i.email, amount: i.amountKes * 100, currency: 'KES', reference: i.reference, callback_url: i.returnUrl, metadata: { cancel_action: i.cancelUrl } },
      },
      'Paystack',
    );
    const d = obj(obj(r.data).data);
    if (r.status >= 300 || !str(d.authorization_url)) fail('Paystack', r.status, r.data);
    return { providerRef: i.reference, url: str(d.authorization_url) };
  },
  async verify(s: Secrets, _c: Config, ref: string): Promise<VerifyResult> {
    const r = await call({ url: `https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`, headers: { Authorization: `Bearer ${s.secretKey}` } }, 'Paystack');
    if (r.status === 404 || r.status === 400) return { state: 'pending' };
    if (r.status >= 300) fail('Paystack', r.status, r.data);
    const d = obj(obj(r.data).data);
    const status = str(d.status);
    const base = { currency: str(d.currency), amount: Number(str(d.amount) || 0) / 100, receipt: str(d.id) ? `PSK${str(d.id)}` : null, message: str(d.gateway_response) || null, paidAt: date(d.paid_at) };
    if (status === 'success') return { state: 'paid', ...base };
    if (status === 'reversed') return { state: 'reversed', ...base };
    if (status === 'failed') return { state: 'failed', ...base };
    return { state: 'pending' };
  },
  async test(s: Secrets) {
    const r = await call({ url: 'https://api.paystack.co/balance', headers: { Authorization: `Bearer ${s.secretKey}` } }, 'Paystack');
    if (r.status >= 300) fail('Paystack', r.status, r.data);
  },
};

// ---------------------------------------------------------------- Flutterwave

const FLW = 'https://api.flutterwave.com/v3';
const flutterwave = {
  async start(s: Secrets, _c: Config, i: StartInput): Promise<StartResult> {
    const r = await call(
      {
        method: 'POST',
        url: `${FLW}/payments`,
        headers: { Authorization: `Bearer ${s.secretKey}` },
        data: {
          tx_ref: i.reference,
          amount: i.amountKes,
          currency: 'KES',
          redirect_url: i.returnUrl,
          customer: { email: i.email, phonenumber: i.phone, name: i.name },
          customizations: { title: i.ispName.slice(0, 60), description: i.description.slice(0, 100) },
        },
      },
      'Flutterwave',
    );
    const link = str(obj(obj(r.data).data).link);
    if (r.status >= 300 || !link) fail('Flutterwave', r.status, r.data);
    return { providerRef: i.reference, url: link };
  },
  async verify(s: Secrets, _c: Config, ref: string): Promise<VerifyResult> {
    const r = await call({ url: `${FLW}/transactions/verify_by_reference`, params: { tx_ref: ref }, headers: { Authorization: `Bearer ${s.secretKey}` } }, 'Flutterwave');
    if (r.status === 404 || r.status === 400) return { state: 'pending' };
    if (r.status >= 300) fail('Flutterwave', r.status, r.data);
    const d = obj(obj(r.data).data);
    if (str(d.tx_ref) && str(d.tx_ref) !== ref) return { state: 'pending' };
    const status = str(d.status);
    const base = { currency: str(d.currency), amount: Number(str(d.amount) || 0), receipt: str(d.id) ? `FLW${str(d.id)}` : null, message: str(d.processor_response) || null, paidAt: date(d.created_at) };
    if (status === 'successful') return { state: 'paid', ...base };
    if (status === 'failed') return { state: 'failed', ...base };
    return { state: 'pending' };
  },
  async test(s: Secrets) {
    const r = await call({ url: `${FLW}/balances/KES`, headers: { Authorization: `Bearer ${s.secretKey}` } }, 'Flutterwave');
    if (r.status === 401 || r.status === 403) fail('Flutterwave', r.status, r.data);
  },
};

// ---------------------------------------------------------------- Pesapal

const pesapalBase = (c: Config) => (c.mode === 'test' ? 'https://cybqa.pesapal.com/pesapalv3' : 'https://pay.pesapal.com/v3');
async function pesapalToken(s: Secrets, c: Config): Promise<string> {
  const r = await call({ method: 'POST', url: `${pesapalBase(c)}/api/Auth/RequestToken`, headers: { Accept: 'application/json' }, data: { consumer_key: s.consumerKey, consumer_secret: s.consumerSecret } }, 'Pesapal');
  const token = str(obj(r.data).token);
  if (r.status >= 300 || !token) fail('Pesapal', r.status, obj(r.data).error ?? r.data);
  return token;
}
const pesapal = {
  async start(s: Secrets, c: Config, i: StartInput): Promise<StartResult> {
    const base = pesapalBase(c);
    const token = await pesapalToken(s, c);
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
    let ipnId = c.ipnUrl === i.webhookUrl ? str(c.ipnId) : '';
    let configPatch: Record<string, string> | undefined;
    if (!ipnId) {
      const reg = await call({ method: 'POST', url: `${base}/api/URLSetup/RegisterIPN`, headers, data: { url: i.webhookUrl, ipn_notification_type: 'GET' } }, 'Pesapal');
      ipnId = str(obj(reg.data).ipn_id);
      if (!ipnId) fail('Pesapal', reg.status, obj(reg.data).error ?? reg.data);
      configPatch = { ipnId, ipnUrl: i.webhookUrl };
    }
    const [first, ...rest] = i.name.split(/\s+/);
    const r = await call(
      {
        method: 'POST',
        url: `${base}/api/Transactions/SubmitOrderRequest`,
        headers,
        data: {
          id: i.reference.slice(0, 50),
          currency: 'KES',
          amount: i.amountKes,
          description: i.description.slice(0, 100),
          callback_url: i.returnUrl,
          cancellation_url: i.cancelUrl,
          notification_id: ipnId,
          billing_address: { ...(i.email ? { email_address: i.email } : {}), phone_number: i.phone, first_name: first ?? '', last_name: rest.join(' ') },
        },
      },
      'Pesapal',
    );
    const d = obj(r.data);
    if (r.status >= 300 || !str(d.redirect_url) || !str(d.order_tracking_id)) fail('Pesapal', r.status, d.error ?? d);
    return { providerRef: str(d.order_tracking_id), url: str(d.redirect_url), configPatch };
  },
  async verify(s: Secrets, c: Config, ref: string): Promise<VerifyResult> {
    const token = await pesapalToken(s, c);
    const r = await call({ url: `${pesapalBase(c)}/api/Transactions/GetTransactionStatus`, params: { orderTrackingId: ref }, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }, 'Pesapal');
    if (r.status >= 300) fail('Pesapal', r.status, r.data);
    const d = obj(r.data);
    const code = Number(d.status_code);
    const base = { currency: str(d.currency), amount: Number(str(d.amount) || 0), receipt: str(d.confirmation_code) || null, message: str(d.payment_status_description) || null, paidAt: date(d.created_date) };
    if (code === 1) return { state: 'paid', ...base };
    if (code === 3) return { state: 'reversed', ...base };
    if (code === 2) return { state: 'failed', ...base };
    return { state: 'pending' };
  },
  async test(s: Secrets, c: Config) {
    await pesapalToken(s, c);
  },
};

// ---------------------------------------------------------------- PayPal

const paypalBase = (c: Config) => (c.mode === 'test' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com');
async function paypalToken(s: Secrets, c: Config): Promise<string> {
  const r = await call(
    {
      method: 'POST',
      url: `${paypalBase(c)}/v1/oauth2/token`,
      auth: { username: s.clientId, password: s.clientSecret },
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: 'grant_type=client_credentials',
    },
    'PayPal',
  );
  const token = str(obj(r.data).access_token);
  if (r.status >= 300 || !token) fail('PayPal', r.status, r.data);
  return token;
}
export function usdFor(amountKes: number, kesPerUsd: number): number {
  if (!(kesPerUsd > 0)) throw new GatewayError('Set the shillings-per-dollar rate for PayPal');
  return Math.ceil((amountKes * 100) / kesPerUsd - 1e-9) / 100;
}
function paypalCapture(order: Record<string, unknown>) {
  const unit = obj((order.purchase_units as unknown[] | undefined)?.[0]);
  return obj((obj(unit.payments).captures as unknown[] | undefined)?.[0]);
}
const paypal = {
  async start(s: Secrets, c: Config, i: StartInput): Promise<StartResult> {
    const usd = usdFor(i.amountKes, Number(c.kesPerUsd));
    const token = await paypalToken(s, c);
    const r = await call(
      {
        method: 'POST',
        url: `${paypalBase(c)}/v2/checkout/orders`,
        headers: { Authorization: `Bearer ${token}`, 'PayPal-Request-Id': i.reference },
        data: {
          intent: 'CAPTURE',
          purchase_units: [{ reference_id: i.reference, custom_id: i.reference, description: i.description.slice(0, 120), amount: { currency_code: 'USD', value: usd.toFixed(2) } }],
          payment_source: {
            paypal: { experience_context: { brand_name: i.ispName.slice(0, 120), user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', return_url: i.returnUrl, cancel_url: i.cancelUrl } },
          },
        },
      },
      'PayPal',
    );
    const d = obj(r.data);
    const links = (d.links as unknown[] | undefined)?.map(obj) ?? [];
    const url = str(links.find((l) => l.rel === 'payer-action' || l.rel === 'approve')?.href);
    if (r.status >= 300 || !str(d.id) || !url) fail('PayPal', r.status, d);
    return { providerRef: str(d.id), url, charged: { currency: 'USD', amount: usd } };
  },
  async verify(s: Secrets, c: Config, ref: string): Promise<VerifyResult> {
    const token = await paypalToken(s, c);
    const headers = { Authorization: `Bearer ${token}` };
    const g = await call({ url: `${paypalBase(c)}/v2/checkout/orders/${encodeURIComponent(ref)}`, headers }, 'PayPal');
    if (g.status === 404) return { state: 'pending' };
    if (g.status >= 300) fail('PayPal', g.status, g.data);
    let order = obj(g.data);
    if (order.status === 'APPROVED') {
      // The customer approved; taking the money is our step. Idempotent with the same request id.
      const cap = await call({ method: 'POST', url: `${paypalBase(c)}/v2/checkout/orders/${encodeURIComponent(ref)}/capture`, headers: { ...headers, 'PayPal-Request-Id': `cap-${ref}`, 'Content-Type': 'application/json' }, data: {} }, 'PayPal');
      if (cap.status >= 300 && cap.status !== 422) fail('PayPal', cap.status, cap.data);
      if (cap.status < 300) order = obj(cap.data);
    }
    if (order.status === 'VOIDED') return { state: 'failed', message: 'Cancelled on PayPal' };
    const capture = paypalCapture(order);
    if (order.status === 'COMPLETED' && capture.status === 'COMPLETED') {
      const amt = obj(capture.amount);
      return { state: 'paid', currency: str(amt.currency_code), amount: Number(str(amt.value) || 0), receipt: str(capture.id) ? `PP${str(capture.id)}` : null, paidAt: date(capture.create_time) };
    }
    if (capture.status === 'REFUNDED') return { state: 'reversed', message: 'Refunded on PayPal' };
    if (capture.status === 'DECLINED' || capture.status === 'FAILED') return { state: 'failed', message: `PayPal: ${str(capture.status).toLowerCase()}` };
    return { state: 'pending' };
  },
  async test(s: Secrets, c: Config) {
    if (!(Number(c.kesPerUsd) > 0)) throw new GatewayError('Set the shillings-per-dollar rate');
    await paypalToken(s, c);
  },
};

// ---------------------------------------------------------------- Stripe

const stripe = {
  async start(s: Secrets, _c: Config, i: StartInput): Promise<StartResult> {
    const form = new URLSearchParams({
      mode: 'payment',
      success_url: i.returnUrl,
      cancel_url: i.cancelUrl,
      client_reference_id: i.reference,
      'metadata[reference]': i.reference,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'kes',
      'line_items[0][price_data][unit_amount]': String(i.amountKes * 100),
      'line_items[0][price_data][product_data][name]': i.description.slice(0, 120) || i.ispName,
    });
    if (i.email) form.set('customer_email', i.email);
    const r = await call(
      { method: 'POST', url: 'https://api.stripe.com/v1/checkout/sessions', headers: { Authorization: `Bearer ${s.secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': i.reference }, data: form.toString() },
      'Stripe',
    );
    const d = obj(r.data);
    if (r.status >= 300 || !str(d.url)) fail('Stripe', r.status, d);
    return { providerRef: str(d.id), url: str(d.url) };
  },
  async verify(s: Secrets, _c: Config, ref: string): Promise<VerifyResult> {
    const r = await call({ url: `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(ref)}`, headers: { Authorization: `Bearer ${s.secretKey}` } }, 'Stripe');
    if (r.status === 404) return { state: 'pending' };
    if (r.status >= 300) fail('Stripe', r.status, r.data);
    const d = obj(r.data);
    if (d.payment_status === 'paid') {
      return { state: 'paid', currency: str(d.currency).toUpperCase(), amount: Number(str(d.amount_total) || 0) / 100, receipt: str(d.payment_intent) ? `ST${str(d.payment_intent).slice(-12)}` : null, paidAt: new Date() };
    }
    if (d.status === 'expired') return { state: 'failed', message: 'Checkout expired' };
    return { state: 'pending' };
  },
  async test(s: Secrets) {
    const r = await call({ url: 'https://api.stripe.com/v1/balance', headers: { Authorization: `Bearer ${s.secretKey}` } }, 'Stripe');
    if (r.status >= 300) fail('Stripe', r.status, r.data);
  },
};

// ---------------------------------------------------------------- DPO Pay (XML API v6)

const DPO = 'https://secure.3gdirectpay.com';
const xmlEsc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlTag = (xml: string, tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1]?.trim() ?? '';
async function dpoCall(body: string): Promise<string> {
  const r = await call<string>({ method: 'POST', url: `${DPO}/API/v6/`, headers: { 'Content-Type': 'application/xml' }, data: `<?xml version="1.0" encoding="utf-8"?><API3G>${body}</API3G>`, responseType: 'text' }, 'DPO Pay');
  if (r.status >= 300 || typeof r.data !== 'string') throw new GatewayError(`DPO Pay: HTTP ${r.status}`);
  return r.data;
}
const dpoDate = () => new Date().toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/');
async function dpoCreate(s: Secrets, c: Config, amountKes: number, ref: string, description: string, back: string, cancel: string) {
  const xml = await dpoCall(
    `<CompanyToken>${xmlEsc(s.companyToken)}</CompanyToken><Request>createToken</Request>` +
      `<Transaction><PaymentAmount>${amountKes.toFixed(2)}</PaymentAmount><PaymentCurrency>KES</PaymentCurrency><CompanyRef>${xmlEsc(ref)}</CompanyRef>` +
      `<RedirectURL>${xmlEsc(back)}</RedirectURL><BackURL>${xmlEsc(cancel)}</BackURL><CompanyRefUnique>1</CompanyRefUnique><PTL>120</PTL></Transaction>` +
      `<Services><Service><ServiceType>${xmlEsc(String(c.serviceType ?? ''))}</ServiceType><ServiceDescription>${xmlEsc(description.slice(0, 100))}</ServiceDescription><ServiceDate>${dpoDate()}</ServiceDate></Service></Services>`,
  );
  const token = xmlTag(xml, 'TransToken');
  if (xmlTag(xml, 'Result') !== '000' || !token) throw new GatewayError(`DPO Pay: ${xmlTag(xml, 'ResultExplanation') || 'request refused'}`);
  return token;
}
const dpo = {
  async start(s: Secrets, c: Config, i: StartInput): Promise<StartResult> {
    const token = await dpoCreate(s, c, i.amountKes, i.reference, i.description, i.returnUrl, i.cancelUrl);
    return { providerRef: token, url: `${DPO}/payv2.php?ID=${encodeURIComponent(token)}` };
  },
  async verify(s: Secrets, _c: Config, ref: string): Promise<VerifyResult> {
    const xml = await dpoCall(`<CompanyToken>${xmlEsc(s.companyToken)}</CompanyToken><Request>verifyToken</Request><TransactionToken>${xmlEsc(ref)}</TransactionToken>`);
    const code = xmlTag(xml, 'Result');
    if (code === '000') {
      return { state: 'paid', currency: xmlTag(xml, 'TransactionCurrency') || 'KES', amount: Number(xmlTag(xml, 'TransactionAmount') || 0), receipt: xmlTag(xml, 'TransactionApproval') ? `DPO${xmlTag(xml, 'TransactionApproval')}` : null, paidAt: new Date() };
    }
    if (['901', '903', '904'].includes(code)) return { state: 'failed', message: xmlTag(xml, 'ResultExplanation') || `DPO ${code}` };
    return { state: 'pending' };
  },
  async test(s: Secrets, c: Config) {
    await dpoCreate(s, c, 1, `np_test_${Date.now()}`, 'Connection test', 'https://example.com', 'https://example.com');
  },
};

export interface GatewayAdapter {
  start(s: Secrets, c: Config, i: StartInput): Promise<StartResult>;
  verify(s: Secrets, c: Config, providerRef: string): Promise<VerifyResult>;
  test(s: Secrets, c: Config): Promise<void>;
}

export const ADAPTERS: Record<GatewayProvider, GatewayAdapter> = { paystack, flutterwave, pesapal, paypal, stripe, dpo };

/** Ids a webhook body or query may carry, for every provider: we look each up, then verify. */
export function refsFromWebhook(body: unknown, query: Record<string, unknown>): string[] {
  const b = obj(body);
  const data = obj(b.data);
  const resource = obj(b.resource);
  const object = obj(obj(b.data).object);
  const related = obj(obj(resource.supplementary_data).related_ids);
  const out = [
    str(data.reference),
    str(data.transaction_reference),
    str(data.tx_ref),
    str(b.txRef),
    str(object.id),
    str(resource.id),
    str(related.order_id),
    str(query.OrderTrackingId),
    str(b.OrderTrackingId),
    str(query.TransactionToken),
    str(query.TransID),
  ];
  return [...new Set(out.filter((r) => r && r.length <= 120))];
}

// ---------------------------------------------------------------- Pay outside the app

export interface OfflineKind {
  id: string;
  name: string;
  group: 'Mobile money' | 'Bank' | 'International' | 'Crypto' | 'In person';
  numberLabel: string;
  numberPlaceholder?: string;
  nameLabel?: string;
  referenceDefault?: string;
}

/** Ways customers pay outside the app; they then submit the code from their receipt. */
export const OFFLINE_KINDS: OfflineKind[] = [
  { id: 'airtel_money', name: 'Airtel Money', group: 'Mobile money', numberLabel: 'Airtel Money number or till', nameLabel: 'Registered name', referenceDefault: '{account}' },
  { id: 'tkash', name: 'T-Kash', group: 'Mobile money', numberLabel: 'T-Kash number or till', nameLabel: 'Registered name' },
  { id: 'mpesa_send', name: 'M-Pesa Send Money / Pochi', group: 'Mobile money', numberLabel: 'Phone number', nameLabel: 'Registered name' },
  { id: 'mpesa_global', name: 'M-Pesa Global (from abroad)', group: 'Mobile money', numberLabel: 'Phone number', nameLabel: 'Registered name' },
  { id: 'mtn_momo', name: 'MTN MoMo', group: 'Mobile money', numberLabel: 'MoMo number', nameLabel: 'Registered name' },
  { id: 'bank_paybill', name: 'Bank paybill (Equity, KCB, Co-op…)', group: 'Bank', numberLabel: 'Paybill number', numberPlaceholder: '247247', nameLabel: 'Bank account number (account no. to enter)', referenceDefault: '{account}' },
  { id: 'pesalink', name: 'PesaLink', group: 'Bank', numberLabel: 'Account number', nameLabel: 'Bank and account name' },
  { id: 'rtgs_eft', name: 'RTGS / EFT / SWIFT', group: 'Bank', numberLabel: 'Account number (and SWIFT code)', nameLabel: 'Bank, branch and account name', referenceDefault: '{account}' },
  { id: 'wise', name: 'Wise', group: 'International', numberLabel: 'Wise email or account details', nameLabel: 'Account name' },
  { id: 'sendwave', name: 'Sendwave', group: 'International', numberLabel: 'Receiving M-Pesa number', nameLabel: 'Recipient name' },
  { id: 'worldremit', name: 'WorldRemit', group: 'International', numberLabel: 'Receiving number or account', nameLabel: 'Recipient name' },
  { id: 'remitly', name: 'Remitly', group: 'International', numberLabel: 'Receiving number or account', nameLabel: 'Recipient name' },
  { id: 'western_union', name: 'Western Union', group: 'International', numberLabel: 'Receiver phone or account', nameLabel: 'Receiver full name (as on ID)' },
  { id: 'moneygram', name: 'MoneyGram', group: 'International', numberLabel: 'Receiver phone or account', nameLabel: 'Receiver full name (as on ID)' },
  { id: 'payoneer', name: 'Payoneer', group: 'International', numberLabel: 'Payoneer email', nameLabel: 'Account name' },
  { id: 'skrill', name: 'Skrill', group: 'International', numberLabel: 'Skrill email', nameLabel: 'Account name' },
  { id: 'chipper', name: 'Chipper Cash', group: 'International', numberLabel: 'Chipper tag or phone', nameLabel: 'Account name' },
  { id: 'usdt', name: 'USDT (stablecoin)', group: 'Crypto', numberLabel: 'Wallet address', nameLabel: 'Network (e.g. TRC20, BEP20)' },
  { id: 'bitcoin', name: 'Bitcoin', group: 'Crypto', numberLabel: 'Wallet address', nameLabel: 'Network (on-chain or Lightning)' },
  { id: 'cash_office', name: 'Cash at our office', group: 'In person', numberLabel: 'Office location', nameLabel: 'Opening hours' },
  { id: 'agent', name: 'Cash through an agent or shop', group: 'In person', numberLabel: 'Where to find agents', nameLabel: 'Agent name or shop' },
  { id: 'cheque', name: 'Cheque', group: 'In person', numberLabel: 'Payable to', nameLabel: 'Where to deliver it' },
  { id: 'other', name: 'Other', group: 'In person', numberLabel: 'Details', nameLabel: 'Name' },
];
export const OFFLINE_KIND_IDS = OFFLINE_KINDS.map((k) => k.id) as [string, ...string[]];
