/** Sprint 10 (MASTER_PLAN §7.3, §8.2, §11): plan limits, support access, status pages, what's new, ISP health. */
import { api } from "./api";
import type { PlatformInvoice } from "./platform-types";
import type { Session, UUID } from "./types";

// ---------------------------------------------------------------- plan limits and features

export type LimitKey = "customers" | "routers" | "staff" | "sites";
export type LimitState = "ok" | "near" | "over" | "blocked";
export const FEATURE_LABELS = {
  hotspot: "Wi-Fi hotspot routers",
  resellers: "Resellers",
  outage_credits: "Automatic outage credits",
  whatsapp: "WhatsApp",
  ai_agent: "Support assistant",
  android_app: "Branded Android app",
  custom_domain: "Custom domain",
  white_label: "Hide “Powered by NetPort”",
} as const;
export type FeatureKey = keyof typeof FEATURE_LABELS;
export const FEATURE_KEYS = Object.keys(FEATURE_LABELS) as FeatureKey[];
export const LIMIT_LABELS: Record<LimitKey, string> = { customers: "Active subscribers", routers: "Routers", staff: "Staff seats", sites: "Sites" };
export const LIMIT_KEYS = Object.keys(LIMIT_LABELS) as LimitKey[];

export interface PlanLimit {
  key: LimitKey;
  label: string;
  used: number;
  limit: number | null;
  state: LimitState;
}
export interface Entitlements {
  plan: string;
  trial: boolean;
  features: Record<FeatureKey, boolean>;
  limits: PlanLimit[];
}
export const getEntitlements = () => api.get<Entitlements>("/entitlements");
export const entitlementsQuery = { queryKey: ["entitlements"], queryFn: getEntitlements, staleTime: 5 * 60_000 } as const;

/** The limit worth a warning: the closest to (or furthest past) its maximum. "near" needs a limit of 10+. */
export function tightestLimit(limits: PlanLimit[]): PlanLimit | null {
  const rank: Record<LimitState, number> = { ok: 0, near: 1, over: 2, blocked: 3 };
  const hit = limits.filter((l) => l.limit !== null && l.limit >= 10 && l.state !== "ok").sort((a, b) => rank[b.state] - rank[a.state]);
  return hit[0] ?? null;
}

// ---------------------------------------------------------------- support access

export type SupportLevel = "view" | "fix";
export interface SupportGrant {
  id: UUID;
  tenantId: UUID;
  tenantName?: string;
  kind: string;
  level: SupportLevel;
  reason: string | null;
  status: "requested" | "active" | "ended" | "declined";
  requestedBy: string | null;
  decidedBy: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  endedAt: string | null;
  endedBy: string | null;
  usedAt: string | null;
  createdAt: string;
}

export const supportApi = {
  active: () => api.get<{ active: SupportGrant | null; pendingRequests: number }>("/support-access/active"),
  list: () => api.page<SupportGrant>("/support-access").then((r) => r.data),
  grant: (b: { hours: number; level: SupportLevel; reason?: string }) => api.post<SupportGrant>("/support-access", b),
  approve: (id: UUID, b: { hours: number; level: SupportLevel }) => api.post<SupportGrant>(`/support-access/${id}/approve`, b),
  decline: (id: UUID) => api.post<SupportGrant>(`/support-access/${id}/decline`),
  end: (id: UUID) => api.post<SupportGrant>(`/support-access/${id}/end`),
  leave: () => api.post<{ success: true }>("/support-access/session/leave", {}, { noRefresh: true }),
};

export const platformSupportApi = {
  list: (tenantId: UUID) => api.page<SupportGrant>("/platform/support-access", { tenantId }).then((r) => r.data),
  request: (b: { tenantId: UUID; reason: string; level: SupportLevel }) => api.post<SupportGrant>("/platform/support-access", b),
  incident: (b: { tenantId: UUID; reason: string; level: SupportLevel }) => api.post<SupportGrant>("/platform/support-access/incident", b),
  openSession: (id: UUID) => api.post<Session>(`/platform/support-access/${id}/session`),
  end: (id: UUID) => api.post<SupportGrant>(`/platform/support-access/${id}/end`),
};

/**
 * Leaves an ISP console opened with support access. The support session exists only in this tab's
 * memory, so a full page load restores the platform owner's own session from its cookie and drops
 * everything that was loaded from the ISP.
 */
export async function leaveSupportSession(tenantId?: string | null) {
  await supportApi.leave().catch(() => undefined);
  window.location.assign(tenantId ? `/platform/tenants/${tenantId}` : "/platform");
}

// ---------------------------------------------------------------- what's new

export interface ReleaseNote {
  id: string;
  date: string;
  title: string;
  impact: "money" | "routers" | null;
  items: { text: string; link?: string }[];
  isNew: boolean;
}
export interface WhatsNew {
  notes: ReleaseNote[];
  unread: number;
  /** null when the signed-in person can't change it. */
  digest: boolean | null;
}
export const whatsNewApi = {
  list: () => api.get<WhatsNew>("/whats-new"),
  seen: () => api.post<{ success: true }>("/whats-new/seen"),
  setDigest: (enabled: boolean) => api.put<{ digest: boolean }>("/whats-new/digest", { enabled }),
};
export const whatsNewQuery = { queryKey: ["whats-new"], queryFn: whatsNewApi.list, staleTime: 10 * 60_000, retry: false } as const;

