/**
 * Operations API: typed wrappers over `api.*` for staff-side support & growth
 * (tickets, feedback, campaigns, referrals). Wire shapes mirror the backend DTOs in
 * backend/src/tickets/ticket.dto.ts and backend/src/marketing/marketing.dto.ts.
 */
import { api } from "./api";
import type { AdminKPIs, Page, Ticket, TicketPriority, TicketStatus } from "./types";
import type { RequestStatus } from "./connection-requests-api";

type UUID = string;
type ISODate = string;

// ============================================================ tickets

export type TicketFieldType = "text" | "textarea" | "select" | "date" | "number" | "tel";

export interface TicketTemplateField {
  key: string;
  label: string;
  type: TicketFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
  helpText?: string;
}

/** GET /tickets/categories row. */
export interface TicketCategoryDto {
  id: UUID;
  ispId: UUID;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  defaultPriority: TicketPriority;
  slaHours: number;
  isActive: boolean;
  sortOrder: number;
  template: {
    id: UUID;
    categoryId: UUID;
    subjectTemplate: string;
    instructions: string | null;
    fields: TicketTemplateField[];
  } | null;
}

export type TicketEventType = "created" | "comment" | "status_changed" | "priority_changed" | "assigned" | (string & {});

export interface TicketEvent {
  id: UUID;
  ticketId: UUID;
  type: TicketEventType;
  actorType: "staff" | "customer" | "system";
  actorId: UUID | null;
  actorName: string | null;
  body: string | null;
  data: Record<string, unknown> | null;
  /** A private note: staff only. */
  internal?: boolean;
  createdAt: ISODate;
}

export type TicketDetail = Ticket & { events: TicketEvent[] };

export interface TicketKpis {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  resolvedToday: number;
  breachedSla: number;
  overdueSLA: number;
  avgResolutionHours: number;
  byCategory: { categoryId: UUID | null; slug: string; name: string; count: number; open: number }[];
}

export interface TicketListFilter {
  status?: TicketStatus;
  priority?: TicketPriority;
  categoryId?: UUID;
  /** A staff id, or "unassigned". */
  assignedToId?: UUID | "unassigned";
  customerId?: UUID;
  area?: string;
  search?: string;
  /** Only tickets waiting for the team: new, or the customer replied. */
  needsAttention?: boolean;
  page?: number;
  limit?: number;
}

export interface CreateTicketInput {
  categoryId: UUID;
  templateData?: Record<string, string>;
  description?: string;
  priority?: TicketPriority;
  /** Required when staff open a ticket on behalf of a customer. */
  customerId?: UUID;
}

/** GET /staff row (only the fields the support pages need). */
export interface StaffMember {
  id: UUID;
  fullName: string;
  email: string;
  status: "active" | "suspended" | "invited";
  department?: string;
}

// ============================================================ feedback

export type FeedbackSubjectType = "ticket" | "job" | "staff" | "service" | "app" | "billing";
export type FeedbackCategory = "internet_quality" | "speed" | "billing" | "app" | "support";
/** Shared customer segments (backend/src/marketing/segments.ts). */
export type CustomerSegment = "all" | "active" | "expiring" | "suspended" | "new";

export interface FeedbackRequestDto {
  id: UUID;
  ispId: UUID;
  customerId: UUID;
  customerName: string | null;
  trigger: "ticket_resolved" | "manual" | "periodic_nps" | "post_payment";
  subjectType: FeedbackSubjectType;
  subjectId: string | null;
  prompt: string;
  expiresAt: ISODate;
  status: "pending" | "submitted" | "expired";
  recipientMode: "individual" | "segment";
  segment: CustomerSegment | null;
  lastReminderAt: ISODate | null;
  reminderCount: number;
  createdAt: ISODate;
}

export interface FeedbackResponseDto {
  id: UUID;
  requestId: UUID | null;
  customerId: UUID;
  customerName: string | null;
  subjectType: FeedbackSubjectType;
  subjectId: string | null;
  rating: number | null;
  npsScore: number | null;
  category: FeedbackCategory | null;
  comment: string | null;
  submittedAt: ISODate;
}

