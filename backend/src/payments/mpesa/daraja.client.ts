import { Logger } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { env } from '../../config/env';

export interface DarajaCredentials {
  consumerKey: string;
  consumerSecret: string;
  passkey?: string;
  environment: 'sandbox' | 'production';
}

export interface StkPushRequest {
  /** BusinessShortCode: paybill number, or the till's store/head-office number. */
  businessShortCode: string;
  /** PartyB: paybill number, or the till number for Buy Goods. */
  partyB: string;
  transactionType: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline';
  amount: number;
  phone: string;
  accountReference: string;
  description: string;
  callbackUrl: string;
}

export interface StkPushResponse {
  merchantRequestId: string;
  checkoutRequestId: string;
  customerMessage: string;
}

export interface StkQueryResult {
  /** null while the transaction is still being processed by M-Pesa. */
  resultCode: string | null;
  resultDesc: string;
}

export interface PulledTransaction {
  code: string;
  amount: string;
  /** As sent. The documentation shows `2020-08-05T10:13:00Z`. */
  time: string;
  billReference: string;
  phone: string;
  type: string;
}

/**
 * Finds the payments in a Pull Transactions answer. Safaricom's documentation names the fields but
 * shows no full example, so this accepts them at any depth (`Response: [[{…}]]` is what others
 * report), with any letter case, and also as JSON inside a string.
 */
