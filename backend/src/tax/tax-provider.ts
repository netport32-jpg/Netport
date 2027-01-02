import axios, { AxiosError, type AxiosInstance } from 'axios';
import { scrubText } from '../common/scrub';
import type { TaxCode } from '../database/schema';

export interface TaxKey {
  environment: 'practice' | 'test' | 'live';
  /** The provider's key, or the run id in practice. */
  key: string;
}

/** One document, ready to send. Amounts are in cents and include tax. */
export interface TaxSale {
  number: string;
  kind: 'invoice' | 'credit_note';
  /** YYYY-MM-DD in Kenya. */
  saleDate: string;
  payCode: string;
  buyer: { name: string | null; pin: string } | null;
  line: { key: string; name: string; classCode: string; taxCode: TaxCode };
  priceCents: number;
  discountCents: number;
  amountCents: number;
  taxCents: number;
  callbackUrl: string | null;
  /** Credit notes: the provider's id of the invoice, and whether all of it goes back. */
  original: { providerId: string; whole: boolean } | null;
}

export interface TaxAnswer {
  state: 'sent' | 'accepted' | 'refused';
  providerId: string;
  problem?: string;
  kra?: { number: string | null; serial: string | null; signature: string | null; internal: string | null; url: string | null };
  /** What the provider says the document is worth, tax included. */
  amountCents?: number;
}

export interface TaxListed {
  number: string;
  providerId: string;
  amountCents: number | null;
}

/** No answer, or "try later". When `unsure`, the document may have arrived all the same. */
export class TaxProviderDown extends Error {
  constructor(
    message: string,
    readonly unsure: boolean,
  ) {
    super(message);
  }
}
/** The key was refused: nothing of this seller can go out until it is replaced. */
export class TaxKeyRefused extends Error {}
/** This document was refused, with the reason in words. */
export class TaxDocumentRefused extends Error {}
/** The number exists at the provider already. */
export class TaxNumberTaken extends Error {}

/** One KRA-approved provider. Another can take its place without changing the rest. */
export abstract class TaxProvider {
  abstract readonly name: string;
  /** Reads the business behind the key. */
  abstract check(k: TaxKey): Promise<{ pin: string; name: string }>;
  abstract send(k: TaxKey, s: TaxSale, now: Date): Promise<TaxAnswer>;
  abstract get(k: TaxKey, providerId: string, now: Date): Promise<TaxAnswer>;
  /** A document by our number, made on or after `since`. One that KRA refused is returned only when there is no other. */
  abstract find(k: TaxKey, number: string, kind: TaxSale['kind'], since: string, now: Date): Promise<TaxAnswer | null>;
  /** Invoices and credit notes made between two days. Null when there are too many to read. */
  abstract list(k: TaxKey, from: string, to: string): Promise<TaxListed[] | null>;
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
const cents = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.abs(v) * 100) : 0);
const shillings = (c: number) => c / 100;

/** KRA's test system. A real invoice never links there, and a test one never links anywhere else. */
export const isTestUrl = (url: string | null | undefined): boolean | null => {
  if (!url) return null;
  try {
    return /(^|[.-])(sbx|sandbox|test)([.-]|$)/i.test(new URL(url).hostname);
  } catch {
    return null;
  }
};
/** Only links to KRA are shown to people. */
export const kraUrl = (v: unknown): string | null => {
  const url = str(v);
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)kra\.go\.ke$/i.test(u.hostname) ? url.slice(0, 1000) : null;
  } catch {
    return null;
  }
};

const PAGE = 20; // the most DigiTax gives
const MAX_PAGES = 250;

/** DigiTax (Namiri Technology), from its public API documentation, version 2. */
export class DigiTaxProvider extends TaxProvider {
  readonly name = 'DigiTax';
  private readonly http: AxiosInstance;

  constructor(baseURL = 'https://api.digitax.tech/ke/v2') {
    super();
    this.http = axios.create({ baseURL, timeout: 20_000, maxRedirects: 0, maxContentLength: 5_000_000 });
  }

  private async call<T>(k: TaxKey, method: 'get' | 'post', url: string, data?: unknown, params?: Json): Promise<T> {
    try {
      const r = await this.http.request<T>({ method, url, data, params, headers: { 'X-API-Key': k.key } });
      return r.data;
    } catch (err) {
      const e = err as AxiosError<{ message?: unknown; code?: unknown }>;
      const status = e.response?.status;
      // Without an answer nobody knows whether a document arrived.
      if (!status) throw new TaxProviderDown('The provider did not answer', method === 'post' && e.code !== 'ECONNREFUSED' && e.code !== 'ENOTFOUND');
      if (status === 401 || status === 403) throw new TaxKeyRefused('The provider refused the key');
      if (status === 409) throw new TaxNumberTaken('This number exists at the provider');
      if (status === 429 || status >= 500) throw new TaxProviderDown(`The provider answered ${status}`, status >= 500 && method === 'post');
      const said = str(e.response?.data?.message);
      throw new TaxDocumentRefused(said ? scrubText(said).slice(0, 300) : `The provider answered ${status}`);
    }
  }

  async check(k: TaxKey) {
    const b = await this.call<Json>(k, 'get', '/etims-info');
    return { pin: (str(b.tax_pin) ?? '').toUpperCase(), name: str(b.branch_office_name) ?? 'Your business' };
  }