export interface FeedbackKpis {
  totalResponses: number;
  avgRating: number;
  npsScore: number;
  csatRate: number;
  ticketSatisfactionRate: number;
  responseRate: number;
  byCategory: { category: FeedbackCategory; avg: number; count: number }[];
  trend: { week: string; avg: number; nps: number }[];
}

export interface CreateFeedbackRequestInput {
  subjectType: FeedbackSubjectType;
  subjectId?: string;
  prompt: string;
  expiresAt?: ISODate;
  trigger?: "manual" | "periodic_nps";
}

export interface CreateFeedbackRequestResult {
  count: number;
  skipped: number;
  request: FeedbackRequestDto | null;
}

// ============================================================ campaigns

export type CampaignAudience = "all" | "plan" | "segment" | "users";
export type CampaignChannel = "in_app" | "push" | "sms" | "dashboard_card";
export type CampaignStatus = "scheduled" | "active" | "paused" | "ended";
export type CampaignSegment = "active" | "expiring" | "suspended" | "new";

export type OfferAudience = "active" | "expiring_in_days" | "expired" | "inactive_days";
export type OfferType = "extra_days" | "amount_off_fixed" | "percent_off";

export interface CampaignOfferRules {
  audience: OfferAudience;
  audienceDays?: number;
  offerType: OfferType;
  offerValue: number;
  stackWithVoucher?: boolean;
  requirePayBeforeDue?: boolean;
}

export interface CampaignStats {
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
  ctr: number;
  cvr: number;
}

export interface CampaignDto {
  id: UUID;
  ispId: UUID;
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref: string | null;
  bannerUrl: string | null;
  accentColor: string | null;
  audience: CampaignAudience;
  audiencePlanIds: UUID[];
  audienceSegment: CampaignSegment | null;
  audienceUserIds: UUID[];
  channels: CampaignChannel[];
  linkedVoucherId: UUID | null;
  offerRules: CampaignOfferRules | null;
  startsAt: ISODate;
  endsAt: ISODate;
  isPaused: boolean;
  status: CampaignStatus;
  createdById: UUID | null;
  createdAt: ISODate;
  updatedAt: ISODate;
  /** Present on list rows. */
  stats?: CampaignStats;
}

export interface CampaignInput {
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref?: string;
  bannerUrl?: string | null;
  accentColor?: string;
  audience?: CampaignAudience;
  audiencePlanIds?: UUID[];
  audienceSegment?: CampaignSegment | null;
  audienceUserIds?: UUID[];
  channels?: CampaignChannel[];
  linkedVoucherId?: UUID | null;
  offerRules?: CampaignOfferRules | null;
  startsAt: ISODate;
  endsAt: ISODate;
}

export interface CampaignKpis {
  total: number;
  active: number;
  scheduled: number;
  paused: number;
  ended: number;
  totalImpressions: number;
  totalClicks: number;
  totalConversions: number;
  totalRevenue: number;
  ctr: number;
  cvr: number;
}

export interface CampaignAnalytics {
  campaign: CampaignDto;
  impressions: number;
  clicks: number;
  dismissals: number;
  conversions: number;
  revenue: number;
  uniqueReach: number;
  ctr: number;
  cvr: number;
  daily: { date: string; impressions: number; clicks: number; conversions: number; revenue: number }[];
}

/** Subscriber view of a live campaign (GET /me/campaigns). */
export interface PublicCampaign {
  id: UUID;
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref: string | null;
  bannerUrl: string | null;
  accentColor: string | null;
  channels: CampaignChannel[];
  linkedVoucherId: UUID | null;
  offerRules?: CampaignOfferRules | null;
  startsAt: ISODate;
  endsAt: ISODate;
}

// ============================================================ referrals

