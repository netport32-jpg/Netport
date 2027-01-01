/** Sprint 8 (MASTER_PLAN §8.2, §8.3, §26, §29.1): compensation, compliance, field jobs, router updates. */
import { api } from "./api";
import type { Page, UUID } from "./types";
import type { PermissionCode } from "./rbac";

// ---------------------------------------------------------------- compensation

export const SEE_COMPENSATION: PermissionCode[] = ["compensation.manage", "compensation.approve"];

export type CompensationStatus = "draft" | "requested" | "approved" | "applying" | "applied" | "rejected" | "cancelled";
export type CompensationGrant =
  | { kind: "time"; mode: "fixed"; seconds: number }
  | { kind: "time"; mode: "outage"; unit: "hour" | "day" }
  | { kind: "credit"; amount: number };

export interface CompensationFilters {
  onlineWithinMinutes?: number | null;
  serviceTypes?: ("pppoe" | "hotspot")[];
  planIds?: UUID[];
  siteIds?: UUID[];
  nasIds?: UUID[];
  includeLapsed?: boolean;
  minTenureDays?: number | null;
  include?: UUID[];
  exclude?: UUID[];
}

export interface CompensationInput {
  incidentId?: UUID | null;
  filters: CompensationFilters;
  grant: CompensationGrant;
  message?: string | null;
  notifyInApp: boolean;
  notifySms: boolean;
}

export interface CompensationPreview {
  customers: number;
  alreadyCompensated: number;
  totalValue: number;
  seconds: number;
  duration: string | null;
  needsApproval: boolean;
  approvalAbove: number;
  message: string;
  sms: { recipients: number; segmentsPerMessage: number; totalSegments: number; costKes: number | null; balanceKes: number | null; balanceWarning?: string | null } | null;
  sample: { customerId: UUID; fullName: string; accountNumber: string; value: number }[];
}

export interface CompensationRun {
  id: UUID;
  ref: string;
  source: "incident" | "manual";
  title: string;
  status: CompensationStatus;
  incidentId: UUID | null;
  incidentRef: string | null;
  grant: CompensationGrant;
  customerCount: number;
  totalValue: number;
  appliedCount: number;
  skippedCount: number;
  createdAt: string;
  requestedAt: string | null;
  decidedAt: string | null;
  appliedAt: string | null;
}

