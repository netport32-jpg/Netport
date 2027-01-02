/**
 * Platform-owner console API (backend/src/platform). Every route requires a platform_owner session.
 * List endpoints return every row in one `{ data, meta }` envelope and their query schemas are
 * strict, so no `limit`/`page` params are sent (except `/platform/audit` and `/platform/security`, which accept `limit`).
 */
import type { SmsWallet } from "@/lib/messages-api";
import { api } from "./api";
import type {
  CreateInvoiceInput,
  CreateTenantInput,
  DunningRule,
  DunningRuleInput,
  GenerateMonthlyInvoicesResult,
  ListInvoicesQuery,
  ListTenantsQuery,
  PlatformAuditEntry,
  PlatformInvoice,
  PlatformMetrics,
  FeedbackKind,
  FeedbackStatus,
  NetportFeedback,
  PlatformMoney,
  PlatformOwner,
  PlatformPaymentMethod,
  PlatformRole,
  TenantDiagnostics,
  PlatformSecurityEvent,
  Tenant,
  TenantBillingOverrideInput,
  TenantPlan,
  TenantPlanTier,
  TenantUser,
  UpdatePlatformPlanInput,
  UpdateTenantInput,
} from "./platform-types";

const rows = async <T>(path: string, query?: Parameters<typeof api.get>[1]) => (await api.page<T>(path, query)).data;
const enc = encodeURIComponent;

export type TenantWallet = SmsWallet & { tenantId: string };

/** One fault at one ISP, still going on. */
export interface IspProblem {
  key: string;
  area: "payments" | "sms" | "email" | "routers" | "jobs" | "sign_in" | "tax";
  level: "urgent" | "warning";
  title: string;
  since: string | null;
  times: number | null;
  customers: number | null;
  next: string;
  everyone?: boolean;
}

