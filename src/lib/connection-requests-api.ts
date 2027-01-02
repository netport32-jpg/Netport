/** People who asked to be connected: the staff queue, from the first call to the first payment. */
import { api } from "./api";
import type { UUID } from "./types";
import type { JobStatus } from "./operations-api";
import type { StatusTone } from "@/components/ui/status-badge";

export type RequestStatus = "new" | "contacted" | "no_coverage" | "booked" | "installed" | "connected" | "cancelled";
export type RequestSource = "referral" | "website" | "staff";
export type PayWhen = "after_install" | "before_visit";
/** What the queue can be narrowed to. `open` is everyone still on the way to being connected. */
export type RequestStage = "open" | RequestStatus;

export interface ConnectionRequest {
  id: UUID;
  /** e.g. REQ-0012 */
  ref: string;
  source: RequestSource;
  status: RequestStatus;
  fullName: string;
  phone: string;
  altPhone: string | null;
  email: string | null;
  area: string;
  address: string | null;
  /** Null without "See home locations", or when no spot was shared. */
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  /** YYYY-MM-DD */
  preferredDate: string | null;
  notes: string | null;
  plan: { id: UUID; name: string; price: number } | null;
  referrer: { id: UUID; name: string } | null;
  customerId: UUID | null;
  customerAccountNumber: string | null;
  jobId: UUID | null;
  jobRef: string | null;
  jobStatus: JobStatus | null;
  visitStart: string | null;
  technicianName: string | null;
  amountDue: number | null;
  /** Fixed when the visit is booked. */
  payWhen?: PayWhen | null;
  paidAt: string | null;
  createdAt: string;
  contactedAt: string | null;
  bookedAt: string | null;
  installedAt: string | null;
  connectedAt: string | null;
  closeReason: string | null;
  waitingTooLong: boolean;
}

export interface RequestSummary {
  new: number;
  contacted: number;
  booked: number;
  installed: number;
  noCoverage: number;
  waitingTooLong: number;
  noCoverageAreas: { area: string; count: number }[];
}

export interface RequestInput {
  fullName: string;
  phone: string;
  altPhone?: string | null;
  email?: string | null;
  area: string;
  address?: string | null;
  planId?: UUID | null;
  preferredDate?: string | null;
  notes?: string | null;
}

export interface BookingInput {
  planId?: UUID;
  assigneeId?: UUID | null;
  scheduledStart?: string | null;
  scheduledEnd?: string | null;
  notes?: string | null;
}

export interface PromptResult {
  id: UUID;
  status: string;
  message: string | null;
}

export interface RequestSettings {
  payWhen: PayWhen;
  /** Working hours, 1 to 48. */
  remindAfterHours: number;
  websiteForm: boolean;
  /** Moving house: percent of a paid fee that comes back when the customer cancels before the visit. */
  moveRefundPercent: number;
  /** The ISP's public "Get connected" page. */
  link: string;
}

