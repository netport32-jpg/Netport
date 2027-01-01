import { requestRef } from '../connections/connection-rules';
import type { campaigns, referralPrograms, referralRewards, referrals, RequestStatus, voucherRedemptions } from '../database/schema';
import { iso } from './segments';
import type { VoucherRow } from './voucher-rules';

export type CampaignRow = typeof campaigns.$inferSelect;
export type ReferralProgramRow = typeof referralPrograms.$inferSelect;
export type ReferralRow = typeof referrals.$inferSelect;
export type ReferralRewardRow = typeof referralRewards.$inferSelect;
export type RedemptionRow = typeof voucherRedemptions.$inferSelect;

export type CampaignStatus = 'scheduled' | 'active' | 'paused' | 'ended';

export function campaignStatus(c: CampaignRow, now = new Date()): CampaignStatus {
  if (c.isPaused) return 'paused';
  if (c.endsAt < now) return 'ended';
  if (c.startsAt > now) return 'scheduled';
  return 'active';
}

export interface CampaignStats {
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
}

/** Percentage with one decimal (CTR / CVR). */
export const percentRate = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);

/** Staff wire shape (matches frontend `Campaign` + computed status). */
export function toCampaignDto(c: CampaignRow, stats?: CampaignStats) {
  return {
    id: c.id,
    ispId: c.tenantId,
    title: c.title,
    description: c.description,
    ctaLabel: c.ctaLabel,
    ctaHref: c.ctaHref,
    bannerUrl: c.bannerUrl,
    accentColor: c.accentColor,
    audience: c.audience,
    audiencePlanIds: c.audiencePlanIds,
    audienceSegment: c.audienceSegment,
    audienceUserIds: c.audienceCustomerIds,
    channels: c.channels,
    linkedVoucherId: c.linkedVoucherId,
    offerRules: c.offerRules ?? null,
    startsAt: c.startsAt.toISOString(),
    endsAt: c.endsAt.toISOString(),
    isPaused: c.isPaused,
    status: campaignStatus(c),
    createdById: c.createdById,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    ...(stats
      ? { stats: { ...stats, ctr: percentRate(stats.clicks, stats.impressions), cvr: percentRate(stats.conversions, stats.clicks) } }
      : {}),
  };
}

/** Subscriber wire shape: no audience lists (they contain other customers' ids). */
export function toPublicCampaignDto(c: CampaignRow) {
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    ctaLabel: c.ctaLabel,
    ctaHref: c.ctaHref,
    bannerUrl: c.bannerUrl,
    accentColor: c.accentColor,
    channels: c.channels,
    linkedVoucherId: c.linkedVoucherId,
    offerRules: c.offerRules ?? null,
    startsAt: c.startsAt.toISOString(),
    endsAt: c.endsAt.toISOString(),
  };
}

/** Staff wire shape (matches frontend `Voucher`). */
export function toVoucherDto(v: VoucherRow, counts?: { redeemed: number; reserved: number }) {
  return {
    id: v.id,
    ispId: v.tenantId,
    code: v.code,
    type: v.type,
    value: v.value,
    eligiblePlanIds: v.eligiblePlanIds,
    assignmentScope: v.assignmentScope,
    assignedUserIds: v.assignedCustomerIds,
    segment: v.segment,
    maxRedemptions: v.maxRedemptions,
    maxPerUser: v.maxPerUser,
    validFrom: v.validFrom.toISOString(),
    validUntil: v.validUntil.toISOString(),
    isActive: v.isActive,
    createdById: v.createdById,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
    redemptionCount: counts?.redeemed ?? 0,
    reservedCount: counts?.reserved ?? 0,
  };
}

/** Subscriber wire shape: no assignment lists. */
export function toPublicVoucherDto(v: VoucherRow) {
  return {
    id: v.id,
    code: v.code,
    type: v.type,
    value: v.value,
    eligiblePlanIds: v.eligiblePlanIds,
    maxPerUser: v.maxPerUser,
    validFrom: v.validFrom.toISOString(),
    validUntil: v.validUntil.toISOString(),
  };
}

export function toRedemptionDto(r: RedemptionRow, j?: { voucherCode: string | null; customerName: string | null; customerAccount: string | null }) {
  return {
    id: r.id,
    voucherId: r.voucherId,
    voucherCode: j?.voucherCode ?? null,
    customerId: r.customerId,
    customerName: j?.customerName ?? null,
    customerAccount: j?.customerAccount ?? null,
    invoiceId: r.invoiceId,
    paymentId: r.paymentId,
    planId: r.planId,
    originalAmount: r.originalAmount,
    discountAmount: r.discountAmount,
    finalAmount: r.finalAmount,
    status: r.status,
    redeemedAt: r.redeemedAt.toISOString(),
  };
}