export const platformApi = {
  // ---------- catalogue & metrics ----------
  listPlans: () => rows<TenantPlan>("/platform/plans"),
  updatePlan: (id: TenantPlanTier, patch: UpdatePlatformPlanInput) =>
    api.patch<TenantPlan>(`/platform/plans/${enc(id)}`, patch),
  metrics: () => api.get<PlatformMetrics>("/platform/metrics"),

  // ---------- tenants ----------
  /** `includeDeleted` is coerced server-side, so "false" would read as true: only send it when set. */
  listTenants: (q: ListTenantsQuery = {}) =>
    rows<Tenant>("/platform/tenants", { status: q.status, search: q.search?.trim(), includeDeleted: q.includeDeleted || undefined }),
  exportTenantsCsv: () => api.text("/platform/tenants/export.csv"),
  getTenant: (id: string) => api.get<Tenant>(`/platform/tenants/${enc(id)}`),
  createTenant: (input: CreateTenantInput) => api.post<Tenant>("/platform/tenants", input),
  updateTenant: (id: string, patch: UpdateTenantInput) => api.patch<Tenant>(`/platform/tenants/${enc(id)}`, patch),
  changePlan: (id: string, planTier: TenantPlanTier) => api.post<Tenant>(`/platform/tenants/${enc(id)}/plan`, { planTier }),
  setBillingOverride: (id: string, input: TenantBillingOverrideInput) =>
    api.post<Tenant>(`/platform/tenants/${enc(id)}/billing-override`, input),
  suspendTenant: (id: string, reason: string) => api.post<Tenant>(`/platform/tenants/${enc(id)}/suspend`, { reason }),
  reactivateTenant: (id: string) => api.post<Tenant>(`/platform/tenants/${enc(id)}/reactivate`),
  deleteTenant: (id: string) => api.del(`/platform/tenants/${enc(id)}`),
  /** Undo a delete within 30 days, before the data is erased. */
  allowSecondIsp: (id: string) => api.post<Tenant>(`/platform/tenants/${enc(id)}/allow-second-isp`),
  markDemo: (id: string, input: { reason: string; smsNumbers: string[] }) => api.post<{ state: "marked" | "waiting"; tenant: Tenant }>(`/platform/tenants/${enc(id)}/demo`, input),
  demoStep: (id: string, step: "approve" | "refuse" | "end") => api.post<Tenant>(`/platform/tenants/${enc(id)}/demo/${step}`),
  setDemoNumbers: (id: string, smsNumbers: string[]) => api.put<Tenant>(`/platform/tenants/${enc(id)}/demo/numbers`, { smsNumbers }),
  restoreTenant: (id: string) => api.post<Tenant>(`/platform/tenants/${enc(id)}/restore`),
  listTenantUsers: (id: string) => rows<TenantUser>(`/platform/tenants/${enc(id)}/users`),

  // ---------- billing (NetPort → ISP, KES) ----------
  listInvoices: (q: ListInvoicesQuery = {}) => rows<PlatformInvoice>("/platform/invoices", { ...q }),
  createInvoice: (input: CreateInvoiceInput) => api.post<PlatformInvoice>("/platform/invoices", input),
  markInvoicePaid: (id: string, method: PlatformPaymentMethod, reference: string) =>
    api.post<PlatformInvoice>(`/platform/invoices/${enc(id)}/mark-paid`, { method, reference }),
  voidInvoice: (id: string) => api.post<PlatformInvoice>(`/platform/invoices/${enc(id)}/void`),
  runAutoSuspend: (graceDays = 30) => api.post<{ suspended: Tenant[] }>("/platform/billing/auto-suspend", { graceDays }),
  /** Bills for every ISP whose month has ended and isn't billed yet; also replaces a voided bill. Drafts while invoiceReview is on. */
  generateMonthlyInvoices: () => api.post<GenerateMonthlyInvoicesResult>("/platform/billing/generate-monthly"),

  // ---------- dunning ----------
  listDunningRules: () => rows<DunningRule>("/platform/dunning-rules"),
  upsertDunningRule: async (rule: DunningRuleInput) => (await api.put<{ data: DunningRule[] }>("/platform/dunning-rules", rule)).data,
  deleteDunningRule: async (id: string) => (await api.del<{ data: DunningRule[] }>(`/platform/dunning-rules/${enc(id)}`)).data,
  runDunning: () => api.post<{ actions: number }>("/platform/billing/dunning/run"),

  // ---------- audit, security & owners ----------
  listAudit: (limit = 100) => rows<PlatformAuditEntry>("/platform/audit", { limit }),
  listSecurityEvents: (limit = 100) => rows<PlatformSecurityEvent>("/platform/security", { limit }),
  listOwners: () => rows<PlatformOwner>("/platform/owners"),
  inviteOwner: (input: { email: string; fullName: string; role: PlatformRole }) =>
    api.post<Pick<PlatformOwner, "id" | "email" | "fullName" | "status" | "role">>("/platform/owners/invite", input),
  updateOwner: (id: string, patch: { role?: PlatformRole; status?: "active" | "disabled" }) => api.patch<PlatformOwner>(`/platform/owners/${enc(id)}`, patch),

  // ---------- owner insights ----------
  money: () => api.get<PlatformMoney>("/platform/money"),
  tenantProblems: (id: string) => api.get<{ problems: IspProblem[]; checkedAt: string; notChecked: string[] }>(`/platform/tenants/${enc(id)}/problems`),
  tenantDiagnostics: (id: string, days = 7) => api.get<TenantDiagnostics>(`/platform/tenants/${enc(id)}/diagnostics`, { days }),
  exportTenantZip: (id: string) => api.blob(`/platform/tenants/${enc(id)}/export.zip`),

  // ---------- feedback from ISPs ----------
  listFeedback: (q: { status?: FeedbackStatus; kind?: FeedbackKind } = {}) =>
    api.get<{ data: NetportFeedback[]; counts: Partial<Record<FeedbackStatus, number>> }>("/platform/feedback", q),
  respondFeedback: (id: string, patch: { status?: FeedbackStatus; reply?: string | null }) => api.patch<NetportFeedback>(`/platform/feedback/${enc(id)}`, patch),

  // ISPs' message balances
  getTenantMessaging: (id: string) => api.get<TenantWallet>(`/platform/tenants/${enc(id)}/messaging`),
  creditTenantMessaging: (id: string, input: { amountKes: number; note?: string }) => api.post<{ balanceKes: number; amountKes: number }>(`/platform/tenants/${enc(id)}/messaging/credit`, input),
  debitTenantMessaging: (id: string, input: { amountKes: number; note?: string }) => api.post<{ balanceKes: number; amountKes: number }>(`/platform/tenants/${enc(id)}/messaging/debit`, input),
  setTenantMessagingPricing: (id: string, patch: { priceKes?: number; lowBalanceKes?: number }) => api.patch<TenantWallet>(`/platform/tenants/${enc(id)}/messaging/pricing`, patch),
  messagingUsage: (q: { tenantId?: string; from?: string; to?: string } = {}) =>
    api.get<{ tenantId: string; segments: number; kesAmount: number; entries: number }[]>("/platform/messaging/usage", q),

  // Receiving methods (Till / bank for ISP → NetPort)
  getReceiving: () => api.get<PlatformReceivingOwner>("/platform/receiving"),
  updateReceiving: (patch: Partial<PlatformReceivingUpdate>) =>
    api.put<PlatformReceivingOwner>("/platform/receiving", patch),

  listPlatformPayments: (q: { tenantId?: string; status?: string; kind?: string } = {}) =>
    rows<PlatformIspPayment>("/platform/payments", q),
  approvePlatformPayment: (id: string, note?: string) =>
    api.post<PlatformIspPayment>(`/platform/payments/${enc(id)}/approve`, { note }),
  rejectPlatformPayment: (id: string, reason: string) =>
    api.post<PlatformIspPayment>(`/platform/payments/${enc(id)}/reject`, { reason }),
  runSaasLifecycle: () => api.post<Record<string, unknown>>("/platform/billing/lifecycle/run"),
  extendTenantGrace: (id: string, extraDays = 14) =>
    api.post<{ scheduledPurgeAt: string; status: string } | null>(`/platform/tenants/${enc(id)}/extend-grace`, { extraDays }),
  cancelTenantPurge: (id: string) => api.post(`/platform/tenants/${enc(id)}/cancel-purge`),
};