export type ReferralRewardType = "discount" | "free_days" | "credit" | "voucher";
export type ReferralStatus = "pending" | "signed_up" | "qualified" | "rewarded" | "rejected" | "expired";

export interface ReferralProgramDto {
  id: UUID;
  ispId: UUID;
  name: string;
  isActive: boolean;
  rewardType: ReferralRewardType;
  rewardValue: number;
  rewardDescription: string;
  linkedVoucherId: UUID | null;
  minQualifyingPlanIds: UUID[];
  maxReferralsPerMonth: number;
  qualifyingPaymentCount: number;
  referrerMinDays?: number;
  startsAt: ISODate;
  endsAt: ISODate | null;
  updatedAt: ISODate;
}

/** PUT /referrals/program body (full replacement). */
export interface ReferralProgramInput {
  name: string;
  isActive: boolean;
  rewardType: ReferralRewardType;
  rewardValue: number;
  linkedVoucherId?: UUID | null;
  minQualifyingPlanIds: UUID[];
  maxReferralsPerMonth: number;
  qualifyingPaymentCount: number;
  referrerMinDays?: number;
  startsAt: ISODate;
  endsAt?: ISODate | null;
}

export interface ReferralDto {
  id: UUID;
  programId: UUID;
  referrerCustomerId: UUID;
  referrerName: string | null;
  refereeCustomerId: UUID | null;
  refereeName: string | null;
  code: string;
  shareUrl: string;
  refereeEmail: string | null;
  refereePhone: string | null;
  status: ReferralStatus;
  reward?: {
    state: "waiting" | "given" | "not_given" | "cancelled";
    waitingUntil: ISODate | null;
    description: string;
    givenAt: ISODate | null;
    reason: "payment_reversed" | "payment_moved" | "friend_left" | "referrer_left" | null;
    /** KES of it that was already used when it was taken back. */
    toRecover: number;
  } | null;
  qualifyingPaymentId: UUID | null;
  /** Their request to be connected, when they made one. */
  request?: { id: UUID; ref: string; status: RequestStatus } | null;
  createdAt: ISODate;
  qualifiedAt: ISODate | null;
  rewardedAt: ISODate | null;
}

export interface ReferralKpis {
  codesIssued: number;
  totalReferrals: number;
  signedUp: number;
  qualified: number;
  rewarded: number;
  thisMonth: number;
  conversionRate: number;
  revenueFromReferrals: number;
  rewardCost: number;
  /** Earned but never given. */
  rewardsOwed: number;
  rewardsWaiting?: number;
  /** KES already used from rewards that were taken back. */
  rewardsToRecover?: number;
  topReferrers: { customerId: UUID; name: string; count: number; qualified: number; revenue: number }[];
}

export interface MyReferral {
  id: UUID;
  programId: UUID;
  code: string;
  shareUrl: string;
  refereeName: string | null;
  status: ReferralStatus;
  createdAt: ISODate;
  qualifiedAt: ISODate | null;
  rewardedAt: ISODate | null;
}

export interface ReferralRewardDto {
  id: UUID;
  referralId: UUID;
  customerId: UUID;
  rewardType: ReferralRewardType;
  rewardValue: number;
  rewardDescription: string;
  voucherId: UUID | null;
  status: "pending" | "available" | "consumed" | "expired" | "revoked";
  expiresAt: ISODate | null;
  createdAt: ISODate;
}

// ============================================================ client

const BULK_RESOLVE_MAX = 100;

export interface TicketCategoryInput {
  slug: string;
  name: string;
  description?: string;
  icon?: string;
  defaultPriority?: TicketPriority;
  slaHours?: number;
  isActive?: boolean;
  sortOrder?: number;
  subjectTemplate: string;
  instructions?: string | null;
  fields?: TicketTemplateField[];
}

export type TicketCategoryPatch = Partial<TicketCategoryInput>;

