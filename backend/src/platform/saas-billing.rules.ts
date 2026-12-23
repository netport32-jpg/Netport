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

/** Previous calendar month in Africa/Nairobi as [start, end) instants (midnight Nairobi = 21:00 UTC the day before). */
export function previousNairobiMonth(now = new Date()): { periodStart: Date; periodEnd: Date; label: string } {
  const n = nairobi(now);
  const at = (monthOffset: number) => new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + monthOffset, 1) - NAIROBI_OFFSET_MS);
  const periodStart = at(-1);
  return { periodStart, periodEnd: at(0), label: nairobi(periodStart).toISOString().slice(0, 7) };
}

/** Midnight in Nairobi on the 1st of the current month. */
export const currentNairobiMonthStart = (now = new Date()): Date => previousNairobiMonth(now).periodEnd;
