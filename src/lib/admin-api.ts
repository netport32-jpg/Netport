/**
 * Staff (ISP admin console) API: customers, plans, payments, tenant settings, analytics,
 * broadcasts and the plain ticket queue. Thin typed wrappers over `api.*`; the server
 * enforces permissions and returns `ApiError` codes (MISSING_PERMISSION, MAKER_CHECKER…).
 */
import { api } from "./api";
import type { PlatformBillingModel, TenantPlan } from "./platform-types";
import type {
  PlanChangeQuote,
  AccountStatus,
  AdminKPIs,
  Branding,
  CustomerRouterDto,
  Customer,
  Invoice,
  NotificationItem,
  Page,
  Payment,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  Plan,
  Subscription,
  SuspensionReason,
  Ticket,
  TicketPriority,
  TicketStatus,
  TenantAuthSettings,
  TenantFeatures,
  UUID,
  ISODate,
  PackageBurst,
  PackageChannel,
  PackageKind,
  PackageVisibility,
  PlanChangeMode,
  Validity,
  VisibilityRules,
} from "./types";
import type { RouterCommand, ServiceAccount } from "./router-types";

// ---------------------------------------------------------------- customers

/** Row of GET /customers. */
export interface CustomerListItem extends Customer {
  planName: string | null;
  subscriptionStatus: string | null;
  expiresAt: string | null;
}

export interface CustomerListQuery {
  page?: number;
  limit?: number;
  search?: string;
  status?: AccountStatus;
}

export interface CustomerInput {
  fullName: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  area?: string | null;
  notes?: string | null;
  tags?: string[];
  planId?: UUID;
  /** Keyed by custom field key; null clears a value. */
  customFields?: Record<string, string | number | boolean | null>;
}

/** GET /customers/:id */
export interface CustomerDetail {
  customer: Customer;
  subscription: Subscription | null;
  /** Ledger balance (positive = credit held). */
  credit: number;
  invoices: Invoice[];
  /** Empty unless the caller holds payments.view. */
  payments: Payment[];
  /** Empty unless the caller holds tickets.view. */
  tickets: Pick<Ticket, "id" | "subject" | "status" | "priority" | "createdAt" | "updatedAt">[];
  router: CustomerRouterDto | null;
  serviceAccounts: ServiceAccount[];
  /** Payments from the system they came from: read-only history (empty without payments.view). */
  legacyPayments: LegacyPayment[];
}

export interface LegacyPayment {
  id: UUID;
  amount: number;
  paidAt: string;
  method: string | null;
  reference: string | null;
  note: string | null;
  sourceSystem: string;
}

// ---------------------------------------------------------------- plans

export interface PlanInput {
  name: string;
  speedMbps: number;
  price: number;
  billingCycleDays?: number;
  description?: string;
  features?: string[];
  isActive?: boolean;
  isPopular?: boolean;
  sortOrder?: number;
  serviceProfile?: string | null;
  kind?: PackageKind;
  uploadMbps?: number | null;
  burst?: PackageBurst | null;
  validity?: Validity;
  dataCapMb?: number | null;
  fupMbps?: number | null;
  timeWindow?: { start: string; end: string } | null;
  deviceLimit?: number;
  badge?: string | null;
  visibleOn?: PackageChannel[];
  visibility?: PackageVisibility;
  visibilityRules?: VisibilityRules | null;
}

/** One row of a customer's package history (subscription_changes). */
export interface PlanChangeRow {
  id: UUID;
  from: { id: UUID; name: string | null } | null;
  to: { id: UUID; name: string | null };
  mode: PlanChangeMode;
  status: "scheduled" | "applied" | "cancelled";
  effectiveAt: ISODate;
  amount: number;
  credit: number;
  appliedAt: ISODate | null;
  cancelledAt: ISODate | null;
  note: string | null;
}

export interface PlanOverrides {
  only: UUID[];
  hide: UUID[];
}

