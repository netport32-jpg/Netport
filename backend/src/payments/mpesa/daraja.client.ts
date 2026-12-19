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
}

function describeAxios(err: unknown): DarajaError {
  if (err instanceof AxiosError) {
    const data = err.response?.data as { errorCode?: string; errorMessage?: string; ResponseDescription?: string } | undefined;
    return new DarajaError(data?.errorMessage ?? data?.ResponseDescription ?? err.message, data?.errorCode, err.response?.status);
  }
  return new DarajaError(err instanceof Error ? err.message : 'Daraja request failed');
}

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
}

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
}