  private answer(b: Json): TaxAnswer {
    const id = str(b.id) ?? str(b.digitax_id);
    if (!id) throw new TaxProviderDown('The provider answered without an id', true);
    const status = (str(b.status) ?? str(b.queue_status) ?? '').toLowerCase();
    if (status === 'failed') {
      const why = str(b.kra_response_message);
      return { state: 'refused', providerId: id, problem: why ? `KRA said: ${scrubText(why).slice(0, 300)}` : 'KRA refused it without a reason. Ask the provider.' };
    }
    const signature = str(b.receipt_signature);
    // "Submitted" is done at KRA but without its data: keep asking.
    if (status !== 'completed' || !signature) return { state: 'sent', providerId: id };
    const t = (b.sales_tax_summary ?? {}) as Json;
    const sum = ['a', 'b', 'c', 'd', 'e'].reduce((n, x) => n + cents(t[`taxable_amount_${x}`]) + cents(t[`tax_amount_${x}`]), 0);
    return {
      state: 'accepted',
      providerId: id,
      kra: { number: str(b.invoice_number) ?? str(b.receipt_number), serial: str(b.serial_number), signature, internal: str(b.internal_data), url: kraUrl(b.etims_url) },
      ...(sum ? { amountCents: sum } : {}),
    };
  }

  async send(k: TaxKey, s: TaxSale) {
    const common = { trader_invoice_number: s.number, ...(s.callbackUrl ? { callback_url: s.callbackUrl } : {}) };
    if (s.kind === 'credit_note') {
      const note = { ...common, return_date: s.saleDate, sale_id: s.original!.providerId, credit_note_reason: '06' };
      if (s.original!.whole) return this.answer(await this.call<Json>(k, 'post', '/credit-notes/express', note));
      // A part of it: the line must be named the way the provider named it on the invoice.
      const sale = await this.call<Json>(k, 'get', `/sales/${encodeURIComponent(s.original!.providerId)}`);
      const [item] = (Array.isArray(sale.item_list) ? sale.item_list : []) as Json[];
      if (!item || !str(item.item_id)) throw new TaxDocumentRefused('The provider does not show the line of the first invoice');
      const amount = shillings(s.amountCents);
      return this.answer(
        await this.call<Json>(k, 'post', '/credit-notes', { ...note, items: [{ id: str(item.item_id), ...(str(item.id) ? { sale_item_id: str(item.id) } : {}), quantity: 1, unit_price: amount, total_amount: amount, item_description: s.line.name }] }),
      );
    }
    const code = `NP-${s.line.key}`.slice(0, 60);
    return this.answer(
      await this.call<Json>(k, 'post', '/sales-with-items', {
        ...common,
        sale_date: s.saleDate,
        payment_type_code: s.payCode,
        invoice_status_code: '02',
        // The provider drops a name without a PIN, so it is not sent at all.
        ...(s.buyer ? { customer_tin: s.buyer.pin, ...(s.buyer.name ? { customer_name: s.buyer.name } : {}) } : {}),
        items: [
          {
            id: code,
            item_bar_code: code,
            item_name: s.line.name,
            item_class_code: s.line.classCode,
            item_tax_type_code: s.line.taxCode,
            is_stockable: false,
            quantity: 1,
            unit_price: shillings(s.priceCents),
            total_amount: shillings(s.priceCents),
            discount_amount: shillings(s.discountCents),
            discount_rate: s.discountCents ? Number((s.discountCents / s.priceCents).toFixed(6)) : 0,
            taxable_amount: shillings(s.amountCents - s.taxCents),
            tax_amount: shillings(s.taxCents),
            item_description: s.line.name,
          },
        ],
      }),
    );
  }

  async get(k: TaxKey, providerId: string) {
    return this.answer(await this.call<Json>(k, 'get', `/sales/${encodeURIComponent(providerId)}`));
  }

  private async pages(k: TaxKey, url: string, params: Json, each: (row: Json) => boolean | void): Promise<boolean> {
    let after: string | null = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r: { data?: unknown; pagination?: { next?: unknown } } = await this.call(k, 'get', url, undefined, { ...params, page_size: PAGE, ...(after ? { after } : {}) });
      const rows = (Array.isArray(r.data) ? r.data : []) as Json[];
      for (const row of rows) if (each(row)) return true;
      const next = str(r.pagination?.next);
      if (!next || next === after || !rows.length) return true;
      after = next;
    }
    return false;
  }

  async find(k: TaxKey, number: string, kind: TaxSale['kind'], since: string) {
    let hit: Json | null = null;
    const whole = await this.pages(k, kind === 'invoice' ? '/sales' : '/credit-notes', kind === 'invoice' ? { start_date: since } : {}, (row) => {
      if (str(row.trader_invoice_number) !== number) return false;
      hit = row;
      // The number may be used again after a refusal: look on for the one that counts.
      return (str(row.status) ?? '').toLowerCase() !== 'failed';
    });
    if (hit) return this.answer(hit);
    if (!whole) throw new TaxProviderDown('The provider has too many documents to look through', true);
    return null;
  }

  async list(k: TaxKey, from: string, to: string) {
    const out = new Map<string, TaxListed>();
    const whole = await this.pages(k, '/sales', { start_date: from, end_date: to }, (row) => {
      const number = str(row.trader_invoice_number);
      const id = str(row.id);
      if (!number || !id || (str(row.status) ?? '').toLowerCase() === 'failed') return;
      const a = this.answer(row);
      out.set(number, { number, providerId: id, amountCents: a.amountCents ?? null });
    });
    return whole ? [...out.values()] : null;
  }
}
