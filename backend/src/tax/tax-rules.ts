import type { PaymentProvider, TaxCode, TaxStage, TaxStep } from '../database/schema';

/** KRA's tax codes and the percentage of VAT inside a price that includes it. */
export const TAX_RATES: Record<TaxCode, number> = { A: 0, B: 16, C: 0, D: 0, E: 8 };
export const TAX_CODE_NAMES: Record<TaxCode, string> = {
  A: 'Exempt from VAT',
  B: 'VAT 16%',
  C: 'Zero-rated (VAT 0%)',
  D: 'Not for VAT (seller not registered)',
  E: 'VAT 8%',
};

/** VAT inside an amount the customer paid, in cents. */
export const taxInside = (amountCents: number, code: TaxCode): number => Math.round((amountCents * TAX_RATES[code]) / (100 + TAX_RATES[code]));

export const KRA_PIN = /^[AP]\d{9}[A-Z]$/;
export const cleanPin = (v: string) => v.replace(/\s+/g, '').toUpperCase();

/** KRA's groups of goods and services (from the provider's table). The seller's accountant may pick another. */
export const CLASS_CODES = { internet: '83110000', software: '81110000', messages: '81161600' } as const;

const DAY_MS = 86_400_000;
const KENYA_MS = 3 * 3_600_000;
/** The calendar day in Kenya (UTC+3, no summer time). */
export const kenyaDay = (d: Date): string => new Date(d.getTime() + KENYA_MS).toISOString().slice(0, 10);
/** When a day starts in Kenya. */
export const kenyaMidnight = (day: string): Date => new Date(Date.parse(`${day}T00:00:00Z`) - KENYA_MS);
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

const RETRY_MINUTES = [1, 2, 5, 10, 20, 40, 60];
/** Wait longer after each failure, up to an hour, and never give up: the law still wants the invoice. */
export const retryAfter = (tries: number): number => RETRY_MINUTES[Math.min(Math.max(tries, 1), RETRY_MINUTES.length) - 1] * 60_000;
/** KRA usually answers in seconds; ask often at first. */
export const askAgainAfter = (sinceSentMs: number): number => (sinceSentMs < 10 * 60_000 ? 60_000 : sinceSentMs < 3_600_000 ? 5 * 60_000 : 30 * 60_000);

/** KRA's codes for how it was paid. */
export function payCode(provider: PaymentProvider | 'manual'): string {
  if (provider === 'mpesa') return '06';
  if (provider === 'bank') return '07';
  if (provider === 'manual') return '01';
  // Hosted checkouts take cards and mobile money and do not always say which.
  if (provider === 'stripe' || provider === 'paypal') return '05';
  return '07';
}

export const STAGE_ORDER: Record<TaxStage, number> = { hidden: 0, practice: 1, netport: 2, chosen: 3, all: 4 };
export const STAGE_NAMES: Record<TaxStage, string> = { hidden: 'Hidden', practice: 'Practice', netport: 'NetPort only', chosen: 'Chosen ISPs', all: 'All ISPs' };

/** What a person confirms, by the stage it opens. */
export const PROOFS = {
  accountant_rules: { stage: 'netport', label: 'The accountant approved the tax rules for each case' },
  provider_written: { stage: 'chosen', label: 'The provider confirmed in writing that one platform may serve many ISPs' },
  kra_answer: { stage: 'chosen', label: 'It is clear in writing whether NetPort needs its own KRA approval' },
  isp_accountant: { stage: 'all', label: "The first ISP's accountant agrees with its invoices" },
} as const satisfies Record<string, { stage: TaxStage; label: string }>;
export type ProofKey = keyof typeof PROOFS;
export const PROOF_KEYS = Object.keys(PROOFS) as ProofKey[];

export const TAX_STEPS: readonly TaxStep[] = ['agreement', 'kra_signup', 'accountant'];

/** Full days without an unexplained difference that a later stage asks for. */
export const CLEAN_DAYS = 30;
export const FIRST_WEEK_MS = 7 * DAY_MS;
export const PRACTICE_PAYMENTS = 200;

/** The document's number: short, fixed for good, and unlike the numbers of another system of the same business. */
export const docNumber = (prefix: string, n: number, kind: 'invoice' | 'credit_note') => `${prefix}-${kind === 'invoice' ? 'I' : 'C'}${String(n).padStart(6, '0')}`;
