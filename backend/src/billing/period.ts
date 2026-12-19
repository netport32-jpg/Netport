/**
 * Package validity (MASTER_PLAN §5.2): minutes / hours / days / calendar months. Pure.
 * Months are calendar months clamped to the month's last day (31 Jan + 1 month = 28/29 Feb).
 */
export const VALIDITY_UNITS = ['minutes', 'hours', 'days', 'months'] as const;
export type ValidityUnit = (typeof VALIDITY_UNITS)[number];
export interface Validity {
  unit: ValidityUnit;
  value: number;
}

const MS: Record<Exclude<ValidityUnit, 'months'>, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

export function addValidity(from: Date, v: Validity, times = 1): Date {
  const n = v.value * times;
  if (v.unit !== 'months') return new Date(from.getTime() + n * MS[v.unit]);
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Length of one period starting at `from` (months vary). */
export const periodMs = (from: Date, v: Validity) => addValidity(from, v).getTime() - from.getTime();

/** Whole days a period roughly spans (labels, legacy `billing_cycle_days`, reports). */
export function approxDays(v: Validity): number {
  if (v.unit === 'months') return v.value * 30;
  return Math.max(1, Math.ceil((v.value * MS[v.unit]) / MS.days));
}

/** "30 days", "1 month", "3 hours". */
export function validityLabel(v: Validity): string {
  const unit = v.value === 1 ? v.unit.slice(0, -1) : v.unit;
  return `${v.value} ${unit}`;
}
