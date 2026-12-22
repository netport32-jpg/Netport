/**
 * Extra credit for bigger top-ups. Mirrors backend/src/platform/platform-payments.service.ts
 * (the server's figure is what gets credited; this only shows it before paying).
 */
const SMS_BONUS: readonly [number, number][] = [[10_000, 0.1], [5_000, 0.06], [1_000, 0.03]];
const AI_BONUS: readonly [number, number][] = [[10_000, 0.08], [5_000, 0.05], [2_000, 0.02]];

const rate = (table: readonly [number, number][], kes: number) => table.find(([min]) => kes >= min)?.[1] ?? 0;

export function smsForKes(kes: number, pricePerSms: number) {
  const base = Math.floor(kes / Math.max(0.01, pricePerSms) + 1e-9);
  const bonus = Math.floor(base * rate(SMS_BONUS, kes));
  return { base, bonus, total: base + bonus, bonusPct: Math.round(rate(SMS_BONUS, kes) * 100) };
}

/** Assistant credit is shown in shillings (1 credit = KES 0.01). */
export function aiCreditForKes(kes: number) {
  const bonusKes = Math.floor(kes * 100 * rate(AI_BONUS, kes)) / 100;
  return { worthKes: kes + bonusKes, bonusKes, bonusPct: Math.round(rate(AI_BONUS, kes) * 100) };
}

export const BONUS_STEPS = { sms: SMS_BONUS, ai: AI_BONUS };
