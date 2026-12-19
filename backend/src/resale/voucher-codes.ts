import { z } from 'zod';
import { hashToken, randomChars } from '../common/crypto';
import type { VoucherCharset, VoucherCodeStyle, VoucherValidity } from '../database/schema';

/**
 * Access-voucher codes (MASTER_PLAN §5.5, §30.2). Printed, read aloud and typed on cheap
 * phones, so the alphabets drop look-alikes (0/O, 1/I/L, S/5, 8/B: the letters go) and input is forgiving
 * about case, spaces and dashes.
 */
export const VOUCHER_ALPHABETS: Record<VoucherCharset, string> = {
  numeric: '0123456789',
  letters: 'ACDEFGHJKMNPQRTUVWXYZ',
  mixed: 'ACDEFGHJKMNPQRTUVWXYZ2345679',
};

/**
 * Shortest random part per charset: ≥ ~10^9 combinations (10^10 for digits), so with a full
 * batch of 10,000 a guess is ≤ 1 in 100,000; per-device and per-router lockouts cap guesses at
 * a few hundred a day, which keeps an expected hit years away.
 */
export const MIN_RANDOM_LENGTH: Record<VoucherCharset, number> = { numeric: 10, letters: 7, mixed: 7 };
export const PIN_LENGTH = 4;

export const codeStyleSchema = z
  .object({
    charset: z.enum(['numeric', 'letters', 'mixed']),
    length: z.number().int().min(6).max(12),
    /** Shown on the card ("KAS-"), stored without the dash. */
    prefix: z
      .string()
      .trim()
      .toUpperCase()
      .transform((s) => s.replace(/[\s-]/g, ''))
      .pipe(z.string().regex(/^[A-Z0-9]{0,4}$/, 'Prefix: up to 4 letters or digits')),
  })
  .strict()
  .refine((s) => s.length >= MIN_RANDOM_LENGTH[s.charset], {
    message: 'Too short to be safe: numeric codes need 10+ digits, letters or mixed 7+ characters',
    path: ['length'],
  });

/** What a person typed → the canonical code ("kas-7k3 m9p" → "KAS7K3M9P"). */
export function normalizeVoucherInput(raw: string): string {
  return raw.toUpperCase().replace(/[\s\-_.]/g, '');
}

/** Plausible code shape: cheap filter before any database work (and before counting a failure). */
export function looksLikeVoucher(code: string): boolean {
  return /^[A-Z0-9]{6,16}$/.test(code);
}

export function generateCode(style: VoucherCodeStyle): string {
  return style.prefix + randomChars(VOUCHER_ALPHABETS[style.charset], style.length);
}

export function generatePin(): string {
  return randomChars(VOUCHER_ALPHABETS.numeric, PIN_LENGTH);
}

/** Lookup key: keyed (not brute-forceable from a DB dump) and tenant-bound. */
export function voucherHash(tenantId: string, code: string): string {
  return hashToken(`access-voucher:${tenantId}:${code}`);
}

/** "KAS7K3M9P" with prefix "KAS" → "KAS-7K3-M9P": groups of 3–4 are easier to read and type. */
export function formatCode(code: string, prefix = ''): string {
  const body = code.slice(prefix.length);
  const size = body.length % 4 === 0 ? 4 : 3;
  const groups = body.match(new RegExp(`.{1,${size}}`, 'g')) ?? [body];
  return [prefix, ...groups].filter(Boolean).join('-');
}

export interface VoucherTerms {
  validity: VoucherValidity;
  windowStart: Date | null;
  windowEnd: Date | null;
  /** YYYY-MM-DD, last day of first use (inclusive, tenant timezone). */
  useBy: string | null;
}

export type VoucherState = { status: 'unused' | 'sold' | 'active' | 'expired' | 'void'; firstUsedAt: Date | null; expiresAt: Date | null };

export type VoucherCheck = { ok: true; expiresAt: Date; firstUse: boolean } | { ok: false; reason: 'void' | 'expired' | 'not_yet' | 'use_by_passed'; message: string };

/** End of a calendar day in `tz` (the instant the next day starts). */
export function endOfDay(day: string, tz: string): Date {
  // Midnight UTC of the next day, shifted by the zone's offset at that time.
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(next);
  const off = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(off);
  const minutes = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
  return new Date(next.getTime() - minutes * 60_000);
}

/**
 * Whether a voucher can be used now, and until when. `addValidity` gives the package's
 * period from a start time (first use); fixed windows end when the window ends.
 */
export function checkVoucher(v: VoucherState, terms: VoucherTerms, addValidity: (from: Date) => Date, now: Date, tz: string): VoucherCheck {
  if (v.status === 'void') return { ok: false, reason: 'void', message: 'This voucher has been cancelled.' };
  if (v.status === 'expired' || (v.expiresAt && v.expiresAt <= now)) return { ok: false, reason: 'expired', message: 'This voucher has been used up.' };
  if (v.firstUsedAt && v.expiresAt) return { ok: true, expiresAt: v.expiresAt, firstUse: false };

  if (terms.validity === 'fixed_window') {
    if (terms.windowStart && now < terms.windowStart) return { ok: false, reason: 'not_yet', message: 'This voucher is not valid yet.' };
    if (!terms.windowEnd || terms.windowEnd <= now) return { ok: false, reason: 'expired', message: 'This voucher has expired.' };
    return { ok: true, expiresAt: terms.windowEnd, firstUse: true };
  }
  if (terms.validity === 'use_by' && terms.useBy && endOfDay(terms.useBy, tz) <= now) {
    return { ok: false, reason: 'use_by_passed', message: 'This voucher had to be used by ' + terms.useBy + '.' };
  }
  return { ok: true, expiresAt: addValidity(now), firstUse: true };
}
