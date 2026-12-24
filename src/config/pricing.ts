/**
 * NetPort prices, in Kenyan shillings.
 *
 * The real prices are in the database: the owner changes them under Platform → Prices, and the
 * website reads them from the API (usePublicPricing). DEFAULT_PRICING is only what the page shows
 * until that answer arrives, or if it can't.
 *
 * An active PPPoE customer had a paid, unexpired package at any time in the billing month. Hotspot
 * sales are online payments for hotspot packages. Each ISP is billed on its own date, for the month
 * it has just used; customers' payments settle in the ISP's own account, never through NetPort.
 */
import type { PlatformBillingModel, TenantPlan } from "@/lib/platform-types";

export const BILLING_MODEL_LABELS: Record<PlatformBillingModel, string> = {
  active_plus_hotspot: "PPPoE customers + hotspot %",
  flat_monthly: "Flat monthly fee",
  per_active_subscriber: "Per active customer",
  percent_of_collections: "Percent of all collections",
};

/** Not legal advice. */
export const BILLING_CBK_NOTE =
  "Hotspot and percentage fees are charged on a NetPort invoice. Customers' M-Pesa still settles straight into the " +
  "ISP's Paybill or Till: NetPort never holds or deducts it. Have a Kenyan lawyer confirm the CBK position before you " +
  "scale (docs/research/COMPLIANCE_KENYA.md).";

/** Must match TRIAL_DAYS on the server (and no TRIAL_SUBSCRIBER_CAP set there). */
export const TRIAL = {
  days: 14,
  summary: "14 days free, every feature, as many customers as you have. No card needed.",
} as const;

export const CURRENCY = "KES" as const;

export interface PublicPricing {
  /** KES a month per active PPPoE customer. */
  pppoeRateKes: number;
  /** Share of hotspot sales, in basis points (300 = 3%). */
  hotspotPercentBps: number;
  /** The least a month costs. Shown in the terms and on the ISP's billing page. */
  minimumKes: number;
}

export const DEFAULT_PRICING: PublicPricing = { pppoeRateKes: 25, hotspotPercentBps: 300, minimumKes: 500 };

/** From this many customers up, the price is agreed in person. */
export const CUSTOM_FROM_CUSTOMERS = 10_000;

export function formatKes(amount: number): string {
  return `KES ${amount.toLocaleString("en-KE")}`;
}

export function formatBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** "KES 25 per active PPPoE customer + 3% of hotspot sales, at least KES 500". */
export function priceLine(p: Pick<TenantPlan, "billingModel" | "pricePerMonth" | "percentBps"> & { minimumKes?: number }): string {
  switch (p.billingModel) {
    case "active_plus_hotspot":
      return `${formatKes(p.pricePerMonth)} per active PPPoE customer + ${formatBps(p.percentBps)} of hotspot sales${p.minimumKes ? `, at least ${formatKes(p.minimumKes)}` : ""}`;
    case "per_active_subscriber":
      return `${formatKes(p.pricePerMonth)} per active customer`;
    case "percent_of_collections":
      return `${formatBps(p.percentBps)} of collections`;
    default:
      return `${formatKes(p.pricePerMonth)} a month`;
  }
}
