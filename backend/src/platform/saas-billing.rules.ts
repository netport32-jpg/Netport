import type { platformInvoices, platformPlans, tenants, PlatformBillingModel } from '../database/schema';

type TenantRow = typeof tenants.$inferSelect;
type InvoiceRow = typeof platformInvoices.$inferSelect;
type PlanRow = typeof platformPlans.$inferSelect;

export function toPlatformPlanDto(p: PlanRow) {
  return {
    id: p.id,
    name: p.name,
    pricePerMonth: p.priceKes,
    billingModel: p.billingModel,
    percentBps: p.percentBps,
    minimumKes: p.minimumKes,
    volumeFrom: p.volumeFrom,
    volumeRateKes: p.volumeRateKes,
    currency: 'KES' as const,
    customerCap: p.customerCap,
    routerLimit: p.routerLimit,
    staffLimit: p.staffLimit,
    siteLimit: p.siteLimit,
    featureKeys: p.featureKeys,
    includedSmsSegments: p.includedSmsSegments ?? 0,
    features: p.features,
    deployment: p.deployment,
    isActive: p.isActive,
  };
}

export function toPlatformInvoiceDto(i: InvoiceRow, tenantName: string) {
  return {
    id: i.id,
    tenantId: i.tenantId,
    tenantName,
    number: i.number,
    amountKes: i.amountKes,
    currency: 'KES' as const,
    status: i.status,
    billingModel: i.billingModel ?? undefined,
    billingBasis: i.billingBasis ?? undefined,
    issuedAt: i.issuedAt.toISOString(),
    dueAt: i.dueAt.toISOString(),
    paidAt: i.paidAt?.toISOString(),
    method: i.method ?? undefined,
    reference: i.reference ?? undefined,
    notes: i.notes ?? undefined,
  };
}

export function resolveTenantBilling(tenant: TenantRow, plan: PlanRow | undefined, now = new Date()) {
  // A deal with an end date: from that day the plan's standard price applies again.
  const ended = !!tenant.billingOverrideUntil && tenant.billingOverrideUntil <= now;
  const o = ended
    ? { model: null, rate: null, percent: null }
    : { model: tenant.billingModelOverride, rate: tenant.billingRateKesOverride, percent: tenant.billingPercentBpsOverride };
  const model: PlatformBillingModel = o.model ?? plan?.billingModel ?? 'flat_monthly';
  const rateKes = o.rate ?? plan?.priceKes ?? 0;
  const percentBps = o.percent ?? plan?.percentBps ?? 0;
  const overrideActive = !!(o.model || o.rate != null || o.percent != null);
  // An agreed rate is the whole rate: the catalogue's volume price no longer applies to it.
  const volume = o.rate == null && plan?.volumeFrom != null && plan.volumeRateKes != null ? { from: plan.volumeFrom, rateKes: plan.volumeRateKes } : null;
  const minimumKes = model === 'active_plus_hotspot' ? (plan?.minimumKes ?? 0) : 0;
  return { model, rateKes, percentBps, minimumKes, volume, overrideActive };
}

/** Whole-KES SaaS fee. Percent fees are invoiced separately — never skimmed from M-Pesa. */
export function computePlatformFeeKes(input: {
  model: PlatformBillingModel;
  rateKes: number;
  percentBps: number;
  activeSubscribers: number;
  collectionsKes: number;
  /** active_plus_hotspot only. */
  homeSubscribers?: number;
  hotspotKes?: number;
  minimumKes?: number;
  volume?: { from: number; rateKes: number } | null;
  /** Part of the month being billed (0–1). Scales the monthly minimum and flat fees. */
  share?: number;
}): number {
  const share = input.share ?? 1;
  if (input.model === 'active_plus_hotspot') {
    const home = Math.max(0, input.homeSubscribers ?? 0);
    const atVolume = input.volume ? Math.max(0, home - input.volume.from) : 0;
    const usage =
      (home - atVolume) * Math.max(0, input.rateKes) +
      atVolume * (input.volume?.rateKes ?? 0) +
      (Math.max(0, input.hotspotKes ?? 0) * Math.max(0, input.percentBps)) / 10_000;
    return Math.round(Math.max(usage, (input.minimumKes ?? 0) * share));
  }
  if (input.model === 'flat_monthly') return Math.max(0, Math.round(input.rateKes * share));
  if (input.model === 'per_active_subscriber') {
    return Math.max(0, Math.round(input.rateKes * Math.max(0, input.activeSubscribers)));
  }
  return Math.max(0, Math.round((input.collectionsKes * Math.max(0, input.percentBps)) / 10_000));
}

const NAIROBI_OFFSET_MS = 3 * 3_600_000;

/** Kenya keeps UTC+3 all year, so local calendar maths is a fixed shift. */
const nairobi = (d: Date) => new Date(d.getTime() + NAIROBI_OFFSET_MS);
export const nairobiYear = (d: Date) => nairobi(d).getUTCFullYear();

/** Midnight in Nairobi at the start of that day (21:00 UTC the day before). */
export const nairobiMidnight = (d: Date): Date => {
  const n = nairobi(d);
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - NAIROBI_OFFSET_MS);
};

/** The same day `months` later in Nairobi; the 31st becomes the last day of a shorter month. */
function plusMonths(start: Date, months: number): Date {
  const n = nairobi(start);
  const lastDay = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + months, Math.min(n.getUTCDate(), lastDay)) - NAIROBI_OFFSET_MS);
}

export interface BillingPeriod {
  start: Date;
  /** Exclusive: the bill is made at this instant. */
  end: Date;
  /** "2027-01-15 to 2027-02-14": what an invoice is stored under. */
  label: string;
  /** "15 Jan to 14 Feb 2027": what people read. */
  name: string;
}

function periodNumber(anchor: Date, k: number): BillingPeriod {
  // Always counted from the anchor, so 31 Jan → 28 Feb → 31 Mar doesn't drift.
  const start = plusMonths(anchor, k);
  const end = plusMonths(anchor, k + 1);
  const last = new Date(end.getTime() - 1);
  const iso = (d: Date) => nairobi(d).toISOString().slice(0, 10);
  const say = (d: Date, year: boolean) => d.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
  return { start, end, label: `${iso(start)} to ${iso(last)}`, name: `${say(start, nairobi(start).getUTCFullYear() !== nairobi(last).getUTCFullYear())} to ${say(last, true)}` };
}

/**
 * An ISP's own billing months. They start the day its free trial ends: joins 1 Jan, free until
 * 15 Jan, first bill 15 Feb for the month just used, then every month on that day.
 */
export function billingPeriods(t: Pick<TenantRow, 'trialEndsAt' | 'createdAt'>, now = new Date()): { current: BillingPeriod; completed: BillingPeriod | null } {
  const anchor = nairobiMidnight(t.trialEndsAt ?? t.createdAt);
  if (now < anchor) return { current: periodNumber(anchor, 0), completed: null };
  const [a, n] = [nairobi(anchor), nairobi(now)];
  let k = (n.getUTCFullYear() - a.getUTCFullYear()) * 12 + n.getUTCMonth() - a.getUTCMonth();
  if (plusMonths(anchor, k) > now) k--;
  return { current: periodNumber(anchor, k), completed: k > 0 ? periodNumber(anchor, k - 1) : null };
}
