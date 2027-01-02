/**
 * Wire types for the NetPort API (backend DTOs). Money is integer KES; dates are ISO-8601 strings.
 * Every tenant resource carries `ispId` (the tenant id).
 */

export type UUID = string;
export type ISODate = string;

/** Who is signed in. Staff permissions come from `Session.permissions`, not from the role. */
export type Role = "subscriber" | "staff" | "platform_owner" | "reseller";

export type AccountStatus = "active" | "suspended" | "pending" | "expired";
export type SubscriptionStatus = "active" | "expired" | "suspended" | "pending" | "paused";

/** Subscribers pay ISPs by M-Pesa or bank transfer; `manual` is staff-recorded cash/other. */
export type PaymentProvider = "mpesa" | "paystack" | "bank" | "manual" | "voucher" | "credit";
export type PaymentMethod = "stk" | "c2b" | "claim" | "statement" | "manual" | "voucher" | "credit";

export type PaymentStatus =
  | "pending"
  | "processing"
  | "pending_approval"
  | "success"
  | "failed"
  | "cancelled"
  | "expired"
  | "reversed"
  /** The same money as another payment; never credited. */
  | "duplicate";

export type TicketStatus = "open" | "in_progress" | "resolved" | "closed";
export type TicketPriority = "low" | "normal" | "high" | "urgent";

/** List envelope returned by every collection endpoint. */
export interface Page<T> {
  data: T[];
  meta: { page: number; limit: number; total: number; hasMore: boolean };
}

export interface SessionUser {
  id: UUID;
  /** Tenant id; null for platform owners. */
  ispId: UUID | null;
  fullName: string;
  email: string;
  phone: string;
  /** Subscribers only; "" for staff and platform owners. */
  accountNumber: string;
  status: AccountStatus;
  createdAt: ISODate;
}

export interface SessionTenant {
  id: UUID;
  slug: string;
  name: string;
  status: "trial" | "active" | "past_due" | "suspended" | "purge_scheduled" | "cancelled";
  /** The owner asked to close the account: the day it closes, and when it did. */
  closingAt?: string | null;
  closedAt?: string | null;
}

/** Seconds, counted by the server: the clock of this device plays no part. */
export interface SessionTimeLeft {
  idleSeconds: number;
  idleLeft: number;
  maxLeft: number;
}

/** Body of every login / refresh / invite-accept response. The refresh token is an httpOnly cookie. */
export interface Session {
  accessToken: string;
  expiresAt: ISODate;
  role: Role;
  user: SessionUser;
  tenant: SessionTenant | null;
  permissions: string[];
  staffRoles: { id: UUID; name: string; slug: string }[];
  /** Staff and platform owners: two-step status and preferred landing page (MASTER_PLAN §7.3). */
  security?: SessionSecurity;
  /** Staff and platform team: when this sign-in ends by itself. */
  limits?: SessionTimeLeft;
  /** Subscribers given a temporary password must choose their own before anything else. */
  mustChangePassword?: boolean;
  /** Customers suspended for not paying: only what they owe, paying, and contacting the ISP. */
  payOnly?: boolean;
  /** Shown once, right after the first two-step method is added during sign-in. */
  recoveryCodes?: string[];
  /** NetPort support inside an ISP console: in this tab only, never refreshed. */
  support?: { grantId: UUID; level: "view" | "fix"; expiresAt: ISODate };
  /** NetPort team members: what they may change in the platform console. */
  platformRole?: "owner" | "finance" | "support" | "viewer";
}

export type MfaMethod = "totp" | "passkey" | "recovery";

/** A sign-in that needs another step: no session exists until it is finished (MASTER_PLAN §7.3). */
export type SignInStep =
  | { step: "mfa"; challenge: string; methods: MfaMethod[]; passkey: { challengeId: UUID; options: unknown } | null }
  | { step: "enroll"; challenge: string }
  | { step: "workspace"; challenge: string; workspaces: { slug: string; name: string }[] };
export type SignInResult = Session | SignInStep;
export const isSignInStep = (r: SignInResult): r is SignInStep => "step" in r;

export interface SessionSecurity {
  mfaEnrolled: boolean;
  mfaRequired: boolean;
  /** Set while a required user is inside their grace period. */
  mfaSetupBy: ISODate | null;
  homeRoute: string | null;
}

