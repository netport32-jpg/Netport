/**
 * Subscriber-portal endpoints that aren't covered by `api.ts`
 * (tickets, feedback, campaigns, vouchers, referrals, router self-service).
 */
import { api, request } from "./api";
import type { RouterCommand, Ticket, TicketPriority } from "./types";
import type {
  FeedbackSubjectType,
  ReferralRewardStatus,
  ReferralRewardType,
  ReferralStatus,
  TicketTemplateField,
  VoucherQuote,
  VoucherType,
} from "./advanced-types";

// ---------------------------------------------------------------- tickets

export interface PortalTicketCategory {
  id: string;
  ispId: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  defaultPriority: TicketPriority;
  slaHours: number;
  isActive: boolean;
  sortOrder: number;
  template: {
    id: string;
    categoryId: string;
    subjectTemplate: string;
    instructions: string | null;
    fields: TicketTemplateField[];
  } | null;
}

export interface TicketEvent {
  id: string;
  ticketId: string;
  type: string;
  actorType: "staff" | "customer" | "system";
  actorId: string | null;
  actorName: string | null;
  body: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
}

export type TicketDetail = Ticket & { events: TicketEvent[] };

export const listTicketCategories = () => api.list<PortalTicketCategory>("/tickets/categories");
export const listMyTickets = () => api.list<Ticket>("/me/tickets");
export const getMyTicket = (id: string) => api.get<TicketDetail>(`/tickets/${id}`);
/** The server builds the subject from the category template. */
export const createMyTicket = (input: { categoryId: string; templateData: Record<string, string>; description?: string; priority?: TicketPriority }) =>
  api.post<Ticket>("/tickets", input);
export const commentOnTicket = (id: string, body: string) => api.post<TicketEvent>(`/tickets/${id}/comments`, { body });

// ---------------------------------------------------------------- feedback

export interface MyFeedbackRequest {
  id: string;
  subjectType: FeedbackSubjectType;
  subjectId: string | null;
  prompt: string;
  expiresAt: string;
  status: "pending" | "submitted" | "expired";
  createdAt: string;
}

export const listMyFeedbackRequests = () => api.list<MyFeedbackRequest>("/me/feedback/requests");
export const submitFeedback = (input: { requestId?: string; staffCode?: string; subjectType: FeedbackSubjectType; subjectId?: string; rating?: number; npsScore?: number; comment?: string }) =>
  api.post<{ id: string }>("/me/feedback", input);
/** First name and team of the person behind a review code (from their badge or job card). */
export const lookupStaffCode = (code: string) => api.get<{ code: string; name: string; department: string | null }>(`/me/staff/${encodeURIComponent(code)}`);

/** A team member as customers see them: "Peter K.", team and staff number. */
export interface StaffCard {
  code: string;
  name: string;
  department: string | null;
  staffNumber: number;
}
/** Search by name, staff number ("12", "No. 12") or badge code. */
export const searchStaff = (q: string) => api.get<{ data: StaffCard[] }>("/me/staff/search", { q });
/** People who installed, repaired or answered for me lately. */
export const staffWhoHelpedMe = () => api.get<{ data: (StaffCard & { what: string; at: string })[] }>("/me/staff/recent");

// ---------------------------------------------------------------- campaigns

export interface MyCampaign {
  id: string;
  title: string;
  description: string;
  ctaLabel: string;
  /** In-app path (`/app/...`) or an https:// link. */
  ctaHref: string | null;
  bannerUrl: string | null;
  /** HSL triplet ("162 75% 43%") or hex colour. */
  accentColor: string;
  channels: string[];
  linkedVoucherId: string | null;
  startsAt: string;
  endsAt: string;
}

export const listMyCampaigns = () => api.list<MyCampaign>("/me/campaigns");
export const trackCampaign = (id: string, event: "impression" | "click" | "dismiss") =>
  api.post<{ success: true; recorded: boolean }>(`/me/campaigns/${id}/track`, { event });

// ---------------------------------------------------------------- vouchers

export interface MyVoucher {
  id: string;
  code: string;
  type: VoucherType;
  value: number;
  eligiblePlanIds: string[];
  maxPerUser: number;
  validFrom: string;
  validUntil: string;
}

export type VoucherQuoteResult = { ok: true; quote: VoucherQuote; voucher: MyVoucher } | { ok: false; error: string };

export const listMyVouchers = () => api.list<MyVoucher>("/me/vouchers");
export const quoteMyVoucher = (code: string, planId: string) => api.post<VoucherQuoteResult>("/me/vouchers/quote", { code, planId });

export function voucherLabel(v: Pick<MyVoucher, "type" | "value">): string {
  if (v.type === "full") return "Free — full plan covered";
  if (v.type === "percent") return `${v.value}% off`;
  return `KES ${v.value.toLocaleString()} off`;
}

// ---------------------------------------------------------------- referrals

/** not_given: it should have been given by now, but could not be. */
export type RewardState = "waiting" | "given" | "not_given" | "cancelled";

export interface MyReferral {
  id: string;
  programId: string;
  code: string;
  shareUrl: string;
  /** Referee's first name only. */
  refereeName: string | null;
  status: ReferralStatus;
  reward?: { state: RewardState; waitingUntil: string | null } | null;
  createdAt: string;
  qualifiedAt: string | null;
  rewardedAt: string | null;
}

export type MyReferralCode = MyReferral & { rewardDescription: string };

export interface MyReferralReward {
  id: string;
  referralId: string;
  customerId: string;
  rewardType: ReferralRewardType;
  rewardValue: number;
  rewardDescription: string;
  voucherId: string | null;
  /** The customer's own code, for a discount or voucher reward. */
  voucherCode: string | null;
  status: ReferralRewardStatus;
  /** Null = earned, but the ISP has not given it yet. */
  givenAt: string | null;
  state?: RewardState;
  /** The day a waiting reward is given, if the friend's payment still stands. */
  waitingUntil?: string | null;
  expiresAt: string | null;
  createdAt: string;
}

/** Throws `REFERRALS_INACTIVE` (422) when the ISP isn't running a programme. */
export const getMyReferralCode = () => api.get<MyReferralCode>("/me/referrals/code");
export const listMyReferrals = () => api.page<MyReferral>("/me/referrals", { limit: 100 });
export const listMyReferralRewards = () => api.page<MyReferralReward>("/me/referrals/rewards", { limit: 100 });

export interface PublicReferralLookup {
  valid: boolean;
  referrerFirstName: string | null;
  rewardDescription: string | null;
}

export const lookupReferral = (code: string) =>
  request<PublicReferralLookup>(`/public/referrals/${encodeURIComponent(code)}`, { noRefresh: true });

// ---------------------------------------------------------------- router self-service

export const changeMyWifiPassword = (newPassword: string, idempotencyKey: string) =>
  api.post<RouterCommand>("/me/router/wifi-password", { newPassword, idempotencyKey });
export const getMyRouterCommand = (id: string) =>   api.get<RouterCommand>(`/me/router/commands/${id}`);
