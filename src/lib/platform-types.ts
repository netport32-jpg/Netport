/**
 * Platform Owner (SaaS Operator) domain types, mirroring backend/src/platform DTOs.
 * These describe the *tenants* (ISPs) of NetPort, not the end customers of any one ISP.
 * NetPort bills ISPs in KES (integer shillings).
 */

import type { FeatureKey } from "./s10-api";
import type { ISODate, UUID } from "./types";

export type TenantStatus =
  | "trial"           // free trial period
  | "active"          // paid & in good standing
  | "past_due"        // invoice overdue (still usable)
  | "suspended"       // admin locked except Billing; subscribers blocked
  | "purge_scheduled" // grace ended; hard purge imminent
  | "cancelled";      // terminated / purged

export type TenantPlanTier = "starter" | "growth" | "scale" | "enterprise";

export type DeploymentMode = "shared" | "hybrid" | "dedicated";

/** How NetPort bills the ISP (SaaS). Subscriber M-Pesa never uses these. */
export type PlatformBillingModel =
  | "active_plus_hotspot"
  | "flat_monthly"
  | "per_active_subscriber"
  | "percent_of_collections";

/** GET /platform/plans */
export interface TenantPlan {
  id: TenantPlanTier;
  name: string;
  /**
   * KES a month for flat_monthly, KES per customer for active_plus_hotspot and
   * per_active_subscriber. Unused for percent_of_collections.
   */
  pricePerMonth: number;
  billingModel: PlatformBillingModel;
  /** Basis points (100 = 1%): of hotspot sales, or of all collections. */
  percentBps: number;
  /** active_plus_hotspot: the least an ISP pays in a full month. */
  minimumKes: number;
  /** active_plus_hotspot: customers above volumeFrom cost volumeRateKes each. */
  volumeFrom: number | null;
  volumeRateKes: number | null;
  currency: "KES";
  /** Soft cap on customer accounts under the tenant. */
  customerCap: number;
  /** null = no limit. */
  routerLimit: number | null;
  staffLimit: number | null;
  siteLimit: number | null;
  featureKeys: FeatureKey[];
  includedSmsSegments?: number;
  features: string[];
  deployment: DeploymentMode;
  isActive?: boolean;
}

/** PATCH /platform/plans/:id */
export interface UpdatePlatformPlanInput {
  name?: string;
  pricePerMonth?: number;
  billingModel?: PlatformBillingModel;
  percentBps?: number;
  minimumKes?: number;
  volumeFrom?: number | null;
  volumeRateKes?: number | null;
  customerCap?: number;
  routerLimit?: number | null;
  staffLimit?: number | null;
  siteLimit?: number | null;
  featureKeys?: FeatureKey[];
  includedSmsSegments?: number;
  features?: string[];
  deployment?: DeploymentMode;
  isActive?: boolean;
}

/** POST /platform/tenants/:id/billing-override */
export interface TenantBillingOverrideInput {
  /** null clears the override and falls back to the catalogue plan. */
  billingModel: PlatformBillingModel | null;
  rateKes: number | null;
  percentBps: number | null;
}

export interface Tenant {
  id: UUID;
  /** URL slug used for branding + tenant-scoped routes. */
  slug: string;
  /** ISP company name. */
  name: string;
  /** Owner contact (the person we bill). */
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  /** ISO 3166-1 alpha-2, e.g. "KE". */
  country: string;
  status: TenantStatus;
  planTier: TenantPlanTier;
  pendingPlanTier?: TenantPlanTier;
  billingPeriodEnd?: ISODate;
  deployment: DeploymentMode;
  /** Effective billing model (override or catalogue). */
  billingModel: PlatformBillingModel;
  /** Effective rate: flat KES or KES per active subscriber. */
  billingRateKes: number;
  /** Effective basis points for percent_of_collections. */
  billingPercentBps: number;
  /** True when any tenant-level override is set. */
  billingOverrideActive: boolean;
  billingModelOverride?: PlatformBillingModel | null;
  billingRateKesOverride?: number | null;
  billingPercentBpsOverride?: number | null;
  /** Number of end customers provisioned under this tenant. */
  customerCount: number;
  /** Estimated monthly SaaS fee in KES (0 unless active/past_due). */
  mrrKes: number;
  /** Last successful platform invoice payment. */
  lastPaymentAt?: ISODate;
  /** Next platform invoice due date. */
  nextInvoiceAt: ISODate;
  /** Days past the oldest overdue invoice. */
  daysOverdue?: number;
  trialEndsAt?: ISODate;
  emailVerified: boolean;
  suspendedReason?: string;
  suspendedAt?: ISODate;
  scheduledPurgeAt?: ISODate;
  createdAt: ISODate;
  /** Soft-delete marker for the platform recycle bin. */
  deletedAt?: ISODate;
  notes?: string;
  /** Present on GET /platform/tenants/:id — sanitized M-Pesa collection summary (never secrets). */
  collectionMode?: "instructions_only" | "c2b_confirmation" | "stk_live" | null;
  instrument?: "paybill" | "till" | null;
  shortcodeLast4?: string | null;
  credentialStatus?: "none" | "inactive" | "platform_app" | "configured" | "partial" | "missing";
}

