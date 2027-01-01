import { nairobiMidnight } from './saas-billing.rules';

/** Calendar months as "2027-01" in Nairobi (UTC+3 all year). */
export const monthOf = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 7);
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** What one ISP was billed for the month its billing period started in. */
export interface MonthlyBill {
  tenantId: string;
  month: string;
  kes: number;
}

export interface Movement {
  month: string;
  startKes: number;
  /** Billed now and not the month before: a new ISP, or one that came back. */
  newKes: number;
  grownKes: number;
  shrunkKes: number;
  lostKes: number;
  endKes: number;
  newIsps: number;
  lostIsps: number;
  paying: number;
  /** Every ISP's bill for this month has been made. Until then a missing bill is not a lost ISP. */
  complete: boolean;
}

/**
 * ISPs are billed from the day they joined, after the month is over. A period that starts on the
 * last day of a month ends a month later, so a month is complete once the one after it is over too.
 */
export const lastCompleteMonth = (now: Date) => addMonths(monthOf(now), -2);

/** Start + new + grown - shrunk - lost = end, for every complete month, to the shilling. */
export function movements(bills: MonthlyBill[], now: Date, count = 12): Movement[] {
  if (!bills.length) return [];
  const byMonth = new Map<string, Map<string, number>>();
  for (const b of bills) {
    const m = byMonth.get(b.month) ?? new Map<string, number>();
    m.set(b.tenantId, (m.get(b.tenantId) ?? 0) + b.kes);
    byMonth.set(b.month, m);
  }
  const complete = lastCompleteMonth(now);
  const months = [...byMonth.keys()].sort();
  const last = months[months.length - 1];
  const from = [months[0], addMonths(last, 1 - count)].sort()[1];
  const out: Movement[] = [];
  for (let month = from; month <= last; month = addMonths(month, 1)) {
    const before = byMonth.get(addMonths(month, -1)) ?? new Map<string, number>();
    const now = byMonth.get(month) ?? new Map<string, number>();
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    const r: Movement = { month, startKes: sum(before), newKes: 0, grownKes: 0, shrunkKes: 0, lostKes: 0, endKes: sum(now), newIsps: 0, lostIsps: 0, paying: [...now.values()].filter((v) => v > 0).length, complete: month <= complete };
    for (const id of new Set([...before.keys(), ...now.keys()])) {
      const was = before.get(id) ?? 0;
      const is = now.get(id) ?? 0;
      if (!was && is) {
        r.newKes += is;
        r.newIsps++;
      } else if (was && !is) {
        r.lostKes += was;
        r.lostIsps++;
      } else if (is > was) r.grownKes += is - was;
      else r.shrunkKes += was - is;
    }
    out.push(r);
  }
  return out;
}

export type AgeKey = 'not_due' | '1_7' | '8_30' | '31_60' | 'over_60';
export const AGE_KEYS: readonly AgeKey[] = ['not_due', '1_7', '8_30', '31_60', 'over_60'];
/** Whole days late, by Nairobi dates: a bill due today is not late. */
export const daysLate = (due: Date, now: Date) => Math.max(0, Math.round((nairobiMidnight(now).getTime() - nairobiMidnight(due).getTime()) / 86_400_000));
export function ageKey(days: number): AgeKey {
  if (days <= 0) return 'not_due';
  if (days <= 7) return '1_7';
  if (days <= 30) return '8_30';
  return days <= 60 ? '31_60' : 'over_60';
}

export type TrialStep = 'signed_up' | 'router' | 'customer' | 'payment' | 'paid_netport';
export const TRIAL_STEPS: readonly TrialStep[] = ['signed_up', 'router', 'customer', 'payment', 'paid_netport'];
/** The steps in order: how far this ISP got, and the first one it has not done (null = all done). */
export function trialProgress(done: Record<Exclude<TrialStep, 'signed_up'>, boolean>): { reached: number; next: TrialStep | null } {
  const i = TRIAL_STEPS.findIndex((s) => s !== 'signed_up' && !done[s]);
  return i < 0 ? { reached: TRIAL_STEPS.length, next: null } : { reached: i, next: TRIAL_STEPS[i] };
}

/** Fewer active customers than a month ago. Small ISPs swing too much to say anything. */
export function falling(now: number, before: number | null): number | null {
  if (before === null || before < 10) return null;
  const pct = Math.round(((now - before) / before) * 100);
  return now <= before * 0.9 ? pct : null;
}
