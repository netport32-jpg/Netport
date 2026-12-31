import { randomUUID } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { env } from '../../config/env';

export class PaystackError extends Error {}

export interface PaystackCharge {
  secretKey: string;
  /** KES, whole shillings (converted to cents here). */
  amount: number;
  /** E.164 without "+", e.g. 254712345678. */
  phone: string;
  email: string;
  reference: string;
  metadata: Record<string, string>;
}

/** Hosted checkout (card, M-Pesa, bank) for NetPort's own invoices. */
export interface PaystackCheckout {
  secretKey: string;
  /** KES, whole shillings. */
  amount: number;
  email: string;
  reference: string;
  callbackUrl: string;
  metadata: Record<string, string>;
}

/** Normalised view of a Paystack transaction (charge.success data / verify response). */
export interface PaystackTransaction {
  reference: string;
  /** success | failed | abandoned | pending | ongoing | reversed (others possible). */
  status: string;
  /** KES, exact (may have cents). */
  amount: number;
  currency: string;
  id: string;
  paidAt: Date | null;
  phone: string | null;
  message: string | null;
}

/** Untrusted JSON: only strings and finite numbers are read; anything else becomes ''. */
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function toTransaction(d: Record<string, unknown>): PaystackTransaction {
  const paidAt = str(d.paid_at) || str(d.paidAt);
  const at = paidAt ? new Date(paidAt) : null;
  return {
    reference: str(d.reference),
    status: str(d.status),
    amount: Math.round(Number(str(d.amount) || 0)) / 100,
    currency: str(d.currency),
    id: str(d.id),
    paidAt: at && !Number.isNaN(at.getTime()) ? at : null,
    phone: str(obj(d.authorization).mobile_money_number) || str(obj(d.customer).phone) || null,
    message: str(d.gateway_response) || str(d.message) || null,
  };
}

/** Paystack API (Charge + Verify). Money settles to the ISP's own Paystack merchant account. */
export abstract class PaystackClient {
  abstract chargeMpesa(c: PaystackCharge): Promise<{ status: string; displayText: string | null }>;
  abstract verify(secretKey: string, reference: string): Promise<PaystackTransaction>;
  /** Starts a hosted checkout and returns the page to send the payer to. */
  abstract initialize(c: PaystackCheckout): Promise<{ authorizationUrl: string; reference: string }>;
  /** Throws PaystackError when the key is wrong or Paystack is unreachable. */
  abstract checkKey(secretKey: string): Promise<void>;
}

function describe(err: unknown): PaystackError {
  if (err instanceof AxiosError) {
    const msg = (err.response?.data as { message?: string } | undefined)?.message ?? err.message;
    return new PaystackError(err.response?.status === 401 ? 'Paystack rejected the secret key' : msg);
  }
  return new PaystackError((err as Error).message ?? 'Paystack request failed');
}

export class HttpPaystackClient extends PaystackClient {
  private readonly http = axios.create({ baseURL: env.PAYSTACK_API_URL, timeout: 15_000 });

  async chargeMpesa(c: PaystackCharge) {
    try {
      const res = await this.http.post(
        '/charge',
        {
          email: c.email,
          amount: Math.round(c.amount * 100),
          currency: 'KES',
          reference: c.reference,
          metadata: c.metadata,
          mobile_money: { phone: `+${c.phone}`, provider: 'mpesa' },
        },
        { headers: { Authorization: `Bearer ${c.secretKey}` } },
      );
      const data = (res.data?.data ?? {}) as { status?: string; display_text?: string };
      if (data.status === 'failed') throw new PaystackError(res.data?.message ?? 'Charge failed');
      return { status: data.status ?? 'pay_offline', displayText: data.display_text ?? null };
    } catch (err) {
      throw err instanceof PaystackError ? err : describe(err);
    }
  }

  async initialize(c: PaystackCheckout) {
    try {
      const res = await this.http.post(
        '/transaction/initialize',
        {
          email: c.email,
          amount: Math.round(c.amount * 100),
          currency: 'KES',
          reference: c.reference,
          callback_url: c.callbackUrl,
          metadata: c.metadata,
          channels: ['card', 'mobile_money', 'bank_transfer', 'apple_pay'],
        },
        { headers: { Authorization: `Bearer ${c.secretKey}` } },
      );
      const data = (res.data?.data ?? {}) as { authorization_url?: unknown; reference?: unknown };
      const url = str(data.authorization_url);
      if (!/^https:\/\/[a-z0-9.-]*paystack\.(co|com)\//i.test(url)) throw new PaystackError('Paystack did not return a checkout page');
      return { authorizationUrl: url, reference: str(data.reference) || c.reference };
    } catch (err) {
      throw err instanceof PaystackError ? err : describe(err);
    }
  }

  async checkKey(secretKey: string) {
    try {
      await this.http.get('/transaction', { params: { perPage: 1 }, headers: { Authorization: `Bearer ${secretKey}` } });
    } catch (err) {
      throw describe(err);
    }
  }

  async verify(secretKey: string, reference: string) {
    try {
      const res = await this.http.get(`/transaction/verify/${encodeURIComponent(reference)}`, { headers: { Authorization: `Bearer ${secretKey}` } });
      return toTransaction((res.data?.data ?? {}) as Record<string, unknown>);
    } catch (err) {
      throw describe(err);
    }
  }
}

/** Test/dev double: records charges; verify answers from `results`. */
export class MockPaystackClient extends PaystackClient {
  readonly charges: PaystackCharge[] = [];
  readonly checkouts: PaystackCheckout[] = [];
  readonly results = new Map<string, Partial<PaystackTransaction>>();
  failNextCharge: string | null = null;

  chargeMpesa(c: PaystackCharge) {
    if (this.failNextCharge) {
      const m = this.failNextCharge;
      this.failNextCharge = null;
      return Promise.reject(new PaystackError(m));
    }
    this.charges.push(c);
    return Promise.resolve({ status: 'pay_offline', displayText: 'Please complete authorization process on your mobile phone' });
  }

  initialize(c: PaystackCheckout) {
    this.checkouts.push(c);
    return Promise.resolve({ authorizationUrl: `https://checkout.paystack.com/mock-${c.reference}`, reference: c.reference });
  }

  checkKey(secretKey: string) {
    return secretKey.includes('bad') ? Promise.reject(new PaystackError('Paystack rejected the secret key')) : Promise.resolve();
  }

  verify(_secretKey: string, reference: string) {
    const r = this.results.get(reference);
    return Promise.resolve({
      reference,
      status: 'ongoing',
      amount: 0,
      currency: 'KES',
      id: randomUUID(),
      paidAt: null,
      phone: null,
      message: null,
      ...r,
    });
  }
}