export interface CompensationDetail extends CompensationRun {
  filters: CompensationFilters;
  message: string | null;
  notifyInApp: boolean;
  notifySms: boolean;
  note: string | null;
  createdBy: string | null;
  createdById: UUID | null;
  requestedBy: string | null;
  requestedById: UUID | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

export interface CompensationGrantRow {
  customerId: UUID;
  fullName: string;
  accountNumber: string;
  kind: "time" | "credit";
  seconds: number | null;
  amount: number | null;
  value: number;
  status: "pending" | "applied" | "skipped";
  skipReason: string | null;
  appliedAt: string | null;
}

export interface OutageCreditPolicy {
  enabled: boolean;
  minHours: number;
  unit: "hour" | "day";
  onlyOnline: boolean;
  onlineWindowMinutes: number;
  autoApply: boolean;
  approvalAbove: number;
  notify: boolean;
}

export interface CustomerCompensation {
  ref: string;
  title: string;
  kind: "time" | "credit";
  seconds: number | null;
  amount: number | null;
  appliedAt: string | null;
}

export const COMPENSATION_STATUS_LABEL: Record<CompensationStatus, string> = {
  draft: "Draft",
  requested: "Waiting for approval",
  approved: "Approved",
  applying: "Applying",
  applied: "Applied",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

export function describeGrant(g: CompensationGrant): string {
  if (g.kind === "credit") return `KES ${g.amount.toLocaleString()} credit`;
  if (g.mode === "outage") return `Outage length, rounded up to the ${g.unit}`;
  const h = g.seconds / 3600;
  return h % 24 === 0 ? `${h / 24} day${h === 24 ? "" : "s"} extra` : `${h} hour${h === 1 ? "" : "s"} extra`;
}

export const compensationApi = {
  list: (status?: CompensationStatus | "open", page = 1) => api.page<CompensationRun>("/compensation", { status, page, limit: 50 }),
  get: (id: UUID) => api.get<CompensationDetail>(`/compensation/${id}`),
  customers: (id: UUID, page = 1) => api.page<CompensationGrantRow>(`/compensation/${id}/customers`, { page, limit: 50 }),
  preview: (body: CompensationInput) => api.post<CompensationPreview>("/compensation/preview", body),
  create: (body: CompensationInput & { title: string; note?: string | null }) => api.post<CompensationDetail>("/compensation", body),
  request: (id: UUID) => api.post<CompensationDetail>(`/compensation/${id}/request`),
  decide: (id: UUID, approve: boolean, note?: string) => api.post<CompensationDetail>(`/compensation/${id}/decide`, { approve, note: note || undefined }),
  cancel: (id: UUID) => api.del<CompensationDetail>(`/compensation/${id}`),
  policy: () => api.get<OutageCreditPolicy>("/compensation/policy"),
  setPolicy: (patch: Partial<OutageCreditPolicy>) => api.put<OutageCreditPolicy>("/compensation/policy", patch),
  forCustomer: (customerId: UUID) => api.get<CustomerCompensation[]>(`/compensation/customers/${customerId}`),
};

// ---------------------------------------------------------------- compliance

export const COMPLIANCE_SECTIONS = ["incidents", "complaints", "compensation"] as const;
export type ComplianceSection = (typeof COMPLIANCE_SECTIONS)[number];

export interface ComplianceReport {
  month: string;
  timezone: string;
  from: string;
  to: string;
  summary: {
    outages: number;
    customerAffectingOutages: number;
    outageMinutes: number;
    customersAffected: number;
    complaints: number;
    complaintsResolved: number;
    resolvedWithinSlaPct: number | null;
    medianResolutionHours: number | null;
    p90ResolutionHours: number | null;
    compensationRuns: number;
    customersCompensated: number;
    compensationValue: number;
  };
  complaintsByCategory: { category: string; count: number }[];
  incidents: {
    ref: string;
    title: string;
    scope: string;
    site: string | null;
    severity: string;
    status: string;
    startedAt: string;
    resolvedAt: string | null;
    durationMinutes: number;
    affectedCustomers: number;
    customerImpact: boolean;
    forceMajeure: boolean;
    rootCause: string | null;
    tickets: number;
    compensatedCustomers: number;
    compensationValue: number;
  }[];
  complaints: {
    ref: string;
    createdAt: string;
    category: string;
    priority: string;
    status: string;
    resolvedAt: string | null;
    resolutionHours: number | null;
    withinSla: boolean | null;
    incidentRef: string | null;
  }[];
  compensation: { ref: string; title: string; source: string; incidentRef: string | null; kind: string; customers: number; value: number; approvedBy: string | null; appliedAt: string }[];
}

export const complianceApi = {
  report: (month: string) => api.get<ComplianceReport>("/compliance/report", { month }),
  csv: (month: string, section: ComplianceSection) => api.text("/compliance/export.csv", { month, section }),
};

// ---------------------------------------------------------------- jobs

export const SEE_JOBS: PermissionCode[] = ["jobs.view", "jobs.work", "jobs.manage"];

export type JobType = "install" | "repair" | "survey" | "incident" | "relocation" | "maintenance" | "collection";
export type JobStatus = "open" | "scheduled" | "en_route" | "on_site" | "done" | "cancelled";
export type JobPriority = "normal" | "high" | "urgent";

export const JOB_TYPE_LABEL: Record<JobType, string> = {
  install: "Installation",
  repair: "Repair",
  survey: "Site survey",
  incident: "Outage task",
  relocation: "Relocation",
  maintenance: "Maintenance",
  collection: "Equipment collection",
};
export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  open: "No technician yet",
  scheduled: "Scheduled",
  en_route: "On the way",
  on_site: "On site",
  done: "Done",
  cancelled: "Cancelled",
};

/** Another visit time the customer asked for. Nothing changes until staff answer. */
export interface AskedTime {
  status: "waiting" | "accepted" | "declined";
  start: string;
  end: string;
  note: string | null;
  reply: string | null;
  at: string;
}

export interface CalendarVisit {
  id: UUID;
  ref: string;
  type: JobType;
  status: JobStatus;
  priority: JobPriority;
  title: string;
  address: string | null;
  customerName: string | null;
  accountNumber: string | null;
  assigneeId: UUID | null;
  assigneeName: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  missedCount: number;
  asked: AskedTime | null;
  /** Other open visits of the same technician at the same time. */
  clashesWith: string[];
}

export interface VisitCalendar {
  /** First Nairobi day shown. */
  from: string;
  days: number;
  ownOnly: boolean;
  technicians: { id: UUID; name: string }[];
  visits: CalendarVisit[];
  needsTime: CalendarVisit[];
  asks: CalendarVisit[];
  late: CalendarVisit[];
}

export interface JobRow {
  id: UUID;
  ref: string;
  type: JobType;
  status: JobStatus;
  priority: JobPriority;
  title: string;
  address: string | null;
  customerName: string | null;
  accountNumber: string | null;
  siteName: string | null;
  assigneeId: UUID | null;
  assigneeName: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  dueAt: string | null;
  overdue: boolean;
  checklistDone: number;
  checklistTotal: number;
  missedCount: number;
  askedWaiting: boolean;
  updatedAt: string;
}

export interface JobDetail {
  id: UUID;
  ref: string;
  type: JobType;
  typeLabel: string;
  status: JobStatus;
  priority: JobPriority;
  title: string;
  description: string | null;
  address: string | null;
  assignee: { id: UUID; fullName: string; phone: string | null } | null;
  customer: { id: UUID; fullName: string; phone: string; accountNumber: string } | null;
  /** The home's exact spot, for the assigned technician or staff with "See home locations". */
  home?: { latitude: number; longitude: number; accuracyM: number | null; at: string | null } | null;
  homeVisible?: boolean;
  homeRequestedAt?: string | null;
  site: { id: UUID; name: string } | null;
  router: { id: UUID; name: string } | null;
  incident: { id: UUID; ref: string; status: string } | null;
  ticket: { id: UUID; subject: string; status: string } | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  dueAt: string | null;
  checklist: { id: string; label: string; done: boolean; doneAt?: string | null }[];
  materials: { item: string; qty: number; unit?: string | null }[];
  photos: { index: number; caption: string | null; at: string }[];
  checkIn: { lat: number; lng: number; accuracyM?: number | null; at?: string } | null;
  enRouteAt: string | null;
  arrivedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  completionNotes: string | null;
  needsSignOff: boolean;
  customerConfirmedAt: string | null;
  confirmedVia: "code" | "app" | null;
  codeSentAt: string | null;
  missedAt: string | null;
  missedReason: string | null;
  missedCount: number;
  asked: AskedTime | null;
  clashes: { id: UUID; ref: string; title: string; when: string }[];
  /** An equipment collection whose customer is active again. */
  customerBack: boolean;
  createdAt: string;
  events: { id: UUID; type: string; actorType: string; actorName: string | null; body: string | null; data: unknown; at: string }[];
}

export interface JobInput {
  type: JobType;
  title?: string;
  description?: string | null;
  priority?: JobPriority;
  customerId?: UUID | null;
  siteId?: UUID | null;
  nasId?: UUID | null;
  incidentId?: UUID | null;
  ticketId?: UUID | null;
  assigneeId?: UUID | null;
  address?: string | null;
  scheduledStart?: string | null;
  scheduledEnd?: string | null;
  dueAt?: string | null;
}

export interface GeoInput {
  lat: number;
  lng: number;
  accuracyM?: number | null;
}

export interface CustomerJob {
  id: UUID;
  ref: string;
  type: JobType;
  typeLabel: string;
  status: JobStatus;
  technician: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  enRouteAt: string | null;
  arrivedAt: string | null;
  completedAt: string | null;
  canConfirm: boolean;
  confirmedAt: string | null;
  missedAt: string | null;
  canAskTime: boolean;
  asked: AskedTime | null;
}

/** One line per job event, in plain words (status changes carry no text of their own). */
export function describeJobEvent(e: JobDetail["events"][number]): string {
  const d = (e.data ?? {}) as Record<string, unknown>;
  const to = typeof d.to === "string" ? (d.to as JobStatus) : null;
  const extra = e.body ? `: ${e.body}` : "";
  switch (e.type) {
    case "created":
      return `created the job${extra}`;
    case "assigned":
      return d.to === null ? "unassigned the job" : "assigned the job";
    case "scheduled":
      return "changed the schedule";
    case "missed":
      return `marked the visit as missed${extra}`;
    case "time_asked":
      return `asked for another time${extra}`;
    case "time_answered":
      return `${d.accepted ? "accepted" : "declined"} the other time${extra}`;
    case "check_in":
      return `arrived on site${extra}`;
    case "status":
      return to === "done" ? `finished the job${extra}` : to === "en_route" ? `is on the way${extra}` : to === "cancelled" ? `cancelled the job${extra}` : `set it to ${to ? JOB_STATUS_LABEL[to].toLowerCase() : "a new status"}${extra}`;
    case "checklist":
      return `${d.done ? "ticked" : "unticked"} “${e.body ?? "an item"}”`;
    case "materials":
      return `updated materials (${String(d.count ?? 0)})`;
    case "photo":
      return `added a photo${extra}`;
    case "code_sent":
      return "sent the customer a sign-off code";
    case "confirmed":
      return e.body ?? "confirmed the work";
    default:
      return e.body ?? e.type;
  }
}

export type JobListFilter = { status?: "open" | "done" | "cancelled" | "all"; mine?: boolean; unassigned?: boolean; type?: JobType; customerId?: UUID; page?: number };

export const jobsApi = {
  list: (f: JobListFilter = {}) => api.page<JobRow>("/jobs", { limit: 50, ...f }),
  get: (id: UUID) => api.get<JobDetail>(`/jobs/${id}`),
  create: (body: JobInput) => api.post<JobDetail>("/jobs", body),
  update: (id: UUID, patch: Partial<Omit<JobInput, "type">>) => api.patch<JobDetail>(`/jobs/${id}`, patch),
  move: (id: UUID, status: Exclude<JobStatus, "done">, at?: GeoInput | null, note?: string) => api.post<JobDetail>(`/jobs/${id}/status`, { status, at: at ?? null, note: note || null }),
  checklist: (id: UUID, itemId: string, done: boolean) => api.put<JobDetail>(`/jobs/${id}/checklist/${itemId}`, { done }),
  materials: (id: UUID, materials: JobDetail["materials"]) => api.put<JobDetail>(`/jobs/${id}/materials`, { materials }),
  note: (id: UUID, body: string) => api.post<JobDetail>(`/jobs/${id}/notes`, { body }),
  addPhoto: (id: UUID, file: File, caption?: string) => {
    const fd = new FormData();
    fd.append("file", file);
    if (caption) fd.append("caption", caption);
    return api.upload<JobDetail>(`/jobs/${id}/photos`, fd);
  },
  photo: (id: UUID, index: number) => api.blob(`/jobs/${id}/photos/${index}`),
  sendCode: (id: UUID) => api.post<{ sent: true; expiresInMinutes: number }>(`/jobs/${id}/confirm-code`),
  complete: (id: UUID, body: { code?: string; notes?: string | null; skipSignOffReason?: string | null }) => api.post<JobDetail>(`/jobs/${id}/complete`, body),
  calendar: (from: string, days: 1 | 7) => api.get<VisitCalendar>("/jobs/calendar", { from, days }),
  missed: (id: UUID, body: { reason: string; scheduledStart?: string; scheduledEnd?: string | null; assigneeId?: UUID | null }) => api.post<JobDetail>(`/jobs/${id}/missed`, body),
  answerTime: (id: UUID, accept: boolean, reply?: string) => api.post<JobDetail>(`/jobs/${id}/time-request`, { accept, reply: reply || null }),
  // Customer app
  mine: () => api.get<CustomerJob[]>("/me/jobs"),
  askTime: (id: UUID, body: { start: string; end: string; note?: string | null }) => api.post(`/me/jobs/${id}/time-request`, body),
  confirm: (id: UUID) => api.post<{ confirmed: true }>(`/me/jobs/${id}/confirm`),
};

// ---------------------------------------------------------------- router updates

export type RouterOsChannel = "long-term" | "stable" | "testing" | "development";
export type UpdateStatus = "up_to_date" | "update_available" | "security_update" | "unsupported" | "unknown";
export type RolloutStatus = "scheduled" | "running" | "halted" | "done" | "cancelled";
export type RolloutItemStatus = "pending" | "installing" | "rebooting" | "firmware" | "done" | "failed" | "skipped";

export interface RouterUpdatePrefs {
  channel: RouterOsChannel;
  windowStart: string;
  windowEnd: string;
  batchSize: number;
}

export interface RouterUpdateRow {
  id: UUID;
  name: string;
  site: string | null;
  online: boolean;
  lastHeartbeatAt: string | null;
  version: string | null;
  board: string | null;
  architecture: string | null;
  channel: RouterOsChannel;
  status: UpdateStatus;
  latest: string | null;
  freeHddBytes: number | null;
  firmwareCurrent: string | null;
  firmwareUpgrade: string | null;
  firmwareUpdate: boolean;
  scriptOutdated: boolean;
  inRollout: { runId: UUID; status: RolloutItemStatus } | null;
}

export interface UpdateOverview {
  prefs: RouterUpdatePrefs;
  latest: Partial<Record<RouterOsChannel, string | null>>;
  summary: { routers: number; upToDate: number; updateAvailable: number; securityUpdate: number; unsupported: number; unknown: number; firmwareUpdate: number; scriptOutdated: number };
  routers: RouterUpdateRow[];
}

export interface RouterOsRelease {
  channel: RouterOsChannel;
  version: string;
  releasedAt: string | null;
  security: boolean;
  cves: string[];
  latest: boolean;
}

export interface Rollout {
  id: UUID;
  ref: string;
  channel: RouterOsChannel;
  targetVersion: string;
  status: RolloutStatus;
  windowStart: string | null;
  windowEnd: string | null;
  batchSize: number;
  upgradeFirmware: boolean;
  haltReason: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  total?: number;
  done?: number;
  failed?: number;
}

export interface RolloutDetail extends Rollout {
  createdBy: string | null;
  items: {
    nasId: UUID;
    name: string;
    canary: boolean;
    status: RolloutItemStatus;
    step: string | null;
    error: string | null;
    fromVersion: string | null;
    toVersion: string;
    firmwareFrom: string | null;
    firmwareTo: string | null;
    startedAt: string | null;
    finishedAt: string | null;
  }[];
  skipped?: { nasId: UUID; name: string; reason: string }[];
}

export interface RolloutInput {
  nasIds: UUID[];
  channel?: RouterOsChannel;
  windowStart?: string | null;
  windowEnd?: string | null;
  batchSize?: number;
  canaryNasId?: UUID | null;
  upgradeFirmware?: boolean;
}

export const UPDATE_STATUS_LABEL: Record<UpdateStatus, string> = {
  up_to_date: "Up to date",
  update_available: "Update available",
  security_update: "Security update",
  unsupported: "RouterOS 6",
  unknown: "Unknown",
};
export const ROLLOUT_STATUS_LABEL: Record<RolloutStatus, string> = {
  scheduled: "Waiting for window",
  running: "Running",
  halted: "Stopped on failure",
  done: "Finished",
  cancelled: "Stopped",
};
export const ROLLOUT_ITEM_LABEL: Record<RolloutItemStatus, string> = {
  pending: "Waiting",
  installing: "Installing",
  rebooting: "Restarting",
  firmware: "Firmware",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
};

export const updatesApi = {
  overview: () => api.get<UpdateOverview>("/network/updates"),
  releases: () => api.get<RouterOsRelease[]>("/network/updates/releases"),
  changelog: (channel: RouterOsChannel, version: string) => api.get<{ changelog: string | null }>("/network/updates/changelog", { channel, version }),
  setPrefs: (patch: Partial<RouterUpdatePrefs>) => api.put<RouterUpdatePrefs>("/network/updates/settings", patch),
  runs: () => api.get<Rollout[]>("/network/updates/runs"),
  run: (id: UUID) => api.get<RolloutDetail>(`/network/updates/runs/${id}`),
  create: (body: RolloutInput) => api.post<RolloutDetail>("/network/updates/runs", body),
  cancel: (id: UUID) => api.post<RolloutDetail>(`/network/updates/runs/${id}/cancel`),
  resume: (id: UUID) => api.post<RolloutDetail>(`/network/updates/runs/${id}/resume`),
};

export type { Page };
