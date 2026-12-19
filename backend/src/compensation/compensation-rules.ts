import { periodMs, type Validity } from '../billing/period';
import type { CompensationGrant, OutageCreditPolicy } from '../database/schema';

const HOUR = 3_600;
const DAY = 86_400;

/** Whole seconds an outage lasted. */
export function outageSeconds(startedAt: Date, resolvedAt: Date): number {
  return Math.max(0, Math.floor((resolvedAt.getTime() - startedAt.getTime()) / 1000));
}

/** Rounded up to the next whole hour or day (a 4 h 01 m outage with unit=hour credits 5 h). */
export function roundUp(seconds: number, unit: 'hour' | 'day'): number {
  const step = unit === 'day' ? DAY : HOUR;
  return Math.max(step, Math.ceil(seconds / step) * step);
}

export interface IncidentForCredit {
  startedAt: Date;
  resolvedAt: Date | null;
  forceMajeure: boolean;
  customerImpact: boolean;
  affectedCount: number;
}

/** Why an outage does or doesn't earn the automatic credit (§8.2). Null = it qualifies. */
export function creditBlocker(policy: OutageCreditPolicy, i: IncidentForCredit): string | null {
  if (!policy.enabled) return 'Outage credits are off';
  if (!i.resolvedAt) return 'Still open';
  if (i.forceMajeure) return 'Outside the ISP’s control (force majeure)';
  if (!i.customerImpact || i.affectedCount === 0) return 'No customers affected';
  const hours = outageSeconds(i.startedAt, i.resolvedAt) / HOUR;
  if (hours < policy.minHours) return `Shorter than ${policy.minHours} h`;
  return null;
}

/** Seconds of service one grant gives, given the outage it relates to (if any). */
export function grantSeconds(grant: CompensationGrant, outage: { startedAt: Date; resolvedAt: Date | null } | null, now = new Date()): number {
  if (grant.kind !== 'time') return 0;
  if (grant.mode === 'fixed') return grant.seconds;
  if (!outage) throw new Error('"Outage length" needs an outage');
  return roundUp(outageSeconds(outage.startedAt, outage.resolvedAt ?? now), grant.unit);
}

/**
 * KES value of free time at the customer's own package rate, rounded up to the shilling
 * (the figure the approval threshold and the compliance report use).
 */
export function timeValue(seconds: number, pkg: { price: number; validity: Validity }, from = new Date()): number {
  const period = periodMs(from, pkg.validity) / 1000;
  if (seconds <= 0 || period <= 0 || pkg.price <= 0) return 0;
  return Math.ceil((pkg.price * seconds) / period);
}

/** "1 day", "5 hours", "2 days 3 hours". */
export function describeSeconds(seconds: number): string {
  const d = Math.floor(seconds / DAY);
  const h = Math.floor((seconds % DAY) / HOUR);
  const m = Math.floor((seconds % HOUR) / 60);
  const part = (n: number, u: string) => (n ? `${n} ${u}${n === 1 ? '' : 's'}` : '');
  return [part(d, 'day'), part(h, 'hour'), d ? '' : part(m, 'minute')].filter(Boolean).join(' ') || '0 minutes';
}

/** Default customer message. Plain words; no internal detail. */
export function defaultCompensationMessage(o: { isp: string; grant: CompensationGrant; seconds: number; incident: boolean }): string {
  const what = o.grant.kind === 'credit' ? `KES ${o.grant.amount} to your account` : `${describeSeconds(o.seconds)} to your package`;
  return o.incident ? `${o.isp}: sorry for the recent outage. We added ${what}.` : `${o.isp}: we added ${what}. Thank you for staying with us.`;
}