export interface Branding {
  appName: string;
  primaryColor: string;
  logoUrl: string;
  logoKey?: string;
  supportPhone: string;
  supportEmail: string;
  whatsappNumber: string;
  supportBanner: string;
  /** Sanitized plain-text landing (no HTML/JS). */
  landingHeadline?: string;
  landingCtaLabel?: string;
  landingCtaUrl?: string;
  /** Brand font ids (src/lib/brand-fonts.ts); '' = NetPort's default. */
  fontHeading?: string;
  fontBody?: string;
}

export interface LegalSummary {
  hasTerms: boolean;
  hasPrivacy: boolean;
  hasRefunds?: boolean;
  hasComplaints?: boolean;
  hasOutageCredit?: boolean;
  version: number;
  requireAcceptance: boolean;
}

export interface TenantFeatures {
  routerSelfService: boolean;
  referrals: boolean;
  campaigns: boolean;
  /** Subscriber self-service the ISP can turn on (all off by default). */
  selfServicePause?: boolean;
  pauseMaxDays?: number;
  pausesPerYear?: number;
  selfServiceReboot?: boolean;
  speedTestUrl?: string | null;
}
export type TenantFlag = "routerSelfService" | "referrals" | "campaigns" | "selfServicePause" | "selfServiceReboot";

export interface TenantAuthIdentifiers {
  phone: boolean;
  email: boolean;
  accountNumber: boolean;
}

/** Subscriber portal auth modes from tenant_settings.auth. */
export interface TenantAuthSettings {
  passwordLogin: boolean;
  otpLogin: boolean;
  identifiers: TenantAuthIdentifiers;
  allowSmsPasswordReset: boolean;
  /** Who on staff must use two-step sign-in: those with sensitive permissions (default) or everyone. */
  staffMfa?: "privileged" | "all";
}

/** GET /public/tenant (by subdomain / X-Tenant-Slug) and GET /tenant/branding. */
export interface PublicTenant {
  tenant: { id: UUID; slug: string; name: string; status: SessionTenant["status"]; demo?: boolean };
  branding: Branding;
  features: TenantFeatures;
  auth?: TenantAuthSettings;
  legal?: LegalSummary;
}

export type CustomerIdType = "national_id" | "passport" | "alien_id" | "company_reg" | "other";
export interface CustomerKyc {
  idType: CustomerIdType;
  idNumberLast4: string | null;
  verifiedAt: ISODate | null;
}

/** Why staff suspended a customer: only "non_payment" is lifted by paying. */
export type SuspensionReason = "non_payment" | "abuse" | "other";

export interface Customer {
  id: UUID;
  ispId: UUID;
  fullName: string;
  email: string;
  phone: string;
  accountNumber: string;
  avatarUrl?: string;
  status: AccountStatus;
  /** Staff views only, while suspended; a null reason was never recorded. */
  suspension?: { reason: SuspensionReason | null; note: string | null; at: ISODate | null } | null;
  address?: string | null;
  area?: string | null;
  notes?: string | null;
  /** Labels used by package targeting (lower-case). */
  tags?: string[];
  /** The ISP's own fields (staff views only). */
  customFields?: Record<string, string | number | boolean>;
  /** ID in the system they came from, and its name (staff views only). */
  externalRef?: string | null;
  sourceSystem?: string | null;
  lastLoginAt?: ISODate | null;
  /** Agreed to promotional messages (§7.4). Off unless the customer opted in. */
  marketingConsent?: boolean;
  marketingConsentAt?: ISODate | null;
  marketingConsentSource?: string | null;
  /** Home location (staff views and the customer's own). */
  location?: import("./infra-api").CustomerLocation | null;
  /** A home is saved but this person may not see the exact spot (no "See home locations", not assigned). */
  locationHidden?: boolean;
  locationArea?: string | null;
  /** When staff last asked the customer to share their location (cleared when they do). */
  locationRequestedAt?: string | null;
  /** Map point serving the home (staff views only). */
  mapNodeId?: string | null;
  /** Identity document; the full number is encrypted and only fetched on request. */
  kyc?: CustomerKyc | null;
  createdAt: ISODate;
}

export type ValidityUnit = "minutes" | "hours" | "days" | "months";
export interface Validity {
  unit: ValidityUnit;
  value: number;
}
export type PackageKind = "pppoe" | "hotspot" | "static";
export type PackageChannel = "portal" | "app" | "reseller";
export type PackageVisibility = "public" | "hidden" | "segment" | "allowlist" | "grandfathered";
export interface PackageBurst {
  downMbps: number;
  upMbps: number;
  thresholdPct: number;
  seconds: number;
}
export interface VisibilityRules {
  tags?: string[];
  siteIds?: UUID[];
  nasIds?: UUID[];
  serviceTypes?: ("pppoe" | "hotspot")[];
  statuses?: ("pending" | "active" | "expired" | "suspended")[];
  minTenureDays?: number;
  boughtPlanIds?: UUID[];
}

