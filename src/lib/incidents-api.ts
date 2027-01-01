/** Outages (MASTER_PLAN §8.2): staff console, subscriber banner, captive portal notice. */
import { api } from "./api";
import type { UUID } from "./types";
import type { PermissionCode } from "./rbac";

/** Who sees outages (mirrors the API): the network team and the agents who take the calls. */
export const SEE_INCIDENTS: PermissionCode[] = ["network.view", "network.incidents", "tickets.view"];

export type IncidentStatus = "suspected" | "confirmed" | "mitigating" | "resolved";
export type IncidentSeverity = "minor" | "major" | "critical";
export type IncidentScope = "site" | "nas" | "uplink" | "node" | "manual";
export type IncidentSignal = "heartbeat_lost" | "wan_down" | "session_drop" | "manual";

export interface Incident {
  id: UUID;
  number: number;
  ref: string;
  scope: IncidentScope;
  signal: IncidentSignal;
  siteId: UUID | null;
  siteName: string | null;
  nasIds: UUID[];
  title: string;
  status: IncidentStatus;
  severity: IncidentSeverity;
  customerImpact: boolean;
  affectedCount: number;
  publicMessage: string | null;
  eta: string | null;
  rootCause: string | null;
  forceMajeure: boolean;
  pauseSuspensions: boolean;
  startedAt: string;
  confirmedAt: string | null;
  resolvedAt: string | null;
  lastSignalAt: string | null;
  pagedAt: string | null;
  notifiedAt: string | null;
  resolvedBy: string | null;
}

export interface IncidentEvent {
  id: UUID;
  type: string;
  actorType: "staff" | "system";
  actorName: string | null;
  body: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
}

export interface IncidentDetail extends Incident {
  defaultPublicMessage: string;
  routers: { id: UUID; name: string; lastHeartbeatAt: string | null }[];
  linkedTickets: number;
  events: IncidentEvent[];
}

export interface AffectedCustomer {
  id: UUID;
  fullName: string;
  accountNumber: string;
  phone: string;
  status: string;
  addedAt: string;
}

export interface IncidentPrefs {
  autoDetect: boolean;
  pageOnCall: boolean;
  notifyInApp: boolean;
  notifySms: boolean;
  attachTickets: boolean;
  pauseSuspensions: boolean;
  defaultOnCallStaffId: UUID | null;
}

export interface OnCallRow {
  siteId: UUID;
  siteName: string;
  staffId: UUID | null;
  staffName: string | null;
  staffPhone: string | null;
}

export interface NotifyEstimate {
  /** Who gets a message if it is sent now. */
  recipients: number;
  /** Were told in the app alone: they get the SMS, if that is chosen. */
  smsOnly: number;
  /** A changed expected time, also for those who were told before. */
  update: boolean;
  /** Were told and get nothing more now. */
  alreadyTold: number;
  /** Already know from another outage that covers them too. */
  knowElsewhere: number;
  message: string;
  sms: string;
  segmentsPerMessage: number;
  totalSegments: number;
  costKes: number | null;
  balanceKes: number | null;
  balanceWarning?: string | null;
}

/** What a subscriber or a captive-portal visitor sees: never internal titles or causes. */
export interface PublicIncidentNotice {
  ref: string;
  status: "confirmed" | "mitigating";
  message: string;
  eta: string | null;
  startedAt: string;
}

export interface DeclareInput {
  title: string;
  siteId?: UUID | null;
  nasIds?: UUID[];
  publicMessage?: string | null;
  eta?: string | null;
  customerImpact?: boolean;
}

export type IncidentPatch = Partial<Pick<Incident, "status" | "title" | "publicMessage" | "eta" | "rootCause" | "forceMajeure">>;

export const STATUS_LABEL: Record<IncidentStatus, string> = {
  suspected: "Checking",
  confirmed: "Confirmed",
  mitigating: "Fixing",
  resolved: "Resolved",
};

export const SIGNAL_LABEL: Record<IncidentSignal, string> = {
  heartbeat_lost: "Router stopped reporting",
  wan_down: "Uplink down",
  session_drop: "Many customers dropped at once",
  manual: "Declared by staff",
};

/** The next steps staff can take from each status (resolved is final). */
export const NEXT_STATUS: Record<IncidentStatus, IncidentStatus[]> = {
  suspected: ["confirmed", "resolved"],
  confirmed: ["mitigating", "resolved"],
  mitigating: ["confirmed", "resolved"],
  resolved: [],
};

export const incidentsApi = {
  list: (status: "open" | "resolved" | "all" = "open", page = 1) =>
    api.page<Incident>("/incidents", { status, page, limit: 50 }),
  detail: (id: UUID) => api.get<IncidentDetail>(`/incidents/${id}`),
  affected: (id: UUID, page = 1) => api.page<AffectedCustomer>(`/incidents/${id}/affected`, { page, limit: 50 }),
  declare: (input: DeclareInput) => api.post<Incident>("/incidents", input),
  update: (id: UUID, patch: IncidentPatch) => api.patch<Incident>(`/incidents/${id}`, patch),
  notifyEstimate: (id: UUID) => api.get<NotifyEstimate>(`/incidents/${id}/notify-estimate`),
  notify: (id: UUID, channels: { inApp: boolean; sms: boolean }) =>
    api.post<{ recipients: number; sent: number }>(`/incidents/${id}/notify`, channels),
  page: (id: UUID) => api.post<{ paged: number }>(`/incidents/${id}/page`),
  prefs: () => api.get<IncidentPrefs>("/incidents/settings"),
  setPrefs: (patch: Partial<IncidentPrefs>) => api.put<IncidentPrefs>("/incidents/settings", patch),
  onCall: () => api.get<OnCallRow[]>("/incidents/on-call"),
  setOnCall: (siteId: UUID, staffId: UUID | null) => api.put<{ id: UUID; onCallStaffId: UUID | null }>(`/incidents/on-call/sites/${siteId}`, { staffId }),
  /** Subscriber: outages affecting me right now. */
  mine: () => api.get<PublicIncidentNotice[]>("/me/incidents"),
};