export const opsApi = {
  // --- tickets (staff) ---
  ticketCategories: () => api.list<TicketCategoryDto>("/tickets/categories"),
  /** Requires settings.manage. Creates category + embedded template. */
  createTicketCategory: (input: TicketCategoryInput) => api.post<TicketCategoryDto>("/tickets/categories", input),
  updateTicketCategory: (id: UUID, patch: TicketCategoryPatch) => api.patch<TicketCategoryDto>(`/tickets/categories/${id}`, patch),
  deactivateTicketCategory: (id: UUID) => api.del<TicketCategoryDto>(`/tickets/categories/${id}`),
  ticketKpis: () => api.get<TicketKpis>("/tickets/kpis"),
  listTicketsPage: (filters: TicketListFilter = {}) => api.page<Ticket>("/tickets", { limit: 100, ...filters }),
  listTickets: (filters: TicketListFilter = {}) => api.list<Ticket>("/tickets", { ...filters }),
  getTicket: (id: string) => api.get<TicketDetail>(`/tickets/${id}`),
  updateTicket: (id: string, patch: { status?: TicketStatus; priority?: TicketPriority }) => api.patch<Ticket>(`/tickets/${id}`, patch),
  assignTicket: (id: string, assignedToId: string | null) => api.post<Ticket>(`/tickets/${id}/assign`, { assignedToId }),
  /** `internal`: a private note. Otherwise the customer sees it and is told. */
  commentOnTicket: (id: string, body: string, internal = false) => api.post<TicketEvent>(`/tickets/${id}/comments`, { body, ...(internal ? { internal } : {}) }),
  bulkResolve: (ids: string[]) => api.post<{ count: number }>("/tickets/bulk-resolve", { ids }),
  /** Resolves up to 100 open/in-progress tickets matching a category (and optional area). */
  async bulkResolveMatching(filter: { categoryId: string; area?: string }): Promise<{ count: number; matched: number }> {
    const base = { categoryId: filter.categoryId, area: filter.area?.trim() || undefined, limit: BULK_RESOLVE_MAX };
    const [open, inProgress] = await Promise.all([
      api.page<Ticket>("/tickets", { ...base, status: "open" }),
      api.page<Ticket>("/tickets", { ...base, status: "in_progress" }),
    ]);
    const ids = [...open.data, ...inProgress.data].map((t) => t.id).slice(0, BULK_RESOLVE_MAX);
    const matched = open.meta.total + inProgress.meta.total;
    if (ids.length === 0) return { count: 0, matched };
    const r = await api.post<{ count: number }>("/tickets/bulk-resolve", { ids });
    return { count: r.count, matched };
  },
  /** Subscribers open their own; staff (tickets.respond) must pass `customerId`. */
  createTicket: (input: CreateTicketInput) =>
    api.post<Ticket>("/tickets", { ...input, templateData: input.templateData ?? {} }),
  /** GET /staff (needs staff.view). */
  listStaff: () => api.list<StaffMember>("/staff"),

  // --- tickets (subscriber) ---
  listMyTickets: (status?: TicketStatus) => api.list<Ticket>("/me/tickets", { status }),

  // --- feedback (staff) ---
  feedbackKpis: () => api.get<FeedbackKpis>("/feedback/kpis"),
  listFeedbackResponses: (q: { subjectType?: FeedbackSubjectType; category?: FeedbackCategory; customerId?: string; page?: number; limit?: number } = {}) =>
    api.page<FeedbackResponseDto>("/feedback/responses", { limit: 50, ...q }),
  listFeedbackRequestsPage: (q: { status?: "pending" | "submitted" | "expired"; subjectType?: FeedbackSubjectType; customerId?: string; page?: number; limit?: number } = {}) =>
    api.page<FeedbackRequestDto>("/feedback/requests", { limit: 50, ...q }),
  createFeedbackRequest: (input: CreateFeedbackRequestInput & { customerId: string }) =>
    api.post<CreateFeedbackRequestResult>("/feedback/requests", input),
  createFeedbackRequestForSegment: (input: CreateFeedbackRequestInput & { segment: CustomerSegment }) =>
    api.post<CreateFeedbackRequestResult>("/feedback/requests", input),
  sendFeedbackReminders: () => api.post<{ count: number }>("/feedback/requests/reminders"),

  // --- feedback (subscriber) ---
  listFeedbackRequests: () => api.list<FeedbackRequestDto>("/me/feedback/requests"),
  submitFeedback: (input: {
    requestId?: string;
    subjectType: FeedbackSubjectType;
    subjectId?: string | null;
    rating?: number;
    npsScore?: number;
    category?: FeedbackCategory | null;
    comment?: string | null;
  }) =>
    api.post<FeedbackResponseDto>("/me/feedback", {
      requestId: input.requestId,
      subjectType: input.subjectType,
      subjectId: input.subjectId ?? undefined,
      rating: input.rating,
      npsScore: input.npsScore,
      category: input.category ?? undefined,
      comment: input.comment?.trim() || undefined,
    }),

  // --- campaigns (staff) ---
  campaignKpis: () => api.get<CampaignKpis>("/campaigns/kpis"),
  listCampaigns: (q: { status?: CampaignStatus; page?: number; limit?: number } = {}) =>
    api.page<CampaignDto>("/campaigns", { limit: 100, ...q }),
  campaignAnalytics: (id: string) => api.get<CampaignAnalytics>(`/campaigns/${id}/analytics`),
  createCampaign: (input: CampaignInput) => api.post<CampaignDto>("/campaigns", input),
  updateCampaign: (id: string, patch: Partial<CampaignInput>) => api.patch<CampaignDto>(`/campaigns/${id}`, patch),
  pauseCampaign: (id: string, paused: boolean) => api.post<CampaignDto>(`/campaigns/${id}/pause`, { paused }),
  deleteCampaign: (id: string) => api.del(`/campaigns/${id}`),

  // --- campaigns (subscriber) ---
  campaignsForCustomer: () => api.list<PublicCampaign>("/me/campaigns"),
  trackCampaign: (input: { campaignId: string; event: "impression" | "click" | "dismiss" }) =>
    api.post<{ success: true; recorded: boolean }>(`/me/campaigns/${input.campaignId}/track`, { event: input.event }),

  // --- referrals (staff) ---
  getReferralProgram: () => api.get<ReferralProgramDto>("/referrals/program"),
  updateReferralProgram: (input: ReferralProgramInput) => api.put<ReferralProgramDto>("/referrals/program", input),
  referralKpis: () => api.get<ReferralKpis>("/referrals/kpis"),
  listReferralsPage: (q: { status?: ReferralStatus; referrerCustomerId?: string; search?: string; page?: number; limit?: number } = {}) =>
    api.page<ReferralDto>("/referrals", { limit: 50, ...q }),
  listReferrals: (q: { status?: ReferralStatus; referrerCustomerId?: string; search?: string } = {}) =>
    api.list<ReferralDto>("/referrals", { ...q }),

  // --- referrals (subscriber / public) ---
  getOrCreateMyReferralCode: () => api.get<MyReferral & { rewardDescription: string }>("/me/referrals/code"),
  listMyReferrals: () => api.list<MyReferral>("/me/referrals"),
  listMyRewards: () => api.list<ReferralRewardDto>("/me/referrals/rewards"),
  getReferralByCode: (code: string) =>
    api.get<{ valid: boolean; referrerFirstName: string | null; rewardDescription: string | null }>(`/public/referrals/${encodeURIComponent(code)}`),
  attributeReferralSignup: (input: { code: string; name?: string; email?: string; phone?: string; refereeName?: string; refereeEmail?: string; refereePhone?: string }) =>
    api.post<{ ok: true } | { ok: false; error: string }>("/public/referrals/attribute", {
      code: input.code,
      name: input.name ?? input.refereeName,
      email: input.email ?? input.refereeEmail,
      phone: input.phone ?? input.refereePhone,
    }),

  // --- overview ---
  getKpis: () => api.get<AdminKPIs>("/analytics/admin"),
};