export interface Plan {
  id: UUID;
  ispId: UUID;
  name: string;
  speedMbps: number;
  price: number;
  billingCycleDays: number;
  description: string;
  features: string[];
  isActive: boolean;
  isPopular?: boolean;
  sortOrder: number;
  serviceProfile?: string | null;
  // Package model (§5.2). Optional so older payloads and fixtures still type-check.
  kind?: PackageKind;
  uploadMbps?: number;
  burst?: PackageBurst | null;
  validity?: Validity;
  validityMode?: "continuous" | "pausable";
  dataCapMb?: number | null;
  fupMbps?: number | null;
  timeWindow?: { start: string; end: string } | null;
  deviceLimit?: number;
  antiTethering?: boolean;
  badge?: string | null;
  // Staff-only targeting (§21); never sent to subscribers.
  visibleOn?: PackageChannel[];
  siteIds?: UUID[] | null;
  visibility?: PackageVisibility;
  visibilityRules?: VisibilityRules | null;
  /** Subscriber catalogue: the customer's own package (renew only). */
  isCurrent?: boolean;
}

/** What is left to pay for the package after credit. Worked out by the server only. */
export interface LeftToPay {
  amount: number;
  price: number;
  /** Already on the account; below zero when they owe. */
  credit: number;
  planId: UUID | null;
  planName: string | null;
  /** False while the current service is still running and nothing is asked for yet. */
  dueNow: boolean;
}

export interface Subscription {
  id: UUID;
  ispId: UUID;
  customerId: UUID;
  plan: Plan;
  status: SubscriptionStatus;
  /** Null until the first invoice is paid. */
  startedAt: ISODate | null;
  expiresAt: ISODate | null;
  autoRenew: boolean;
  lastRenewedAt?: ISODate;
  /** Still owed on open invoices after applying credit. */
  outstandingBalance: number;
  creditBalance: number;
  leftToPay?: LeftToPay | null;
  /** Paid plan change that starts when the current period ends. */
  scheduledChange: { plan: Plan; effectiveAt: ISODate } | null;
  /** While paused the days left are frozen; they come back on resume. */
  pausedAt?: ISODate | null;
  pausedUntil?: ISODate | null;
}

/** How choosing a plan would change the subscription (server-priced). */
export type PlanChangeMode = "start_now" | "renewal" | "upgrade_now" | "scheduled" | "restart_now";
export interface PlanChangeQuote {
  planId: UUID;
  mode: PlanChangeMode;
  /** Full price of the new package for the period being bought. */
  subtotal?: number;
  /** Unused value of the current package taken off (prorated upgrades, restart now). */
  credit?: number;
  /** Amount to pay before vouchers and account credit. */
  amount: number;
  /** Money off from an offer or voucher. */
  discount?: number;
  /** What the payment prompt asks for, after credit and older debts. */
  toPay?: number;
  /** The same for a payment made outside the app, where no voucher or new offer applies. */
  toPayOutside?: number;
  period?: Validity | null;
  periodDays: number;
  effectiveAt: ISODate;
  expiresAt: ISODate;
}

export interface Invoice {
  id: UUID;
  number: string;
  customerId: UUID;
  planId: UUID | null;
  kind: string;
  subtotal: number;
  discount: number;
  amount: number;
  status: "open" | "paid" | "void";
  periodDays: number;
  description: string | null;
  dueAt: ISODate;
  paidAt: ISODate | null;
  createdAt: ISODate;
}

export interface Payment {
  id: UUID;
  ispId: UUID;
  customerId: UUID | null;
  invoiceId: UUID | null;
  /** Amount requested (STK) or declared (claim/manual). */
  amount: number;
  /** Amount actually received; may differ (partial/over-payment becomes credit). */
  amountReceived: number | null;
  currency: "KES";
  provider: PaymentProvider;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Exact amount when it was not a whole number of shillings. */
  amountReceivedExact?: number | null;
  /** M-Pesa receipt or bank reference. */
  providerRef: string | null;
  /** A code someone typed; not confirmed by the provider. */
  claimedRef?: string | null;
  duplicateOfId?: string | null;
  /** Waiting for staff: may be the same money as this payment. */
  heldAgainstId?: string | null;
  phone: string | null;
  accountReference: string | null;
  payerName: string | null;
  description: string | null;
  failureReason: string | null;
  createdAt: ISODate;
  completedAt: ISODate | null;
  expiresAt: ISODate | null;
  customerMessage?: string;
  /** Staff list only. */
  customerName?: string | null;
}