export interface PlatformReceivingOwner {
  mpesaEnabled: boolean;
  mpesaInstrument: "paybill" | "till";
  mpesaShortcode: string | null;
  mpesaTillNumber: string | null;
  mpesaAccountLabel: string | null;
  collectionMode: "instructions_only" | "stk_live";
  stkAvailable: boolean;
  bankEnabled: boolean;
  bankName: string | null;
  bankAccountName: string | null;
  bankAccountNumber: string | null;
  bankBranch: string | null;
  instructionsNote: string | null;
  defaultSmsKesPerSegment: number;
  suspendAfterDays: number;
  suspensionGraceDays: number;
  /** Month-end invoices wait as drafts until approved. */
  invoiceReview: boolean;
  credentialMode: "platform_app" | "own_app";
  environment: "sandbox" | "production";
  credentials: {
    consumerKey: { configured: boolean; last4: string | null };
    consumerSecret: { configured: boolean };
    passkey: { configured: boolean; last4: string | null };
    usingEnvPlatformApp: boolean;
  };
  webhookCallbackUrl: string;
  checkoutAvailable: boolean;
  paystack: { enabled: boolean; configured: boolean; last4: string | null; webhookUrl: string };
}

export type PlatformReceivingUpdate = {
  mpesaEnabled?: boolean;
  mpesaInstrument?: "paybill" | "till";
  mpesaShortcode?: string | null;
  mpesaTillNumber?: string | null;
  mpesaAccountLabel?: string | null;
  collectionMode?: "instructions_only" | "stk_live";
  credentialMode?: "platform_app" | "own_app";
  environment?: "sandbox" | "production";
  consumerKey?: string | null;
  consumerSecret?: string | null;
  passkey?: string | null;
  clearConsumerKey?: boolean;
  clearConsumerSecret?: boolean;
  clearPasskey?: boolean;
  bankEnabled?: boolean;
  bankName?: string | null;
  bankAccountName?: string | null;
  bankAccountNumber?: string | null;
  bankBranch?: string | null;
  instructionsNote?: string | null;
  defaultSmsKesPerSegment?: number;
  suspendAfterDays?: number;
  suspensionGraceDays?: 7 | 14 | 30;
  invoiceReview?: boolean;
  rotateWebhookToken?: boolean;
  paystackEnabled?: boolean;
  paystackSecretKey?: string | null;
  clearPaystackSecret?: boolean;
};

