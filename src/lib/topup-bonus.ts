/**
 * Extra credit for bigger top-ups. Mirrors backend/src/platform/platform-payments.service.ts
 * (the server's figure is what gets credited; this only shows it before paying).
 */
const SMS_BONUS: readonly [number, number][] = [[10_000, 0.1], [5_000, 0.06], [1_000, 0.03]];
const AI_BONUS: readonly [number, number][] = [[10_000, 0.08], [5_000, 0.05], [2_000, 0.02]];

const rate = (table: readonly [number, number][], kes: number) => table.find(([min]) => kes >= min)?.[1] ?? 0;

/** What a top-up adds to the message balance, and about how many SMS that pays for. */
export function smsTopUp(kes: number, pricePerSms: number) {
  const bonusPct = Math.round(rate(SMS_BONUS, kes) * 100);
  const cents = kes * (100 + bonusPct);
  return { creditKes: cents / 100, bonusKes: (kes * bonusPct) / 100, bonusPct, messages: Math.floor(cents / Math.max(1, Math.floor(pricePerSms * 100 + 1e-6))) };
}

/** Assistant credit is shown in shillings (1 credit = KES 0.01). */
export function aiCreditForKes(kes: number) {
  const bonusKes = Math.floor(kes * 100 * rate(AI_BONUS, kes)) / 100;
  return { worthKes: kes + bonusKes, bonusKes, bonusPct: Math.round(rate(AI_BONUS, kes) * 100) };
}

export const BONUS_STEPS = { sms: SMS_BONUS, ai: AI_BONUS };
