/**
 * Phase-2/3 domain types. Kept separate from `types.ts` to avoid
 * touching the existing customer-portal contract while we extend.
 */

import type { ISODate, TicketPriority, TicketStatus, UUID } from "./types";
import type { PermissionCode, PresetRoleSlug } from "./rbac";

// ============================ RBAC ============================

export type StaffStatus = "active" | "suspended" | "invited";

export interface StaffRole {
  id: UUID;
  ispId: UUID;
  name: string;
  slug: string;
  description: string;
  isPreset: boolean;
  parentPresetSlug: PresetRoleSlug | null;
  permissions: PermissionCode[];
  /** Approval limits; extendDays null = unlimited, absent = the default (1 day). */
  limits?: { extendDays?: number | null };
  createdAt: ISODate;
  updatedAt: ISODate;
}

export interface StaffUser {
  id: UUID;
  ispId: UUID;
  fullName: string;
  email: string;
  phone?: string;
  department?: string;
  /** Customers type this in the app to rate the person who helped them. */
  reviewCode?: string;
  /** Per-ISP number customers can find them by ("No. 12"). */
  staffNumber?: number;
  /** False for field staff added without an email (never sign in, no seat). */
  canSignIn?: boolean;
  status: StaffStatus;
  /** The workspace owner always keeps Super Admin and can't be suspended. */
  isOwner?: boolean;
  roleIds: UUID[];
  lastSeenAt?: ISODate;
  lastLoginAt?: ISODate;
  createdAt: ISODate;
  /** Two-step sign-in set up; when not, the date it becomes required at sign-in (if it is). */
  mfaEnrolled?: boolean;
  mfaSetupBy?: ISODate | null;
}

/** Body of POST /staff/invite. */
export interface StaffInviteInput {
  fullName: string;
  /** null: field member who never signs in. */
  email: string | null;
  phone?: string | null;
  department?: string | null;
  roleIds: UUID[];
}

/** Row of GET /permissions (server catalogue). */
export interface PermissionCatalogueEntry {
  code: string;
  module: string;
  label: string;
  description: string;
}

export type AuditActorType = "staff" | "customer" | "system" | "platform_owner";

export interface AuditLog {
  id: UUID;
  ispId: UUID;
  actorId: UUID | null;
  actorType: AuditActorType;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  createdAt: ISODate;
}

// ========================== Vouchers ==========================

export type VoucherType = "full" | "percent" | "fixed";
export type VoucherAssignmentScope = "public" | "users" | "segment";
export type VoucherSegment = "all" | "active" | "expiring" | "suspended";

export interface Voucher {
  id: UUID;
  ispId: UUID;
  code: string;
  type: VoucherType;
  value: number;
  eligiblePlanIds: UUID[];
  assignmentScope: VoucherAssignmentScope;
  assignedUserIds?: UUID[];
  segment?: VoucherSegment | null;
  maxRedemptions: number | null;
  maxPerUser: number;
  validFrom: ISODate;
  validUntil: ISODate;
  isActive: boolean;
  createdById: UUID;
  createdAt: ISODate;
  updatedAt: ISODate;
  /** Staff list only: applied / reserved redemption counts. */
  redemptionCount?: number;
  reservedCount?: number;
}

/** Body of POST /vouchers (PATCH accepts a partial). Dates are ISO datetimes with offset. */
export interface VoucherCreateInput {
  code: string;
  type: VoucherType;
  value?: number;
  eligiblePlanIds?: UUID[];
  assignmentScope: VoucherAssignmentScope;
  assignedUserIds?: UUID[];
  segment?: VoucherSegment | null;
  maxRedemptions?: number | null;
  maxPerUser?: number;
  validFrom: ISODate;
  validUntil: ISODate;
  isActive?: boolean;
}

export type VoucherRedemptionStatus = "reserved" | "applied" | "expired" | "reverted";

export interface VoucherRedemption {
  id: UUID;
  voucherId: UUID;
  voucherCode?: string | null;
  customerId: UUID;
  customerName?: string | null;
  customerAccount?: string | null;
  invoiceId?: UUID | null;
  paymentId?: UUID | null;
  planId: UUID | null;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  status: VoucherRedemptionStatus;
  redeemedAt: ISODate;
}

export interface VoucherQuote {
  original: number;
  discount: number;
  final: number;
  voucherId: UUID | null;
}

export interface VoucherKpis {
  totalCreated: number;
  active: number;
  redeemed: number;
  /** Redemptions held on unpaid invoices. */
  reserved: number;
  unused: number;
  revenueImpact: number;
  /** 0..1 */
  redemptionRate: number;
}

// ====================== Smart Tickets =========================

export type TicketCategorySlug =
  | "relocation"
  | "outage"
  | "slow_internet"
  | "payment_issue"
  | "installation"
  | "upgrade"
  | "downgrade"
  | "router"
  | "billing"
  | "general";

export interface TicketCategory {
  id: UUID;
  ispId: UUID;
  slug: TicketCategorySlug;
  name: string;
  description: string;
  icon: string;
  defaultPriority: TicketPriority;
  slaHours: number;
  isActive: boolean;
}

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

export interface TicketTemplate {
  id: UUID;
  categoryId: UUID;
  subjectTemplate: string;
  instructions?: string;
  fields: TicketTemplateField[];
}