export interface PlatformIspPayment {
  id: string;
  tenantId: string;
  tenantName?: string;
  kind: "saas_invoice" | "sms_credits" | "plan_start";
  invoiceId?: string;
  status: string;
  method: string;
  provider: string;
  amountKes: number;
  segments?: number;
  providerReceipt?: string;
  createdAt: string;
  paidAt?: string;
}

// ---------------------------------------------------------------- Resale: NetPort's SMS providers and profit

export interface PlatformSmsProvider {
  id: string;
  provider: string;
  providerName: string;
  name: string;
  priority: number;
  enabled: boolean;
  costKesPerSegment: number;
  senderId: string | null;
  config: Record<string, string>;
  secretsHint: string | null;
  resting: boolean;
  consecutiveFailures: number;
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface SmsProviderInput {
  provider?: string;
  name?: string;
  priority?: number;
  enabled?: boolean;
  costKesPerSegment?: number;
  senderId?: string | null;
  config?: Record<string, string>;
  secrets?: Record<string, string>;
}

interface ProfitTotals { revenueKes: number; costKes: number; profitKes: number }

export interface ResaleProfit {
  days: number;
  sms: ProfitTotals & {
    segments: number;
    tenants: (ProfitTotals & { tenantId: string; name: string; segments: number })[];
    providers: { provider: string; messages: number; segments: number; cost: number }[];
  };
  ai: ProfitTotals & { markup: number; kesPerUsd: number; tenants: (ProfitTotals & { tenantId: string; name: string; conversations: number })[] };
  cashInKes: Partial<Record<"sms_credits" | "ai_credits", { amountKes: number; payments: number }>>;
}

/** SMS left at NetPort's providers, against what ISPs paid for and did not use yet. */
export interface SmsStock {
  providers: { id: string; name: string; enabled: boolean; canAsk: boolean; stockSms: number | null; checkedAt: string | null; error: string | null; failingSince: string | null; lowSms: number | null; low: boolean; unread: boolean }[];
  stockSms: number | null;
  /** In use, but cannot tell what is left. */
  unknown: string[];
  soldKes: number;
  soldSms: number;
  short: boolean;
}

export const resaleApi = {
  listProviders: () =>
    api.get<{
      catalog: { key: string; name: string; docsUrl: string; fields: { key: string; label: string; secret: boolean; required: boolean; help?: string }[]; senderRequired: boolean }[];
      gateways: PlatformSmsProvider[];
      fallback: string;
    }>("/platform/resale/sms-providers"),
  stock: () => api.get<SmsStock>("/platform/resale/sms-stock"),
  refreshStock: () => api.post<SmsStock>("/platform/resale/sms-stock/refresh"),
  setStockLevel: (id: string, lowSms: number | null) => api.put<SmsStock>(`/platform/resale/sms-stock/${encodeURIComponent(id)}/level`, { lowSms }),
  addProvider: (body: SmsProviderInput) => api.post<PlatformSmsProvider>("/platform/resale/sms-providers", body),
  updateProvider: (id: string, body: SmsProviderInput) => api.put<PlatformSmsProvider>(`/platform/resale/sms-providers/${encodeURIComponent(id)}`, body),
  removeProvider: (id: string) => api.del<{ removed: boolean }>(`/platform/resale/sms-providers/${encodeURIComponent(id)}`),
  testProvider: (id: string, to: string) =>
    api.post<{ ok: boolean; error: string | null; providerMessageId: string | null }>(`/platform/resale/sms-providers/${encodeURIComponent(id)}/test`, { to }),
  profit: (days: number) => api.get<ResaleProfit>("/platform/resale/profit", { days }),
};