export interface CredentialPolicy {
  pattern: string;
  prefix: string;
  passwordMode: "numeric" | "alnum" | "same_as_username";
  passwordLength: number;
}
export interface ServicePolicies {
  planChange: { upgrade: "prorate_now" | "restart_now" | "next_renewal"; downgrade: "next_renewal" | "restart_now" };
  usernames: { pppoe: CredentialPolicy; hotspot: CredentialPolicy };
}

// ---------------------------------------------------------------- payments

/** Row of GET /payments. */
export interface AdminPayment extends Payment {
  customerName: string | null;
  customerAccountNumber: string | null;
  /** Staff moved the money: the customer it was first credited to. */
  movedFrom?: { name: string | null; accountNumber: string | null } | null;
}

/** Row of GET /payments/held. */
export interface HeldPayment extends AdminPayment {
  heldAgainst: Payment;
}

/** separate: the customer paid twice. same: both records are one payment. */
export type HeldDecision = "separate" | "same";

/** GET /finance/payment-duplicates */
export interface PaymentDuplicates extends Page<{
  paymentId: UUID;
  firstPaymentId: UUID | null;
  code: string | null;
  amount: number;
  paidAt: string;
  customerId: UUID | null;
  customerName: string | null;
  customerAccountNumber: string | null;
}> {
  overstated: number;
  recordedSince: number;
  months: { month: string; count: number; overstated: number }[];
}

export interface PaymentListQuery {
  page?: number;
  limit?: number;
  status?: PaymentStatus;
  method?: PaymentMethod;
  customerId?: UUID;
  search?: string;
  from?: string;
  to?: string;
}

export interface ManualPaymentInput {
  customerId: UUID;
  amount: number;
  provider: PaymentProvider;
  reference?: string;
  note?: string;
  paidAt?: string;
}

export interface StatementImportSummary {
  rows: number;
  created: number;
  matchedClaims: number;
  credited: number;
  duplicates: number;
  unmatched: number;
  /** Possible repeats, waiting for staff. */
  held: number;
  skipped: number;
  errors: { line: number; message: string }[];
}

export type ReversalStatus = "requested" | "approved" | "rejected" | "completed";