export interface SmartTicket {
  id: UUID;
  ispId: UUID;
  customerId: UUID;
  customerName: string;
  customerAccount: string;
  categoryId: UUID;
  categorySlug: TicketCategorySlug;
  templateId?: UUID;
  templateData: Record<string, string>;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  area?: string;
  assignedTo?: UUID;
  assignedToName?: string;
  slaDueAt?: ISODate;
  resolvedAt?: ISODate;
  escalatedAt?: ISODate;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export interface TicketKpis {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  overdueSLA: number;
  avgResolutionHours: number;
  byCategory: { slug: TicketCategorySlug; name: string; count: number }[];
}

// ========================= Feedback ===========================

export type FeedbackTrigger = "ticket_resolved" | "manual" | "periodic_nps" | "post_payment";
export type FeedbackSubjectType = "ticket" | "job" | "staff" | "service" | "app" | "billing";
export type FeedbackCategory = "internet_quality" | "speed" | "billing" | "app" | "support";
export type FeedbackAudienceSegment = "all" | "active" | "suspended" | "pending" | "new";

export interface FeedbackRequest {
  id: UUID;
  ispId: UUID;
  customerId: UUID;
  customerName: string;
  trigger: FeedbackTrigger;
  subjectType: FeedbackSubjectType;
  subjectId?: string;
  prompt: string;
  expiresAt: ISODate;
  status: "pending" | "submitted" | "expired";
  createdAt: ISODate;
  recipientMode?: "individual" | "segment";
  segment?: FeedbackAudienceSegment;
  lastReminderAt?: ISODate;
  reminderCount?: number;
}

export interface FeedbackResponse {
  id: UUID;
  requestId: UUID;
  customerId: UUID;
  customerName: string;
  subjectType: FeedbackSubjectType;
  subjectId?: string;
  rating?: number;       // 1-5
  npsScore?: number;     // 0-10
  category?: FeedbackCategory;
  comment?: string;
  submittedAt: ISODate;
}

export interface FeedbackKpis {
  totalResponses: number;
  avgRating: number;          // 1-5
  npsScore: number;           // -100..100
  csatRate: number;           // % rating >= 4
  ticketSatisfactionRate: number;
  byCategory: { category: FeedbackCategory; avg: number; count: number }[];
  trend: { week: string; avg: number; nps: number }[];
}

// ========================= Campaigns ==========================

export type CampaignAudience = "all" | "plan" | "segment" | "users";
export type CampaignChannel = "in_app" | "push" | "sms" | "dashboard_card";
export type CampaignStatus = "draft" | "scheduled" | "active" | "paused" | "ended";
export type CampaignSegment = "active" | "expiring" | "suspended" | "new";

export interface Campaign {
  id: UUID;
  ispId: UUID;
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  bannerUrl?: string;
  accentColor: string;
  audience: CampaignAudience;
  audiencePlanIds?: UUID[];
  audienceSegment?: CampaignSegment;
  audienceUserIds?: UUID[];
  channels: CampaignChannel[];
  linkedVoucherId?: UUID;
  startsAt: ISODate;
  endsAt: ISODate;
  isPaused: boolean;
  createdById: UUID;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export type CampaignEventType = "impression" | "click" | "dismiss" | "conversion";

export interface CampaignEvent {
  id: UUID;
  campaignId: UUID;
  customerId?: UUID;
  event: CampaignEventType;
  paymentId?: UUID;
  revenue: number;
  createdAt: ISODate;
}

export interface CampaignKpis {
  total: number;
  active: number;
  scheduled: number;
  ended: number;
  totalImpressions: number;
  totalClicks: number;
  totalConversions: number;
  totalRevenue: number;
  ctr: number;
  cvr: number;
}

export interface CampaignAnalytics {
  campaign: Campaign;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
  ctr: number;
  cvr: number;
}

// ========================== Referrals =========================

export type ReferralRewardType = "discount" | "free_days" | "credit" | "voucher";
export type ReferralStatus = "pending" | "signed_up" | "qualified" | "rewarded" | "rejected" | "expired";
export type ReferralRewardStatus = "pending" | "available" | "consumed" | "expired" | "revoked";

export interface ReferralProgram {
  id: UUID;
  ispId: UUID;
  name: string;
  isActive: boolean;
  rewardType: ReferralRewardType;
  rewardValue: number;
  linkedVoucherId?: UUID;
  minQualifyingPlanIds: UUID[];
  maxReferralsPerMonth: number;
  qualifyingPaymentCount: number;
  /** Days as a customer before someone may invite friends (0 = straight away). */
  referrerMinDays: number;
  startsAt: ISODate;
  endsAt: ISODate;
}

export interface Referral {
  id: UUID;
  programId: UUID;
  referrerCustomerId: UUID;
  referrerName: string;
  refereeCustomerId?: UUID;
  refereeName?: string;
  code: string;
  shareUrl: string;
  refereeEmail?: string;
  refereePhone?: string;
  status: ReferralStatus;
  qualifyingPaymentId?: UUID;
  createdAt: ISODate;
  qualifiedAt?: ISODate;
  rewardedAt?: ISODate;
}

export interface ReferralReward {
  id: UUID;
  referralId: UUID;
  customerId: UUID;
  rewardType: ReferralRewardType;
  rewardValue: number;
  voucherId?: UUID;
  status: ReferralRewardStatus;
  expiresAt?: ISODate;
  createdAt: ISODate;
}

export interface ReferralKpis {
  totalReferrals: number;
  qualified: number;
  rewarded: number;
  conversionRate: number;
  revenueFromReferrals: number;
  rewardCost: number;
  topReferrers: { customerId: UUID; name: string; count: number; revenue: number }[];
}
