/** The message balance is kept in whole cents of KES: no fractions, no rounding drift. */

/** Sign-in codes and password links still go out this far below zero; the next top-up repays it. */
export const AUTH_OVERDRAFT_CENTS = 2_000;
export const DEFAULT_PRICE_KES = 0.6;
const MAX_INT = 2_147_483_647;

/** Price of one SMS part in whole cents; part of a cent is dropped. */
export const priceCents = (priceKes: number): number => Math.max(0, Math.floor(Math.round(priceKes * 1e6) / 1e4));

/** A number of SMS as money at this price; part of a cent goes to the ISP, for more and for less. */
export const smsToCents = (sms: number, priceKes: number): number => Math.ceil((sms * Math.round(priceKes * 1e6)) / 1e4) + 0;

/** How many SMS parts this money pays for. */
export const centsToSms = (cents: number, price: number): number => (price > 0 ? Math.min(MAX_INT, Math.max(0, Math.floor(cents / price))) : 0);

export const kes = (cents: number): number => cents / 100;
export const kesText = (cents: number): string =>
  `${cents < 0 ? '-' : ''}KES ${(Math.abs(cents) / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface StoredBalance {
  balanceCents: number;
  balanceSegments: number;
  convertedSegments: number;
  priceKesPerSegment: number;
}

/**
 * What the server version that counts SMS added or took after the balance became money. It changes
 * only `balanceSegments`, so the difference with `convertedSegments` is exactly that, once.
 */
export function drift(b: StoredBalance): { sms: number; cents: number } {
  const sms = b.balanceSegments - b.convertedSegments;
  return { sms, cents: smsToCents(sms, b.priceKesPerSegment) };
}

/** The same balance as a number of SMS, kept for the old version. Both columns move together, so it is never counted again. */
export function mirror(cents: number, b: StoredBalance): { balanceSegments: number; convertedSegments: number } {
  const price = priceCents(b.priceKesPerSegment);
  const sms = price > 0 ? centsToSms(cents, price) : b.balanceSegments;
  return { balanceSegments: sms, convertedSegments: sms };
}

/** How near the end a balance is. The numbers are stored in `warned_stage`. */
export const STAGE = { ok: 0, low: 1, urgent: 2, empty: 3 } as const;
export type Stage = (typeof STAGE)[keyof typeof STAGE];

export interface WarningLevels {
  lowThresholdCents: number;
  urgentThresholdCents: number | null;
}

/** "Used up" starts when not even one more SMS can be paid. */
export function stageOf(cents: number, b: WarningLevels & { priceKesPerSegment: number }): Stage {
  const price = priceCents(b.priceKesPerSegment);
  if (price === 0) return STAGE.ok;
  if (cents < price) return STAGE.empty;
  if (b.urgentThresholdCents !== null && cents <= b.urgentThresholdCents) return STAGE.urgent;
  return cents <= b.lowThresholdCents ? STAGE.low : STAGE.ok;
}

/** Choices for the warning levels, in cents. */
export const MIN_LEVEL_CENTS = 1_000;
export const MAX_LEVEL_CENTS = 10_000_000;

/** The urgent level always stays below the first one. */
export const urgentBelow = (low: number, urgent: number | null): number | null => (urgent !== null && urgent >= low ? Math.floor(low / 2) : urgent);