export interface ReversalRequest {
  id: UUID;
  paymentId: UUID;
  amount: number;
  reason: string;
  status: ReversalStatus;
  requestedById: UUID | null;
  source: "staff" | "provider";
  /** The only person at this ISP approved their own request. */
  selfApproved: boolean;
  decidedById: UUID | null;
  decidedAt: string | null;
  decisionNote: string | null;
  completedAt: string | null;
  completionReference: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------- tenant settings

export interface NotificationPrefs {
  enableSmsRenewals: boolean;
  enableInApp: boolean;
  channelOrder: ("in_app" | "sms")[];
  /** Notices go on WhatsApp first (approved templates), SMS only as the fallback. */
  whatsappFirst?: boolean;
}

/** GET/PATCH /tenant/config */
export interface TenantConfig extends Branding {
  ispName: string;
  featureFlags: TenantFeatures;
  notificationPrefs?: NotificationPrefs;
  auth?: TenantAuthSettings;
  sms?: {
    senderId: string | null;
    /** Send through NetPort's provider when the ISP's own gateways fail (§18). */
    platformFallback: boolean;
  };
  providers: {
    mpesa: { enabled: boolean; shortcode: string; collectionMode: CollectionMode };
    bank: { enabled: boolean };
  };
  /** Platform: Vercel Domains API env set for custom-domain TLS attach. */
  tlsAutomationConfigured?: boolean;
}

export type TenantConfigPatch = Partial<Branding> & {
  ispName?: string;
  featureFlags?: Partial<TenantFeatures>;
  notificationPrefs?: Partial<NotificationPrefs>;
  auth?: Omit<Partial<TenantAuthSettings>, "identifiers"> & {
    identifiers?: Partial<TenantAuthSettings["identifiers"]>;
  };
  sms?: { senderId?: string | null; platformFallback?: boolean };
  providers?: { mpesa?: { enabled: boolean }; bank?: { enabled: boolean } };
};

export type MessageEventKey =
  | "payment_success"
  | "payment_failed"
  | "renewal_reminder_3d"
  | "renewal_reminder_1d"
  | "expiry_today"
  | "service_suspended"
  | "service_restored"
  | "outage"
  | "ticket_update"
  | "broadcast";

export interface MessageTemplate {
  id: UUID;
  eventKey: MessageEventKey;
  channel: "sms" | "in_app";
  name: string | null;
  body: string;
  active: boolean;
  isCustom?: boolean;
  updatedAt: string;
  createdAt: string;
}

export type CollectionMode = "instructions_only" | "c2b_confirmation" | "stk_live";
export type CredentialMode = "tenant_app" | "platform_app";

export type CustomDomainStatus = "pending" | "active" | "failed";

export interface CustomDomain {
  id: UUID;
  hostname: string;
  status: CustomDomainStatus;
  verifiedAt: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  createdAt: string;
  cnameTarget: string;
  /** TXT record that proves the domain belongs to this ISP. */
  txtName: string;
  txtValue: string;
  /** True when API has VERCEL_TOKEN + VERCEL_PROJECT_ID. */
  tlsAutomationConfigured: boolean;
  /** Outcome of last verify→Vercel attach (null if not attempted). */
  tlsAttached: boolean | null;
  tlsError: string | null;
}

/** paybill / till: your own M-Pesa via Daraja. paystack: M-Pesa prompts through your Paystack account. */
export type CollectionAccountType = "paybill" | "till" | "paystack";

export interface CollectionAccount {
  id: UUID;
  type: CollectionAccountType;
  shortcode: string | null;
  tillNumber: string | null;
  displayName: string;
  collectionMode: CollectionMode;
  credentialMode: CredentialMode;
  environment: "sandbox" | "production";
  credentials: {
    consumerKey: { configured: boolean; last4: string | null };
    consumerSecret: { configured: boolean };
    passkey: { configured: boolean; last4: string | null };
    paystackSecretKey: { configured: boolean; last4: string | null };
    paystackWebhookSecret: { configured: boolean };
  };
  /** Paystack accounts only: the address to paste into the Paystack dashboard. */
  paystackWebhookUrl: string | null;
  c2bRegisteredAt: string | null;
  c2bLastError: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
}

/** Secrets are write-only: send them only when the user typed a new value. */
export interface CollectionAccountInput {
  type: CollectionAccountType;
  shortcode?: string;
  tillNumber?: string | null;
  displayName: string;
  collectionMode?: CollectionMode;
  credentialMode?: CredentialMode;
  environment?: "sandbox" | "production";
  consumerKey?: string | null;
  consumerSecret?: string | null;
  passkey?: string | null;
  paystackSecretKey?: string | null;
  paystackWebhookSecret?: string | null;
  isDefault?: boolean;
  isActive?: boolean;
}

export interface BankAccount {
  id: UUID;
  bankName: string;
  accountName: string;
  accountNumber: string;
  branch: string | null;
  swiftCode: string | null;
  bankPaybill: string | null;
  instructions: string | null;
  isActive: boolean;
  sortOrder: number;
}

export type BankAccountInput = Omit<BankAccount, "id">;

// ---------------------------------------------------------------- broadcasts

export type BroadcastSegment = "all" | "active" | "expiring" | "suspended";
export type BroadcastChannel = "in_app" | "sms";
/** Honest SMS outcome from the API — no synthetic "sent" success. */
export type BroadcastSmsStatus = "not_requested" | "queued" | "failed";

export interface Broadcast {
  id: UUID;
  ispId: UUID;
  type: NotificationItem["type"];
  title: string;
  body: string;
  segment: BroadcastSegment;
  channels: BroadcastChannel[];
  recipientCount: number;
  smsStatus?: BroadcastSmsStatus;
  smsError?: string | null;
  createdById: UUID | null;
  createdByName: string | null;
  createdAt: string;
}

export interface BroadcastSendInput {
  type: NotificationItem["type"];
  title: string;
  body: string;
  segment: BroadcastSegment;
  channels?: BroadcastChannel[];
  templateId?: UUID | null;
}

// ---------------------------------------------------------------- tickets

export interface TicketListQuery {
  page?: number;
  limit?: number;
  status?: TicketStatus;
  priority?: TicketPriority;
  customerId?: UUID;
  search?: string;
}

// ---------------------------------------------------------------- client

export const adminApi = {
  // Customers
  pageCustomers: (q: CustomerListQuery = {}) => api.page<CustomerListItem>("/customers", { ...q }),
  /** First page (≤100) of customers, optionally filtered by search. */
  listCustomers: (search?: string) => api.list<CustomerListItem>("/customers", { search }),
  createCustomer: (input: CustomerInput) => api.post<Customer & { invoice: Invoice | null }>("/customers", input),
  getCustomer: (id: UUID) => api.get<CustomerDetail>(`/customers/${id}`),
  /** Set when mail to this customer's address came back or was reported as spam. */
  getEmailStatus: (id: UUID) => api.get<{ problem: { reason: string; message: string; since: string } | null }>(`/customers/${id}/email-status`),
  updateCustomer: (id: UUID, patch: Partial<Omit<CustomerInput, "planId">>) => api.patch<Customer>(`/customers/${id}`, patch),
  /** `suspensionReason` is required to suspend; `reason` is a free note for staff. */
  setCustomerStatus: (id: UUID, status: "active" | "suspended", reason?: string, suspensionReason?: SuspensionReason) =>
    api.patch<Customer>(`/customers/${id}/status`, {
      status,
      ...(reason ? { reason } : {}),
      ...(suspensionReason ? { suspensionReason } : {}),
    }),
  deleteCustomer: (id: UUID) => api.del(`/customers/${id}`),
  adjustCredit: (id: UUID, amount: number, note: string) =>
    api.post<{ balance: number; settledInvoices: UUID[] }>(`/customers/${id}/credit`, { amount, note }),
  /** Raises an invoice for the new plan; service switches when it's paid. */
  changePlan: (id: UUID, planId: UUID) => api.post<Invoice>(`/customers/${id}/subscription`, { planId }),
  /** Server-priced preview: prorated upgrade now, booked for next period, or full period. */
  quotePlanChange: (id: UUID, planId: UUID) =>
    api.get<PlanChangeQuote>(`/customers/${id}/plan-change/quote?planId=${encodeURIComponent(planId)}`),
  /** Cancels a booked plan change; its price returns to the customer's credit. */
  cancelPlanChange: (id: UUID) => api.del<{ refunded: number }>(`/customers/${id}/plan-change`),
  /** Queue NAS suspend/restore for one service account (also on routerApi). */
  suspendServiceAccount: (id: UUID) =>
    api.post<{ serviceAccount: ServiceAccount; command: RouterCommand }>(`/network/service-accounts/${id}/suspend`),
  restoreServiceAccount: (id: UUID) =>
    api.post<{ serviceAccount: ServiceAccount; command: RouterCommand }>(`/network/service-accounts/${id}/restore`),

  // Plans
  listPlans: () => api.list<Plan>("/plans"),
  createPlan: (input: PlanInput) => api.post<Plan>("/plans", input),
  updatePlan: (id: UUID, patch: Partial<PlanInput>) => api.patch<Plan>(`/plans/${id}`, patch),
  deletePlan: (id: UUID) => api.del(`/plans/${id}`),
  planAllowlist: (id: UUID) => api.list<{ id: UUID; fullName: string; accountNumber: string }>(`/plans/${id}/allowlist`),
  setPlanAllowlist: (id: UUID, customerIds: UUID[]) => api.put<unknown>(`/plans/${id}/allowlist`, { customerIds }),
  /** Exactly what a customer would see in one channel ("view catalogue as"). */
  customerCatalog: (id: UUID, channel: PackageChannel = "app") => api.list<Plan>(`/customers/${id}/catalog`, { channel }),
  planOverrides: (id: UUID) => api.get<PlanOverrides>(`/customers/${id}/plan-overrides`),
  setPlanOverrides: (id: UUID, o: PlanOverrides) => api.put<PlanOverrides>(`/customers/${id}/plan-overrides`, o),
  planChanges: (id: UUID) => api.list<PlanChangeRow>(`/customers/${id}/plan-changes`),

  // Service policies (§24, §27)
  servicePolicies: () => api.get<ServicePolicies>("/tenant/service-policies"),
  setServicePolicies: (p: Partial<ServicePolicies>) => api.put<ServicePolicies>("/tenant/service-policies", p),
  previewUsernames: (type: "pppoe" | "hotspot", policy: CredentialPolicy) =>
    api.post<{ samples: { username: string; password: string }[]; warning: string | null }>("/tenant/service-policies/username-preview", { type, policy }),

  // Payments
  pagePayments: (q: PaymentListQuery = {}) => api.page<AdminPayment>("/payments", { ...q }),
  /** Dedicated unmatched C2B/Till suspense queue (customerId null, pending allocation). */
  pageSuspensePayments: (q: { page?: number; limit?: number; search?: string } = {}) =>
    api.page<AdminPayment>("/payments/suspense", { ...q }),
  exportPaymentsCsv: (q: Omit<PaymentListQuery, "page" | "limit"> = {}) => api.text("/payments/export.csv", { ...q }),
  recordManualPayment: (input: ManualPaymentInput) => api.post<Payment>("/payments/manual", input),
  importStatement: (csv: string, provider: "mpesa" | "bank") =>
    api.post<StatementImportSummary>("/payments/statements/import", { csv, provider }),
  approvePayment: (id: UUID, input: { customerId?: UUID; amount?: number; note?: string } = {}) =>
    api.post<Payment>(`/payments/${id}/approve`, input),
  rejectPayment: (id: UUID, reason: string) => api.post<Payment>(`/payments/${id}/reject`, { reason }),

  pageHeldPayments: (q: { page?: number; limit?: number } = {}) => api.page<HeldPayment>("/payments/held", { ...q }),
  decideHeldPayment: (id: UUID, input: { decision: HeldDecision; note?: string }) => api.post<Payment>(`/payments/${id}/held`, input),
  movePayment: (id: UUID, input: { customerId: UUID; reason: string; fromCustomerId?: UUID }) => api.post<Payment>(`/payments/${id}/move`, input),
  paymentDuplicates: (q: { page?: number; limit?: number } = {}) => api.get<PaymentDuplicates>("/finance/payment-duplicates", { ...q }),

  // Reversals (maker-checker: a different staff member must approve/reject)
  requestReversal: (paymentId: UUID, input: { amount?: number; reason: string }) =>
    api.post<ReversalRequest>(`/payments/${paymentId}/reversals`, input),
  pageReversals: (q: { page?: number; limit?: number; status?: ReversalStatus } = {}) =>
    api.page<ReversalRequest>("/payments/reversals", { ...q }),
  approveReversal: (id: UUID, note?: string) => api.post<ReversalRequest>(`/payments/reversals/${id}/approve`, note ? { note } : {}),
  rejectReversal: (id: UUID, reason: string) => api.post<ReversalRequest>(`/payments/reversals/${id}/reject`, { reason }),
  completeReversal: (id: UUID, reference: string) => api.post<ReversalRequest>(`/payments/reversals/${id}/complete`, { reference }),

  // Tenant settings
  getSettings: () => api.get<TenantConfig>("/tenant/config"),
  updateSettings: (patch: TenantConfigPatch) => api.patch<TenantConfig>("/tenant/config", patch),
  listCollectionAccounts: () => api.list<CollectionAccount>("/tenant/collection-accounts"),
  createCollectionAccount: (input: CollectionAccountInput) => api.post<CollectionAccount>("/tenant/collection-accounts", input),
  updateCollectionAccount: (id: UUID, patch: Partial<CollectionAccountInput>) =>
    api.patch<CollectionAccount>(`/tenant/collection-accounts/${id}`, patch),
  registerC2b: (id: UUID) =>
    api.post<{ ok: boolean; message: string }>(`/tenant/collection-accounts/${id}/register-c2b`),
  testCollectionAccount: (id: UUID) => api.post<{ ok: boolean; message: string }>(`/tenant/collection-accounts/${id}/test`),
  /** Create/update return the full, refreshed list. */
  listBankAccounts: () => api.list<BankAccount>("/tenant/bank-accounts"),
  createBankAccount: async (input: BankAccountInput) => (await api.post<Page<BankAccount>>("/tenant/bank-accounts", input)).data,
  updateBankAccount: async (id: UUID, input: BankAccountInput) => (await api.put<Page<BankAccount>>(`/tenant/bank-accounts/${id}`, input)).data,
  deleteBankAccount: (id: UUID) => api.del(`/tenant/bank-accounts/${id}`),

  // Custom domains (white-label)
  listDomains: () => api.list<CustomDomain>("/tenant/domains"),
  addDomain: (hostname: string) => api.post<CustomDomain>("/tenant/domains", { hostname }),
  verifyDomain: (id: UUID) => api.post<CustomDomain>(`/tenant/domains/${id}/verify`),
  deleteDomain: (id: UUID) => api.del(`/tenant/domains/${id}`),

  // Analytics
  kpis: () => api.get<AdminKPIs>("/analytics/admin"),

  // Broadcasts
  listBroadcasts: () => api.list<Broadcast>("/broadcasts", { limit: 50 }),
  sendBroadcast: (input: BroadcastSendInput) => api.post<Broadcast>("/broadcasts", input),

  // Message templates
  listMessageTemplates: () => api.list<MessageTemplate>("/message-templates"),
  createMessageTemplate: (input: { name: string; body: string; channel?: "sms" | "in_app" }) =>
    api.post<MessageTemplate>("/message-templates", { ...input, eventKey: "broadcast" }),
  updateMessageTemplate: (id: UUID, patch: { body?: string; active?: boolean; name?: string }) =>
    api.patch<MessageTemplate>(`/message-templates/${id}`, patch),
  deleteMessageTemplate: (id: UUID) => api.del(`/message-templates/${id}`),
  previewMessageTemplate: (input: { body: string; vars?: Record<string, string> }) =>
    api.post<{ preview: string; vars: string[]; eventKeys: string[] }>("/message-templates/preview", input),
  messageTemplateMeta: () =>
    api.get<{ eventKeys: string[]; systemEventKeys: string[]; vars: string[] }>("/message-templates/meta"),

  /** Multipart logo upload → stores key + public URL on tenant branding. */
  uploadLogo: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return api.upload<TenantConfig>("/tenant/logo", fd);
  },

