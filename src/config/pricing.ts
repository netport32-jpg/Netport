/**
 * NetPort prices, in Kenyan shillings, as shown on the website (docs/MASTER_PLAN.md §14.1).
 *
 * The bill itself comes from the plan catalogue in the database (Platform → Plans). Keep the two
 * the same: change a price there, change it here.
 *
 * An active home customer had a paid, unexpired PPPoE package at any time in the month. Hotspot
 * sales are the M-Pesa and Paystack payments for hotspot packages. NetPort invoices the ISP on the
 * 1st; customers' payments settle in the ISP's own account and never pass through NetPort.
 */
import type { PlatformBillingModel, TenantPlan, TenantPlanTier } from "@/lib/platform-types";

export const BILLING_MODEL_LABELS: Record<PlatformBillingModel, string> = {
  active_plus_hotspot: "Per home customer + hotspot %",
  flat_monthly: "Flat monthly fee",
  per_active_subscriber: "Per active customer",
  percent_of_collections: "Percent of all collections",
};

/** Not legal advice. */
export const BILLING_CBK_NOTE =
  "Hotspot and percentage fees are charged on a NetPort invoice. Customers' M-Pesa still settles straight into the " +
  "ISP's Paybill or Till: NetPort never holds or deducts it. Have a Kenyan lawyer confirm the CBK position before you " +
  "scale (docs/research/COMPLIANCE_KENYA.md).";

export interface PricingTier {
  id: TenantPlanTier;
  name: string;
  /** Who it is for, in one line. */
  audience: string;
  /** KES a month per active home (PPPoE) customer. */
  perCustomerKes: number;
  /** Cheaper rate for customers above this number. */
  volume: { from: number; rateKes: number } | null;
  /** Percent of hotspot sales, in basis points (250 = 2.5%). */
  hotspotBps: number;
  minimumKes: number;
  customerCap: number | null;
  features: string[];
}

/** Must match TRIAL_DAYS on the server (and no TRIAL_SUBSCRIBER_CAP set there). */
export const TRIAL = {
  days: 14,
  summary: "14 days free, every feature, as many customers as you have. No card needed.",
} as const;

export const CURRENCY = "KES" as const;

export const PRICING_TIERS: PricingTier[] = [
  {
    id: "starter",
    name: "Starter",
    audience: "New and small ISPs, hotspot operators",
    perCustomerKes: 25,
    volume: null,
    hotspotBps: 250,
    minimumKes: 1_000,
    customerCap: 500,
    features: ["Up to 500 active customers", "3 MikroTik routers, 1 site, 3 staff", "PPPoE and Wi-Fi hotspot", "M-Pesa, customer app, SMS and tickets"],
  },
  {
    id: "growth",
    name: "Growth",
    audience: "Most ISPs",
    perCustomerKes: 20,
    volume: { from: 1_500, rateKes: 15 },
    hotspotBps: 200,
    minimumKes: 5_000,
    customerCap: null,
    features: ["Everything in Starter", "No limit on customers, routers, sites or staff", "Resellers selling your vouchers", "Automatic credit after an outage"],
  },
  {
    id: "scale",
    name: "Pro",
    audience: "Established ISPs with their own brand",
    perCustomerKes: 25,
    volume: { from: 1_500, rateKes: 20 },
    hotspotBps: 200,
    minimumKes: 15_000,
    customerCap: null,
    features: ["Everything in Growth", "WhatsApp inbox and support assistant", "Your own Android app and web address", "No NetPort name on customer pages"],
  },
];

export const INCLUDED_ON_EVERY_PLAN = [
  "Customers pay into your own Paybill, Till or Paystack account",
  "Invoiced on the 1st for the month before",
  "Export your data any time, cancel any month",
  "Prices exclude 16% VAT",
];

export function formatKes(amount: number): string {
  return `KES ${amount.toLocaleString("en-KE")}`;
}

export function formatBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** Monthly fee for a tier. Same rules as computePlatformFeeKes in backend/src/platform/saas-billing.rules.ts. */
export function tierFeeKes(t: PricingTier, homeCustomers: number, hotspotKes: number): number {
  const home = Math.max(0, homeCustomers);
  const above = t.volume ? Math.max(0, home - t.volume.from) : 0;
  const usage = (home - above) * t.perCustomerKes + above * (t.volume?.rateKes ?? 0) + (Math.max(0, hotspotKes) * t.hotspotBps) / 10_000;
  return Math.round(Math.max(usage, t.minimumKes));
}

/** "KES 20 per home customer + 2% of hotspot sales, at least KES 5,000". */
export function priceLine(p: Pick<TenantPlan, "billingModel" | "pricePerMonth" | "percentBps"> & { minimumKes?: number }): string {
  switch (p.billingModel) {
    case "active_plus_hotspot":
      return `${formatKes(p.pricePerMonth)} per home customer + ${formatBps(p.percentBps)} of hotspot sales${p.minimumKes ? `, at least ${formatKes(p.minimumKes)}` : ""}`;
    case "per_active_subscriber":
      return `${formatKes(p.pricePerMonth)} per active customer`;
    case "percent_of_collections":
      return `${formatBps(p.percentBps)} of collections`;
    default:
      return `${formatKes(p.pricePerMonth)} a month`;
  }
}