export function readPulled(data: unknown, depth = 0): PulledTransaction[] {
  if (depth > 6 || data === null || data === undefined) return [];
  if (typeof data === 'string') {
    if (!/^\s*[[{]/.test(data)) return [];
    try {
      return readPulled(JSON.parse(data), depth + 1);
    } catch {
      return [];
    }
  }
  if (Array.isArray(data)) return data.flatMap((d) => readPulled(d, depth + 1));
  if (typeof data !== 'object') return [];
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const o = Object.fromEntries(Object.entries(data).map(([k, v]) => [k.toLowerCase(), v])) as Record<string, unknown>;
  const code = text(o.transactionid ?? o.transid);
  if (!code) return Object.values(data).flatMap((d) => readPulled(d, depth + 1));
  return [
    {
      code: code.toUpperCase(),
      amount: text(o.amount ?? o.transamount),
      time: text(o.trxdate ?? o.transtime),
      billReference: text(o.billreference ?? o.billrefnumber),
      phone: text(o.msisdn),
      type: text(o.transactiontype),
    },
  ];
}

export class DarajaError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function baseUrl(environment: 'sandbox' | 'production'): string {
  return environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
}

/** YYYYMMDDHHmmss in Africa/Nairobi, as required by the STK password. */
export function darajaTimestamp(at = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('year')}${get('month')}${get('day')}${get('hour')}${get('minute')}${get('second')}`;
}

export function stkPassword(shortcode: string, passkey: string, timestamp: string): string {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

/** AccountReference max 12 chars, TransactionDesc max 13 chars (Daraja limits). */
export const clampReference = (s: string) => s.replace(/[^A-Za-z0-9-]/g, '').slice(0, 12);
export const clampDescription = (s: string) => s.slice(0, 13);

export abstract class DarajaClient {
  abstract getToken(creds: DarajaCredentials): Promise<string>;
  abstract stkPush(creds: DarajaCredentials, req: StkPushRequest): Promise<StkPushResponse>;
  abstract stkQuery(creds: DarajaCredentials, businessShortCode: string, checkoutRequestId: string): Promise<StkQueryResult>;
  abstract registerC2b(
    creds: DarajaCredentials,
    req: { shortcode: string; confirmationUrl: string; validationUrl: string; responseType: 'Completed' | 'Cancelled' },
  ): Promise<{ description: string }>;
  /** One-time step before `pullTransactions` works for a short code. Already registered counts as done. */
  abstract registerPull(creds: DarajaCredentials, req: { shortcode: string; nominatedNumber: string; callbackUrl: string }): Promise<{ description: string }>;
  /** Payments made to a short code between two moments, at most 48 hours ago. `offset` skips that many. */
  abstract pullTransactions(creds: DarajaCredentials, req: { shortcode: string; from: Date; to: Date; offset: number }): Promise<PulledTransaction[]>;
}

function describeAxios(err: unknown): DarajaError {
  if (err instanceof AxiosError) {
    const data = err.response?.data as { errorCode?: string; errorMessage?: string; ResponseDescription?: string } | undefined;
    return new DarajaError(data?.errorMessage ?? data?.ResponseDescription ?? err.message, data?.errorCode, err.response?.status);
  }
  return new DarajaError(err instanceof Error ? err.message : 'Daraja request failed');
}

const pullCode = (d: Record<string, unknown>): string => {
  const v = d.ResponseCode ?? d.ResponseStatus ?? d.errorCode;
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
};

export class HttpDarajaClient extends DarajaClient {
  private readonly logger = new Logger('Daraja');
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  async getToken(creds: DarajaCredentials): Promise<string> {
    const cacheKey = `${creds.environment}:${creds.consumerKey}`;
    const cached = this.tokens.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.token;
    try {
      const res = await axios.get(`${baseUrl(creds.environment)}/oauth/v1/generate?grant_type=client_credentials`, {
        auth: { username: creds.consumerKey, password: creds.consumerSecret },
        timeout: env.MPESA_HTTP_TIMEOUT_MS,
      });
      const data = res.data as { access_token: string; expires_in: string | number };
      const ttl = Number(data.expires_in || 3599) * 1000;
      this.tokens.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + ttl - 60_000 });
      return data.access_token;
    } catch (err) {
      throw describeAxios(err);
    }
  }

  async stkPush(creds: DarajaCredentials, req: StkPushRequest): Promise<StkPushResponse> {
    if (!creds.passkey) throw new DarajaError('Passkey not configured', 'PASSKEY_MISSING');
    const token = await this.getToken(creds);
    const timestamp = darajaTimestamp();
    try {
      const res = await axios.post(
        `${baseUrl(creds.environment)}/mpesa/stkpush/v1/processrequest`,
        {
          BusinessShortCode: req.businessShortCode,
          Password: stkPassword(req.businessShortCode, creds.passkey, timestamp),
          Timestamp: timestamp,
          TransactionType: req.transactionType,
          Amount: Math.round(req.amount),
          PartyA: req.phone,
          PartyB: req.partyB,
          PhoneNumber: req.phone,
          CallBackURL: req.callbackUrl,
          AccountReference: clampReference(req.accountReference),
          TransactionDesc: clampDescription(req.description),
        },
        { headers: { Authorization: `Bearer ${token}` }, timeout: env.MPESA_HTTP_TIMEOUT_MS },
      );
      const d = res.data as {
        MerchantRequestID: string;
        CheckoutRequestID: string;
        ResponseCode: string;
        ResponseDescription: string;
        CustomerMessage: string;
      };
      if (String(d.ResponseCode) !== '0') throw new DarajaError(d.ResponseDescription, String(d.ResponseCode));
      return { merchantRequestId: d.MerchantRequestID, checkoutRequestId: d.CheckoutRequestID, customerMessage: d.CustomerMessage };
    } catch (err) {
      if (err instanceof DarajaError) throw err;
      throw describeAxios(err);
    }
  }

  async stkQuery(creds: DarajaCredentials, businessShortCode: string, checkoutRequestId: string): Promise<StkQueryResult> {
    if (!creds.passkey) throw new DarajaError('Passkey not configured', 'PASSKEY_MISSING');
    const token = await this.getToken(creds);
    const timestamp = darajaTimestamp();
    try {
      const res = await axios.post(
        `${baseUrl(creds.environment)}/mpesa/stkpushquery/v1/query`,
        {
          BusinessShortCode: businessShortCode,
          Password: stkPassword(businessShortCode, creds.passkey, timestamp),
          Timestamp: timestamp,
          CheckoutRequestID: checkoutRequestId,
        },
        { headers: { Authorization: `Bearer ${token}` }, timeout: env.MPESA_HTTP_TIMEOUT_MS },
      );
      const d = res.data as { ResultCode?: string | number; ResultDesc?: string };
      return { resultCode: d.ResultCode === undefined ? null : String(d.ResultCode), resultDesc: d.ResultDesc ?? '' };
    } catch (err) {
      const e = describeAxios(err);
      // "The transaction is being processed" — not final yet.
      if (e.code === '500.001.1001') return { resultCode: null, resultDesc: e.message };
      this.logger.warn({ code: e.code, status: e.status }, 'STK query failed');
      throw e;
    }
  }

  async registerC2b(
    creds: DarajaCredentials,
    req: { shortcode: string; confirmationUrl: string; validationUrl: string; responseType: 'Completed' | 'Cancelled' },
  ): Promise<{ description: string }> {
    const token = await this.getToken(creds);
    try {
      const res = await axios.post(
        `${baseUrl(creds.environment)}/mpesa/c2b/v1/registerurl`,
        { ShortCode: req.shortcode, ResponseType: req.responseType, ConfirmationURL: req.confirmationUrl, ValidationURL: req.validationUrl },
        { headers: { Authorization: `Bearer ${token}` }, timeout: env.MPESA_HTTP_TIMEOUT_MS },
      );
      const d = res.data as { ResponseDescription?: string; ResponseCode?: string };
      return { description: d.ResponseDescription ?? 'Registered' };
    } catch (err) {
      throw describeAxios(err);
    }
  }

  private async pull(creds: DarajaCredentials, step: 'register' | 'query', body: object): Promise<Record<string, unknown>> {
    const token = await this.getToken(creds);
    try {
      const res = await axios.post(`${baseUrl(creds.environment)}/pulltransactions/v1/${step}`, body, { headers: { Authorization: `Bearer ${token}` }, timeout: env.MPESA_HTTP_TIMEOUT_MS });
      return (res.data ?? {}) as Record<string, unknown>;
    } catch (err) {
      // "Nothing found" and "already registered" may come with an error status.
      const data = err instanceof AxiosError ? (err.response?.data as Record<string, unknown> | undefined) : undefined;
      if (data && pullCode(data) === '1001') return data;
      throw describeAxios(err);
    }
  }

  async registerPull(creds: DarajaCredentials, req: { shortcode: string; nominatedNumber: string; callbackUrl: string }): Promise<{ description: string }> {
    const d = await this.pull(creds, 'register', { ShortCode: req.shortcode, RequestType: 'Pull', NominatedNumber: req.nominatedNumber, CallBackURL: req.callbackUrl });
    const code = pullCode(d);
    const description = typeof d.ResponseDescription === 'string' ? d.ResponseDescription : 'Registered';
    if (!['1000', '1001', '0'].includes(code)) throw new DarajaError(description, code);
    return { description };
  }

  async pullTransactions(creds: DarajaCredentials, req: { shortcode: string; from: Date; to: Date; offset: number }): Promise<PulledTransaction[]> {
    const d = await this.pull(creds, 'query', { ShortCode: req.shortcode, StartDate: pullDate(req.from), EndDate: pullDate(req.to), OffSetValue: String(req.offset) });
    const code = pullCode(d);
    if (code === '1001') return [];
    const found = readPulled(d);
    // An answer we cannot read must not pass for "no payments".
    if (code !== '1000' && code !== '0' && !found.length) throw new DarajaError(typeof d.ResponseMessage === 'string' ? d.ResponseMessage : 'M-Pesa gave an answer we could not read', code);
    return found;
  }
}

/** `YYYY-MM-DD HH:mm:ss` in Kenyan time. */
const pullDate = (at: Date) => darajaTimestamp(at).replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3 $4:$5:$6');

/** Deterministic fake used in tests and local "mock" driver mode. Never allowed in production. */
export class MockDarajaClient extends DarajaClient {
  readonly pushes: (StkPushRequest & { checkoutRequestId: string })[] = [];
  queryResults = new Map<string, StkQueryResult>();
  failNextPush: string | null = null;
  private seq = 0;

  getToken(): Promise<string> {
    return Promise.resolve('mock-token');
  }

  stkPush(_creds: DarajaCredentials, req: StkPushRequest): Promise<StkPushResponse> {
    if (this.failNextPush) {
      const msg = this.failNextPush;
      this.failNextPush = null;
      return Promise.reject(new DarajaError(msg, '400.002.02'));
    }
    const checkoutRequestId = `ws_CO_${Date.now()}_${++this.seq}`;
    this.pushes.push({ ...req, checkoutRequestId });
    return Promise.resolve({ merchantRequestId: `mr-${this.seq}`, checkoutRequestId, customerMessage: 'Success. Request accepted for processing' });
  }

  stkQuery(_c: DarajaCredentials, _s: string, checkoutRequestId: string): Promise<StkQueryResult> {
    return Promise.resolve(this.queryResults.get(checkoutRequestId) ?? { resultCode: null, resultDesc: 'The transaction is being processed' });
  }

  registerC2b(): Promise<{ description: string }> {
    return Promise.resolve({ description: 'Success' });
  }

  /** What M-Pesa would list, by short code, and an error to answer with instead. */
  readonly pullable = new Map<string, PulledTransaction[]>();
  readonly pullCalls: { shortcode: string; from: Date; to: Date; offset: number }[] = [];
  failPull: DarajaError | null = null;

  registerPull(): Promise<{ description: string }> {
    return this.failPull ? Promise.reject(this.failPull) : Promise.resolve({ description: 'Shortcode Registered Successfully' });
  }

  pullTransactions(_c: DarajaCredentials, req: { shortcode: string; from: Date; to: Date; offset: number }): Promise<PulledTransaction[]> {
    if (this.failPull) return Promise.reject(this.failPull);
    this.pullCalls.push(req);
    const all = (this.pullable.get(req.shortcode) ?? []).filter((t) => new Date(t.time) >= req.from && new Date(t.time) <= req.to);
    return Promise.resolve(all.slice(req.offset, req.offset + 100));
  }
}