  // Tickets
  listTickets: (q: TicketListQuery = {}) => api.list<Ticket>("/tickets", { ...q }),
  /** Moving to resolved/closed additionally requires tickets.resolve. */
  updateTicket: (id: UUID, patch: { status?: TicketStatus; priority?: TicketPriority }) => api.patch<Ticket>(`/tickets/${id}`, patch),

  // Prepaid SMS credits
  getMessagingCredits: () =>
    api.get<{
      tenantId: UUID;
      balanceSegments: number;
      lowThreshold: number;
      priceKesPerSegment: number;
      lowBalance: boolean;
      updatedAt: string;
    }>("/messaging/credits"),
  listMessagingLedger: (q: { page?: number; limit?: number } = {}) =>
    api.page<{
      id: UUID;
      direction: "credit" | "debit";
      reason: string;
      segments: number;
      kesAmount: number;
      balanceAfter: number;
      note: string | null;
      createdAt: string;
    }>("/messaging/credits/ledger", { ...q }),
  listDeliveryLogs: (q: { page?: number; limit?: number; channel?: "sms" | "email"; status?: string } = {}) =>
    api.page<{
      id: UUID;
      channel: "sms" | "email";
      messageClass: string;
      toMasked: string;
      segments: number;
      status: string;
      provider: string | null;
      providerMessageId: string | null;
      error: string | null;
      createdAt: string;
    }>("/messaging/delivery-logs", { ...q }),
  estimateSms: (message: string, recipientCount = 1) =>
    api.post<{
      encoding: "gsm7" | "ucs2";
      chars: number;
      segments: number;
      charsPerSegment: number;
      recipientCount: number;
      totalSegments: number;
    }>("/messaging/credits/estimate", { message, recipientCount }),
  requestSmsRecharge: (input: { segmentsRequested?: number; note?: string } = {}) =>
    api.post<{
      ok: boolean;
      balanceSegments: number;
      segmentsRequested: number;
      estimatedKes: number;
      priceKesPerSegment: number;
      message: string;
    }>("/messaging/credits/recharge-request", input),