export function describeReward(p: Pick<ReferralProgramRow, 'rewardType' | 'rewardValue'>): string {
  switch (p.rewardType) {
    case 'credit':
      return `KES ${p.rewardValue.toLocaleString('en-KE')} account credit`;
    case 'free_days':
      return `${p.rewardValue} free day${p.rewardValue === 1 ? '' : 's'} of internet`;
    case 'discount':
      return `${p.rewardValue}% off your next renewal`;
    default:
      return 'A discount voucher';
  }
}

/** Matches frontend `ReferralProgram`. */
export function toProgramDto(p: ReferralProgramRow) {
  return {
    id: p.id,
    ispId: p.tenantId,
    name: p.name,
    isActive: p.isActive,
    rewardType: p.rewardType,
    rewardValue: p.rewardValue,
    rewardDescription: describeReward(p),
    linkedVoucherId: p.linkedVoucherId,
    minQualifyingPlanIds: p.minQualifyingPlanIds,
    maxReferralsPerMonth: p.maxReferralsPerMonth,
    qualifyingPaymentCount: p.qualifyingPaymentCount,
    referrerMinDays: p.referrerMinDays,
    startsAt: p.startsAt.toISOString(),
    endsAt: iso(p.endsAt),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/** Where a friend reward stands. 'not_given' is one that should have been given but could not be. */
export function rewardState(r: ReferralRewardRow, now = new Date()): { state: 'waiting' | 'given' | 'not_given' | 'cancelled'; waitingUntil: string | null } {
  if (r.takenBackAt || r.status === 'revoked') return { state: 'cancelled', waitingUntil: null };
  if (r.givenAt) return { state: 'given', waitingUntil: null };
  // The job runs every hour: for a day after the date it is simply about to be given.
  const waiting = !!r.giveAfter && r.giveAfter.getTime() > now.getTime() - 86_400_000;
  return { state: waiting ? 'waiting' : 'not_given', waitingUntil: waiting ? iso(r.giveAfter) : null };
}

/** Staff wire shape (matches frontend `Referral`). */
export function toReferralDto(r: ReferralRow, j: { reward?: ReferralRewardRow | null; referrerName: string | null; refereeCustomerName: string | null; shareUrl: string; request?: { id: string; number: number; status: RequestStatus } | null }) {
  return {
    id: r.id,
    programId: r.programId,
    referrerCustomerId: r.referrerCustomerId,
    referrerName: j.referrerName,
    refereeCustomerId: r.refereeCustomerId,
    refereeName: j.refereeCustomerName ?? r.refereeName,
    code: r.code,
    shareUrl: j.shareUrl,
    refereeEmail: r.refereeEmail,
    refereePhone: r.refereePhone,
    status: r.status,
    reward: j.reward ? { ...rewardState(j.reward), description: describeReward(j.reward), givenAt: iso(j.reward.givenAt), reason: j.reward.takenBackReason, toRecover: j.reward.recoverCents / 100 } : null,
    qualifyingPaymentId: r.qualifyingPaymentId,
    /** Their request to be connected, when they made one. */
    request: j.request ? { id: j.request.id, ref: requestRef(j.request.number), status: j.request.status } : null,
    createdAt: r.createdAt.toISOString(),
    qualifiedAt: iso(r.qualifiedAt),
    rewardedAt: iso(r.rewardedAt),
  };
}

export const firstName = (name: string | null | undefined) => (name ? name.trim().split(/\s+/)[0] : null);

/** Referrer's view of their own referrals: the referee is identified by first name only. */
export function toMyReferralDto(r: ReferralRow, j: { reward?: ReferralRewardRow | null; refereeCustomerName: string | null; shareUrl: string }) {
  return {
    id: r.id,
    programId: r.programId,
    code: r.code,
    shareUrl: j.shareUrl,
    refereeName: firstName(j.refereeCustomerName ?? r.refereeName),
    status: r.status,
    reward: j.reward ? rewardState(j.reward) : null,
    createdAt: r.createdAt.toISOString(),
    qualifiedAt: iso(r.qualifiedAt),
    rewardedAt: iso(r.rewardedAt),
  };
}

/** `voucher` is the personal code made for a discount or voucher reward. */
export function toRewardDto(r: ReferralRewardRow, voucher?: { code: string | null; used: boolean; validUntil: Date | null }) {
  const code = r.givenAt ? (voucher?.code ?? null) : null;
  return {
    id: r.id,
    referralId: r.referralId,
    customerId: r.customerId,
    rewardType: r.rewardType,
    rewardValue: r.rewardValue,
    rewardDescription: describeReward(r),
    voucherId: r.givenAt ? r.voucherId : null,
    voucherCode: code,
    status: code && voucher?.used ? ('consumed' as const) : r.status,
    /** Null = promised but not given yet. */
    givenAt: iso(r.givenAt),
    ...rewardState(r),
    expiresAt: iso(code ? (voucher?.validUntil ?? null) : r.expiresAt),
    createdAt: r.createdAt.toISOString(),
  };
}