// ---------------------------------------------------------------- status pages

export interface IspStatusIncident {
  id: UUID;
  place: string | null;
  resolved: boolean;
  message: string | null;
  startedAt: string;
  resolvedAt: string | null;
  eta: string | null;
  minutes: number;
}
export interface IspStatusPage {
  isp: { name: string; logoUrl: string | null; primaryColor: string | null; supportPhone: string | null; whatsappNumber: string | null };
  state: "ok" | "problem";
  sites: { name: string; state: "ok" | "problem" }[];
  open: IspStatusIncident[];
  history: IspStatusIncident[];
  historyDays: number;
  checkedAt: string;
}

export type StatusSeverity = "maintenance" | "minor" | "major";
export type StatusComponent = "app" | "payments" | "routers" | "messages";
export const STATUS_COMPONENTS: Record<StatusComponent, string> = {
  app: "App and console",
  payments: "M-Pesa payments",
  routers: "Router logins",
  messages: "SMS and WhatsApp",
};
export interface StatusPost {
  id: UUID;
  title: string;
  body: string;
  severity: StatusSeverity;
  components: StatusComponent[];
  startsAt: string;
  resolvedAt: string | null;
  resolution: string | null;
}
export interface PlatformStatus {
  state: "ok" | StatusSeverity;
  components: { key: StatusComponent; state: "ok" | StatusSeverity }[];
  open: StatusPost[];
  planned: StatusPost[];
  history: StatusPost[];
  historyDays: number;
  checkedAt: string;
}
export interface StatusPagePrefs {
  enabled: boolean;
  historyDays: 7 | 30 | 90;
}
export type StatusPostInput = Pick<StatusPost, "title" | "body" | "severity" | "components"> & { startsAt?: string };

export const statusApi = {
  isp: () => api.get<IspStatusPage>("/public/status"),
  platform: () => api.get<PlatformStatus>("/public/status/platform"),
  settings: () => api.get<StatusPagePrefs>("/status-page/settings"),
  saveSettings: (p: StatusPagePrefs) => api.put<StatusPagePrefs>("/status-page/settings", p),
  posts: () => api.page<StatusPost>("/platform/status-posts").then((r) => r.data),
  createPost: (p: StatusPostInput) => api.post<StatusPost>("/platform/status-posts", p),
  updatePost: (id: UUID, p: Partial<StatusPostInput> & { resolved?: boolean; resolution?: string | null }) => api.patch<StatusPost>(`/platform/status-posts/${id}`, p),
};

// ---------------------------------------------------------------- platform: health, usage, invoices

export type HealthLevel = "green" | "amber" | "red";
export interface HealthReason {
  key: string;
  level: HealthLevel;
  message: string;
}
export interface TenantHealthRow {
  tenantId: UUID;
  name: string;
  slug: string;
  status: string;
  planTier: string;
  level: HealthLevel;
  score: number;
  reasons: HealthReason[];
  levelSince: string;
  computedAt: string;
}
export interface UsageDay {
  day: string;
  activeSubscribers: number;
  customers: number;
  collectionsKes: number;
  hotspotRevenueKes: number;
  smsSegments: number;
  whatsappMessages: number;
  aiCredits: number;
  routers: number;
  routersOnline: number;
}
export interface EntitlementOverrides {
  limits?: Partial<Record<LimitKey, number | null>>;
  features?: Partial<Record<FeatureKey, boolean>>;
  note?: string;
}
export interface TenantUsage {
  entitlements: Entitlements;
  overrides: EntitlementOverrides | null;
  days: UsageDay[];
  health: { level: HealthLevel; score: number; reasons: HealthReason[]; levelSince: string } | null;
}

export interface SafeRouterOsVersions {
  versions: string[];
  source: "platform" | "built_in";
  /** A list was saved but can't be used. */
  broken: boolean;
  builtIn: string[];
  note: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export const saasOpsApi = {
  safeRouterOsVersions: () => api.get<SafeRouterOsVersions>("/network/updates/safe-versions"),
  setSafeRouterOsVersions: (b: { versions: string[] | null; note: string | null }) => api.put<SafeRouterOsVersions>("/network/updates/safe-versions", b),
  health: () => api.page<TenantHealthRow>("/platform/health").then((r) => r.data),
  tenantUsage: (id: UUID) => api.get<TenantUsage>(`/platform/tenants/${id}/usage`),
  setOverrides: (id: UUID, overrides: EntitlementOverrides | null) => api.put<unknown>(`/platform/tenants/${id}/entitlements`, { overrides }),
  approveInvoices: (ids: UUID[]) => api.post<unknown>("/platform/billing/approve", { ids }),
  adjustInvoice: (id: UUID, b: { amountKes: number; notes?: string }) => api.patch<PlatformInvoice>(`/platform/invoices/${id}`, b),
};