  // ISP → NetPort SaaS billing
  getSaasNotice: () => api.get<SaasBillingNotice>("/saas-billing/notice"),
  getSaasBilling: () => api.get<SaasBillingSummary>("/saas-billing"),
  stkPrepay: (b: { months: number; phone: string }) => api.post<SaasStkStarted>("/saas-billing/prepay/stk", b),
  checkoutPrepay: (months: number) => api.post<SaasCheckout>("/saas-billing/prepay/checkout", { months }),
  claimPrepay: (b: { months: number; provider: "mpesa" | "bank"; reference: string; note?: string }) => api.post<SaasPlatformPayment>("/saas-billing/prepay/claim", b),
  claimSaasInvoice: (invoiceId: string, input: { provider: "mpesa" | "bank"; reference: string; note?: string }) =>
    api.post<SaasPlatformPayment>(`/saas-billing/invoices/${invoiceId}/claim`, input),
  stkSaasInvoice: (invoiceId: string, phone: string) =>
    api.post<SaasStkStarted>(`/saas-billing/invoices/${invoiceId}/stk`, { phone }),
  estimateSmsCredits: (amountKes: number) =>
    api.post<{ segments: number; priceKesPerSegment: number; estimatedKes: number; balanceSegments: number }>(
      "/saas-billing/sms-credits/estimate",
      { amountKes },
    ),
  claimSmsCredits: (input: { amountKes: number; provider: "mpesa" | "bank"; reference: string; note?: string }) =>
    api.post<SaasPlatformPayment>("/saas-billing/sms-credits/claim", input),
  stkSmsCredits: (input: { amountKes: number; phone: string }) =>
    api.post<SaasStkStarted>("/saas-billing/sms-credits/stk", input),
  getSaasPayment: (id: string) => api.get<SaasPlatformPayment>(`/saas-billing/payments/${id}`),
  claimSaasPayment: (id: string, input: { reference: string; note?: string }) =>
    api.post<SaasPlatformPayment>(`/saas-billing/payments/${id}/claim`, input),
  listSaasPayments: () => api.page<SaasPlatformPayment>("/saas-billing/payments"),
  checkoutSaasInvoice: (invoiceId: string) =>
    api.post<SaasCheckout>(`/saas-billing/invoices/${invoiceId}/checkout`, {}),
  checkoutSmsCredits: (amountKes: number) => api.post<SaasCheckout>("/saas-billing/sms-credits/checkout", { amountKes }),
  checkoutAiCredits: (amountKes: number) => api.post<SaasCheckout>("/saas-billing/ai-credits/checkout", { amountKes }),
  stkAiCredits: (input: { amountKes: number; phone: string }) => api.post<SaasStkStarted>("/saas-billing/ai-credits/stk", input),
  claimAiCredits: (input: { amountKes: number; provider: "mpesa" | "bank"; reference: string; note?: string }) =>
    api.post<SaasPlatformPayment>("/saas-billing/ai-credits/claim", input),
  confirmSaasCheckout: (reference: string) =>
    api.post<{ status: "paid" | "pending" | "failed" }>(`/saas-billing/checkout/${encodeURIComponent(reference)}/confirm`, {}),
};

