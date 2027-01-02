/** Staff home screens (MASTER_PLAN §7) and customer control (§23). */
import { api } from "./api";
import type { UUID } from "./types";

export interface TodayData {
  timezone: string;
  mode: "setup" | "operate";
  setup: { paybillVerified: boolean; routerConnected: boolean; packageReady: boolean; testPayment: boolean; brandReady?: boolean; smsReady?: boolean; teamReady?: boolean };
  generatedAt: string;
  money?: {
    today: number;
    sameTimeLastWeek: number;
    payments: number;
    byRail: { rail: string; provider: string; amount: number; count: number }[];
    recent: { id: UUID; amount: number; method: string; provider: string; receipt: string | null; paid_at: string; customer: string | null; customer_id: UUID | null }[];
    suspense: { count: number; amount: number };
  };
  online?: { hotspot: number; pppoe: number; pppoeActive: number; last24h: { at: string; n: number }[] };
  network?: {
    routersOnline: number;
    routersTotal: number;
    offlineRouters: { id: UUID; name: string; last_seen_at: string | null }[];
    /** Open outages, worst first (§8.2). */
    openIncidents: {
      id: UUID;
      number: number;
      title: string;
      status: "suspected" | "confirmed" | "mitigating";
      severity: "minor" | "major" | "critical";
      affected_count: number;
      started_at: string;
      customer_impact: boolean;
    }[];
  };
  sales?: { hotspotSold: number; vouchersRedeemed: number; newCustomers: number };
  renewals?: { expiringToday: number; expiringTomorrow: number; canRemind: boolean };
  support?: { open: number; slaBreached: number; mine: number; oldestWaitingSince: string | null };
  balances?: { sms: { balanceKes: number; low: boolean } | null; saasInvoice: { amount: number; dueAt: string | null } | null };
  approvals?: { waiting: number };
  security?: { staffWithoutMfa: number; credentialRevealsToday: number };
}

export interface SearchHit {
  type: "customer" | "payment";
  customerId: UUID | null;
  title: string;
  subtitle: string;
  matched: string;
}

export interface PaidNotOnline {
  customerId: UUID;
  name: string;
  accountNumber: string;
  phone: string;
  paidAt: string;
  amount: number;
  receipt: string | null;
  lastSeenAt: string | null;
}

export type RemindWindow = "today" | "tomorrow";
export interface RemindEstimate {
  recipients: number;
  segmentsEach: number;
  totalSegments: number;
  /** Null: the ISP's own gateway sends it, NetPort charges nothing. */
  kes: number | null;
  balanceKes: number | null;
  /** When sending leaves the message balance low, or cannot be paid. */
  balanceWarning?: string | null;
  sample: string | null;
}

export type ExtendReason = "goodwill" | "outage" | "promo" | "correction";
export type ExtendInput =
  | { amount: number; unit: "hours" | "days"; reason: ExtendReason; note?: string }
  | { until: string; reason: ExtendReason; note?: string };
export type ExtendResult =
  | { status: "applied"; expiresAt: string; seconds: number; reconnected: boolean }
  | { status: "pending_approval"; approvalId: UUID; message: string };

export interface Approval {
  id: UUID;
  kind: "extend" | "credit";
  status: "requested" | "approved" | "rejected" | "cancelled" | "expired";
  customerId: UUID | null;
  customerName: string | null;
  accountNumber: string | null;
  seconds: number;
  duration: string;
  /** Credit: what is added, or taken off when below zero. */
  amountKes: number | null;
  reason: string;
  note: string | null;
  requestedBy: string | null;
  requestedById: UUID;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

/** Credit one person may give, or take off, by hand per day without a second person. */
export interface CreditLimit {
  limitKes: number;
  givenTodayKes: number;
  takenTodayKes: number;
  /** Only the owner. */
  canChange: boolean;
}

export interface CustomerSession {
  id: UUID;
  username: string | null;
  framedIp: string | null;
  mac: string | null;
  startedAt: string;
  updatedAt: string;
  stoppedAt: string | null;
  sessionSeconds: number | null;
  inputBytes: number | null;
  outputBytes: number | null;
  terminateCause: string | null;
  nasName: string | null;
  live: boolean;
}

export type TimelineKind = "payment" | "invoice" | "ticket" | "message" | "change" | "session";
export interface TimelineItem {
  id: string;
  at: string;
  kind: TimelineKind;
  title: string;
  detail: string | null;
  actor: string | null;
  tone: string;
}

export const controlApi = {
  today: () => api.get<TodayData>("/dashboard/today"),
  search: async (q: string) => (await api.get<{ data: SearchHit[] }>("/search", { q })).data,
  paidNotOnline: async () => (await api.get<{ data: PaidNotOnline[] }>("/dashboard/paid-not-online")).data,
  remindEstimate: (window: RemindWindow) => api.get<RemindEstimate>("/dashboard/renewals/remind-estimate", { window }),
  remindAll: (window: RemindWindow) => api.post<{ sent: number; skipped: number }>("/dashboard/renewals/remind", { window }),

  extend: (customerId: UUID, input: ExtendInput) => api.post<ExtendResult>(`/customers/${customerId}/extend`, input),
  approvals: async (status: "requested" | "all" = "requested") => (await api.get<{ data: Approval[] }>("/approvals", { status })).data,
  creditLimit: () => api.get<CreditLimit>("/approvals/credit-limit"),
  setCreditLimit: (limitKes: number) => api.put<CreditLimit>("/approvals/credit-limit", { limitKes }),
  approve: (id: UUID, note?: string) => api.post<{ status: "approved" }>(`/approvals/${id}/approve`, note ? { note } : {}),
  reject: (id: UUID, note?: string) => api.post<{ status: "rejected" }>(`/approvals/${id}/reject`, note ? { note } : {}),
  cancelApproval: (id: UUID) => api.post<{ status: "cancelled" }>(`/approvals/${id}/cancel`),

  reveal: (accountId: UUID, reason: string) => api.post<{ username: string; password: string }>(`/service-accounts/${accountId}/reveal`, { reason }),
  setCredential: (accountId: UUID, input: { password?: string; disconnect?: boolean }) =>
    api.post<{ username: string; generatedPassword?: string; sessionsEnded: number }>(`/service-accounts/${accountId}/password`, input),
  portalPassword: (customerId: UUID, mode: "link" | "temporary") =>
    api.post<{ sent: true; channel: "sms" | "email" }>(`/customers/${customerId}/portal-password`, { mode }),

  sessions: async (customerId: UUID) => (await api.get<{ data: CustomerSession[] }>(`/customers/${customerId}/sessions`)).data,
  kick: (customerId: UUID, sessionId: UUID) => api.post<{ acked: boolean }>(`/customers/${customerId}/sessions/${sessionId}/kick`),
  timeline: (customerId: UUID, opts: { before?: string; kinds?: TimelineKind[] } = {}) =>
    api.get<{ data: TimelineItem[]; nextBefore: string | null }>(`/customers/${customerId}/timeline`, {
      before: opts.before,
      kinds: opts.kinds?.length ? opts.kinds.join(",") : undefined,
    }),
};