export interface CreateTenantInput {
  name: string;
  slug: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  /** ISO 3166-1 alpha-2; defaults to KE on the server. */
  country?: string;
  planTier?: TenantPlanTier;
}

export type UpdateTenantInput = Partial<Pick<Tenant, "name" | "ownerName" | "ownerEmail" | "ownerPhone" | "country">> & {
  notes?: string | null;
};

export interface ListTenantsQuery {
  status?: TenantStatus;
  search?: string;
  includeDeleted?: boolean;
}

/** GET /platform/tenants/:id/users (staff accounts of the ISP). */
export interface TenantUser {
  id: UUID;
  tenantId: UUID;
  fullName: string;
  email: string;
  role: "owner" | "staff";
  status: "invited" | "active" | "suspended";
  lastActiveAt: ISODate | null;
  createdAt: ISODate;
}

export type PlatformInvoiceStatus = "draft" | "open" | "paid" | "overdue" | "void";
/** How an ISP remits NetPort SaaS fees (KES). Subscriber collections never use these. */
export type PlatformPaymentMethod = "mpesa" | "bank" | "manual";

export interface PlatformInvoice {
  id: UUID;
  tenantId: UUID;
  tenantName: string;
  number: string; // NP-2026-00001
  amountKes: number;
  currency: "KES";
  status: PlatformInvoiceStatus;
  billingModel?: PlatformBillingModel;
  billingBasis?: Record<string, unknown>;
  issuedAt: ISODate;
  dueAt: ISODate;
  paidAt?: ISODate;
  /** How the ISP owner paid us. */
  method?: PlatformPaymentMethod;
  reference?: string;
  notes?: string;
}

export interface GenerateMonthlyInvoicesResult {
  created: PlatformInvoice[];
  skipped: { tenantId: string; tenantName: string; reason: string }[];
  periodStart: ISODate;
  periodEnd: ISODate;
}

export interface ListInvoicesQuery {
  tenantId?: UUID;
  status?: PlatformInvoiceStatus;
}

export interface CreateInvoiceInput {
  tenantId: UUID;
  /** Defaults to the tenant's plan price. */
  amountKes?: number;
  /** Defaults to 7. */
  dueInDays?: number;
  notes?: string;
}

export type DunningChannel = "email" | "sms" | "in_app";
export type DunningAction = "remind" | "warn" | "suspend";

export interface DunningRule {
  id: UUID;
  name: string;
  daysOverdue: number;
  channel: DunningChannel;
  action: DunningAction;
  enabled: boolean;
}

/** PUT /platform/dunning-rules: omit `id` to create. */
export type DunningRuleInput = Omit<DunningRule, "id"> & { id?: UUID };

export interface PlatformAuditEntry {
  id: UUID;
  /** e.g. tenant.create, invoice.mark_paid, dunning.remind, billing.auto_suspend */
  action: string;
  tenantId?: UUID;
  tenantName?: string;
  actorName: string;
  detail: string;
  createdAt: ISODate;
}

/** GET /platform/security — security.* audit rows (login failures, lockouts, webhook anomalies). */
export interface PlatformSecurityEvent {
  id: UUID;
  action: string;
  scope: "tenant" | "platform";
  tenantId?: UUID;
  tenantName?: string;
  actorName: string;
  ip?: string;
  detail: string;
  createdAt: ISODate;
}

export interface PlatformMetrics {
  tenantsTotal: number;
  tenantsActive: number;
  tenantsTrial: number;
  tenantsPastDue: number;
  tenantsSuspended: number;
  mrrKes: number;
  arrKes: number;
  outstandingKes: number;
  collectedThisMonthKes: number;
  newSignupsThisMonth: number;
  churnedThisMonth: number;
  endCustomersTotal: number;
}

export interface PlatformOwner {
  id: UUID;
  email: string;
  fullName: string;
  status: "active" | "invited" | "disabled";
  lastLoginAt: ISODate | null;
  createdAt: ISODate;
}

export const formatKes = (n: number) =>
  new Intl.NumberFormat("en-KE", { style: "currency", currency: "KES", maximumFractionDigits: 0 }).format(n);