/** An M-Pesa prompt that was sent: follow it by `id`. */
export type SaasStkStarted = SaasPlatformPayment & { customerMessage?: string };

export interface SaasCheckout {
  paymentId: string;
  reference: string;
  url: string;
  amountKes: number;
}

export interface SaasReceivingPublic {
  mpesaEnabled: boolean;
  mpesaInstrument: "paybill" | "till";
  mpesaShortcode: string | null;
  mpesaTillNumber: string | null;
  mpesaAccountLabel: string | null;
  collectionMode: "instructions_only" | "stk_live";
  stkAvailable: boolean;
  checkoutAvailable: boolean;
  bankEnabled: boolean;
  bankName: string | null;
  bankAccountName: string | null;
  bankAccountNumber: string | null;
  bankBranch: string | null;
  instructionsNote: string | null;
  defaultSmsKesPerSegment: number;
  payHint?: string;
}

/** What the console shows on every page: a bill to pay, or the trial's last days. */
export interface SaasBillingNotice {
  bill: { id: string; number: string; amountKes: number; overdue: boolean; dueAt: string; pauseAt: string } | null;
  trial: { endsAt: string; firstBillAt: string } | null;
}

export interface SaasBillingSummary {
  tenant: {
    id: string;
    name: string;
    slug: string;
    status: string;
    planTier: string;
    pendingPlanTier: string | null;
    billingPeriodEnd: string | null;
    trialEndsAt: string | null;
    /** The day the next bill comes, for the month used by then. */
    nextBillAt: string;
    /** Start of what "so far" counts: this billing month, or joining while on the trial. */
    periodStart: string;
    suspendedAt: string | null;
    scheduledPurgeAt: string | null;
    suspendedReason: string | null;
    billingModel: PlatformBillingModel;
    billingRateKes: number;
    billingPercentBps: number;
    billingMinimumKes: number;
    billingVolume: { from: number; rateKes: number } | null;
    activeSubscribers: number;
    homeSubscribers: number;
    /** Hotspot sales since periodStart. */
    hotspotKes: number;
    /** Since periodStart, by the invoice rules. */
    estimatedNextKes: number;
    /** A private deal agreed with NetPort: its name and terms, shown as written. */
    customPlanName: string | null;
    customTerms: string | null;
    customPriceUntil: string | null;
    customPriceActive: boolean;
  };
  /** Pay 3, 6 or 12 months ahead at a discount; null on a trial or a free plan. */
  prepay: { baseMonthlyKes: number; options: PrepayOption[] } | null;
  plan: TenantPlan | null;
  plans: TenantPlan[];
  openInvoice: {
    id: string;
    number: string;
    amountKes: number;
    status: string;
    dueAt: string;
    issuedAt: string;
  } | null;
  invoices: {
    id: string;
    number: string;
    amountKes: number;
    status: string;
    dueAt: string;
    issuedAt: string;
    paidAt: string | null;
    method: string | null;
    reference: string | null;
    notes: string | null;
    kind: "advance" | "monthly";
    creditAppliedKes: number;
  }[];
  sms: {
    balanceSegments: number;
    priceKesPerSegment: number;
    lowThreshold: number;
    lowBalance: boolean;
    /** Verified gateways of the ISP's own: NetPort credits are then only a fallback. */
    ownGateways: number;
    platformFallback: boolean;
    minTopUpKes: number;
  };
  ai: { balanceKes: number; keyMode: "managed" | "byo"; minTopUpKes: number };
  receiving: SaasReceivingPublic;
  /** Paid in advance and not used by a bill yet. */
  creditKes: number;
  locked: boolean;
}

export interface PrepayOption {
  months: 3 | 6 | 12;
  payKes: number;
  creditKes: number;
  saveKes: number;
}

export interface SaasPlatformPayment {
  id: string;
  kind: "saas_invoice" | "sms_credits" | "plan_start" | "ai_credits" | "prepay";
  status: "pending_approval" | "processing" | "success" | "failed" | "rejected";
  method: string;
  provider: string;
  amountKes: number;
  segments?: number;
  providerReceipt?: string;
  createdAt: string;
}