/** GET /me/payment-instructions — how this ISP collects money. */
export interface PaymentInstructions {
  accountNumber: string;
  amountDue: number;
  creditBalance: number;
  leftToPay?: LeftToPay | null;
  mpesa: {
    /** paystack: prompts only, there is no number to pay to manually. */
    type: "paybill" | "till" | "paystack";
    displayName: string;
    paybill: string | null;
    tillNumber: string | null;
    accountReference: string | null;
    collectionMode: "instructions_only" | "c2b_confirmation" | "stk_live";
    stkEnabled: boolean;
    autoConfirm: boolean;
  } | null;
  banks: {
    id: UUID;
    bankName: string;
    accountName: string;
    accountNumber: string;
    branch: string | null;
    swiftCode: string | null;
    bankPaybill: string | null;
    instructions: string | null;
  }[];
  /** Online checkout methods the ISP turned on (card, PayPal…). */
  gateways?: { provider: string; name: string; label: string; pays: string; currency: "KES" | "USD"; kesPerUsd: number | null }[];
  /** Ways to pay outside the app; the customer then submits their reference. */
  otherMethods?: { id: UUID; kind: string; label: string; group: string; number: string; accountName: string | null; reference: string | null; instructions: string | null }[];
}

export interface NotificationItem {
  id: UUID;
  ispId: UUID;
  userId: UUID;
  type: "expiry" | "payment" | "outage" | "promo" | "system";
  title: string;
  body: string;
  readAt?: ISODate | null;
  createdAt: ISODate;
  href?: string | null;
}

export interface Ticket {
  id: UUID;
  ispId: UUID;
  customerId: UUID;
  customerName: string;
  customerAccount: string;
  categoryId: UUID | null;
  categorySlug: string | null;
  categoryName: string | null;
  templateId: UUID | null;
  templateData: Record<string, unknown>;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  area?: string | null;
  assignedTo?: UUID | null;
  assignedToName?: string | null;
  slaDueAt?: ISODate | null;
  slaBreached?: boolean;
  /** The customer opened or replied and nobody on the team has acted yet. */
  needsAttention?: boolean;
  attention?: "new" | "update" | null;
  needsStaffAt?: ISODate | null;
  resolvedAt?: ISODate | null;
  escalatedAt?: ISODate | null;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export type RouterCommandStatus = "queued" | "running" | "queued_at_device" | "applied" | "failed" | "skipped";

export interface RouterCommand {
  id: UUID;
  customerId: UUID | null;
  targetType: string;
  targetId: UUID | null;
  action: string;
  status: RouterCommandStatus;
  attempts: number;
  error: string | null;
  requestedBy: string;
  requestedById: UUID | null;
  appliedAt: ISODate | null;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export interface CustomerRouterDto {
  id: UUID;
  ispId: UUID;
  customerId: UUID;
  vendor: string;
  model: string | null;
  serial: string | null;
  adapter: "mikrotik_rest" | "tr069_genieacs" | "none";
  managementIp: string;
  ssid: string | null;
  status: "online" | "offline" | "unknown";
  firmware?: string;
  lastSeenAt?: ISODate;
  lastPasswordChangeAt?: ISODate;
  selfServiceSupported: boolean;
  createdAt: ISODate;
}

/** GET /me/router */
export interface CustomerRouterView {
  router: CustomerRouterDto | null;
  limits: { wifiChangesPerHour: number };
  recentCommands: RouterCommand[];
}

/** Error body for every non-2xx response. */
export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export interface Campaign {
  id: string;
  title: string;
  body: string;
  description: string;
  imageUrl?: string;
  accentColor?: string;
  ctaHref?: string;
  ctaLabel?: string;
  isActive: boolean;
  createdAt: string;
}

/** GET /analytics/admin */
export interface AdminKPIs {
  totalCustomers: number;
  activeSubscriptions: number;
  revenue30: number;
  failed30: number;
  expiringSoon: number;
  openTickets: number;
  revenueSeries: Array<{ month: string; revenue: number; customers?: number }>;
  planDistribution: Array<{ name: string; value: number }>;
  renewalRate: number;
  churnRate: number;
  arpu?: number;
}