export const REQUEST_STATUS: Record<RequestStatus, { label: string; tone: StatusTone }> = {
  new: { label: "New", tone: "info" },
  contacted: { label: "Called", tone: "primary" },
  no_coverage: { label: "No coverage", tone: "neutral" },
  booked: { label: "Visit booked", tone: "info" },
  installed: { label: "Installed", tone: "warning" },
  connected: { label: "Connected", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

/** Everything about requests in the query cache sits under this key. */
export const REQUESTS_KEY = ["admin", "connection-requests"] as const;
export const requestSummaryKey = [...REQUESTS_KEY, "summary"] as const;
export const requestKey = (id: UUID) => [...REQUESTS_KEY, "one", id] as const;
export const requestSettingsKey = [...REQUESTS_KEY, "settings"] as const;

const path = (id: UUID, action = "") => `/connection-requests/${id}${action}`;

export const connectionRequestsApi = {
  page: (q: { status: RequestStage; search?: string; page?: number; limit?: number }) => api.page<ConnectionRequest>("/connection-requests", q),
  summary: () => api.get<RequestSummary>("/connection-requests/summary"),
  get: (id: UUID) => api.get<ConnectionRequest>(path(id)),
  create: (input: RequestInput, idempotencyKey: string) => api.post<ConnectionRequest>("/connection-requests", { ...input, idempotencyKey }),
  update: (id: UUID, patch: Partial<RequestInput>) => api.patch<ConnectionRequest>(path(id), patch),
  contacted: (id: UUID) => api.post<ConnectionRequest>(path(id, "/contacted")),
  noCoverage: (id: UUID, note?: string) => api.post<ConnectionRequest>(path(id, "/no-coverage"), note ? { note } : {}),
  reopen: (id: UUID) => api.post<ConnectionRequest>(path(id, "/reopen")),
  cancel: (id: UUID, reason: string) => api.post<ConnectionRequest>(path(id, "/cancel"), { reason }),
  book: (id: UUID, input: BookingInput) => api.post<ConnectionRequest>(path(id, "/book"), input),
  sendPrompt: (id: UUID, idempotencyKey: string) => api.post<PromptResult>(path(id, "/send-prompt"), { idempotencyKey }),
  settings: () => api.get<RequestSettings>("/connection-requests/settings"),
  setSettings: (s: Omit<RequestSettings, "link">) => api.put<RequestSettings>("/connection-requests/settings", s),
};

// ---------------------------------------------------------------- rules the screens share

/** Not booked yet: the details can still be changed here. Afterwards they live on the customer. */
export const canEditRequest = (r: ConnectionRequest) => (r.status === "new" || r.status === "contacted" || r.status === "no_coverage") && !r.customerId;

export const isWaiting = (r: ConnectionRequest) => r.status !== "connected" && r.status !== "cancelled";

/** The package is wanted now: after the visit, or before it when the ISP asks for payment first. */
export const paymentIsDue = (r: ConnectionRequest) =>
  !r.paidAt && (r.amountDue ?? 0) > 0 && (r.status === "installed" || (r.status === "booked" && r.payWhen === "before_visit"));

/** "5 min", "3 h", "2 days": how long ago, without "ago". */
export function waitedFor(since: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}`;
}

/** 254712345678 -> "0712 345 678", as people here read numbers out. */
export function showPhone(phone: string): string {
  const m = /^\+?254([17]\d{2})(\d{3})(\d{3})$/.exec(phone.replace(/\s/g, ""));
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : phone;
}

export const isKenyanMobile = (raw: string) => /^(?:\+?254|0)?[17]\d{8}$/.test(raw.replace(/[\s-]/g, ""));

/** Today in Nairobi plus some days, as YYYY-MM-DD. */
export function nairobiDate(plusDays = 0, now = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now + plusDays * 86_400_000));
}

/** A calendar date (no time) in words, the same in every time zone. */
export const showDay = (day: string) => new Intl.DateTimeFormat("en-KE", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

export interface TimelineStep {
  label: string;
  at: string;
}

/** What has happened so far, oldest first. */
export function requestTimeline(r: ConnectionRequest): TimelineStep[] {
  const asked = r.source === "staff" ? "Added by staff" : r.source === "referral" ? `Asked to be connected${r.referrer ? `, invited by ${r.referrer.name}` : " through an invite"}` : "Asked to be connected on the website";
  const steps: [string, string | null][] = [
    [asked, r.createdAt],
    ["Called", r.contactedAt],
    ["Visit booked", r.bookedAt],
    ["Installed", r.installedAt],
    ["Paid", r.paidAt],
    ["Connected", r.connectedAt],
  ];
  return steps.filter((s): s is [string, string] => !!s[1]).map(([label, at]) => ({ label, at })).sort((a, b) => a.at.localeCompare(b.at));
}

/** A PATCH body with only what changed, so two people editing don't undo each other. */
export function requestChanges(r: ConnectionRequest, next: RequestInput): Partial<RequestInput> {
  const before: RequestInput = {
    fullName: r.fullName,
    phone: r.phone,
    altPhone: r.altPhone,
    email: r.email,
    area: r.area,
    address: r.address,
    planId: r.plan?.id ?? null,
    preferredDate: r.preferredDate,
    notes: r.notes,
  };
  return Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== undefined && (v ?? null) !== (before[k as keyof RequestInput] ?? null)));
}
