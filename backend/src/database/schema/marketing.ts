import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customerCredits, customers, invoices, payments, plans } from './billing';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export type VoucherType = 'full' | 'percent' | 'fixed';
export type VoucherScope = 'public' | 'users' | 'segment';
export type VoucherSegment = 'all' | 'active' | 'expiring' | 'suspended';

export const vouchers = pgTable(
  'vouchers',
  {
    id: pk(),
    tenantId: tenantRef(),
    code: text('code').notNull(),
    type: text('type').$type<VoucherType>().notNull(),
    value: integer('value').notNull().default(0),
    eligiblePlanIds: jsonb('eligible_plan_ids').$type<string[]>().notNull().default([]),
    assignmentScope: text('assignment_scope').$type<VoucherScope>().notNull().default('public'),
    assignedCustomerIds: jsonb('assigned_customer_ids').$type<string[]>().notNull().default([]),
    segment: text('segment').$type<VoucherSegment>(),
    maxRedemptions: integer('max_redemptions'),
    maxPerUser: integer('max_per_user').notNull().default(1),
    validFrom: ts('valid_from').notNull(),
    validUntil: ts('valid_until').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdById: uuid('created_by_id'),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('vouchers_tenant_code_uq').on(t.tenantId, sql`upper(${t.code})`)],
);

export const voucherRedemptions = pgTable(
  'voucher_redemptions',
  {
    id: pk(),
    tenantId: tenantRef(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => vouchers.id),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id').references(() => invoices.id),
    paymentId: uuid('payment_id').references(() => payments.id),
    planId: uuid('plan_id').references(() => plans.id),
    originalAmount: integer('original_amount').notNull(),
    discountAmount: integer('discount_amount').notNull(),
    finalAmount: integer('final_amount').notNull(),
    status: text('status').$type<'reserved' | 'applied' | 'expired' | 'reverted'>().notNull().default('reserved'),
    redeemedAt: createdAt(),
  },
  (t) => [
    index('voucher_redemptions_payment_id_fk_idx').on(t.paymentId),
    index('voucher_redemptions_invoice_id_fk_idx').on(t.invoiceId),
    index('voucher_redemptions_customer_id_fk_idx').on(t.customerId),
    index('voucher_redemptions_voucher_id_fk_idx').on(t.voucherId),
    index('voucher_redemptions_voucher_idx').on(t.tenantId, t.voucherId),
    index('voucher_redemptions_customer_idx').on(t.tenantId, t.customerId),
  ],
);

export const referralPrograms = pgTable(
  'referral_programs',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull().default('Refer a friend'),
    isActive: boolean('is_active').notNull().default(false),
    rewardType: text('reward_type').$type<'discount' | 'free_days' | 'credit' | 'voucher'>().notNull().default('credit'),
    rewardValue: integer('reward_value').notNull().default(0),
    linkedVoucherId: uuid('linked_voucher_id'),
    minQualifyingPlanIds: jsonb('min_qualifying_plan_ids').$type<string[]>().notNull().default([]),
    maxReferralsPerMonth: integer('max_referrals_per_month').notNull().default(10),
    qualifyingPaymentCount: integer('qualifying_payment_count').notNull().default(1),
    /** Days someone must be a customer before inviting friends; the ISP sets it (0 = straight away). */
    referrerMinDays: integer('referrer_min_days').notNull().default(0),
    startsAt: ts('starts_at').notNull().defaultNow(),
    endsAt: ts('ends_at'),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('referral_programs_tenant_uq').on(t.tenantId)],
);

export type ReferralStatus = 'pending' | 'signed_up' | 'qualified' | 'rewarded' | 'rejected' | 'expired';

export const referrals = pgTable(
  'referrals',
  {
    id: pk(),
    tenantId: tenantRef(),
    programId: uuid('program_id')
      .notNull()
      .references(() => referralPrograms.id, { onDelete: 'cascade' }),
    referrerCustomerId: uuid('referrer_customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    refereeCustomerId: uuid('referee_customer_id').references(() => customers.id, { onDelete: 'set null' }),
    code: text('code').notNull(),
    refereeName: text('referee_name'),
    refereeEmail: text('referee_email'),
    refereePhone: text('referee_phone'),
    status: text('status').$type<ReferralStatus>().notNull().default('pending'),
    qualifyingPaymentId: uuid('qualifying_payment_id'),
    qualifiedAt: ts('qualified_at'),
    rewardedAt: ts('rewarded_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('referrals_referee_customer_id_fk_idx').on(t.refereeCustomerId),
    index('referrals_referrer_customer_id_fk_idx').on(t.referrerCustomerId),
    uniqueIndex('referrals_tenant_code_uq').on(t.tenantId, sql`upper(${t.code})`),
    index('referrals_referrer_idx').on(t.tenantId, t.referrerCustomerId),
  ],
);

export type RewardTakenBackReason = 'payment_reversed' | 'payment_moved' | 'friend_left' | 'referrer_left';

export const referralRewards = pgTable(
  'referral_rewards',
  {
    id: pk(),
    tenantId: tenantRef(),
    referralId: uuid('referral_id')
      .notNull()
      .references(() => referrals.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    rewardType: text('reward_type').$type<'discount' | 'free_days' | 'credit' | 'voucher'>().notNull(),
    rewardValue: integer('reward_value').notNull(),
    voucherId: uuid('voucher_id'),
    status: text('status').$type<'pending' | 'available' | 'consumed' | 'expired' | 'revoked'>().notNull().default('available'),
    expiresAt: ts('expires_at'),
    /** When it was really given; null = promised, not given yet. */
    givenAt: ts('given_at'),
    /** The line in the customer's credit ledger (credit rewards). */
    creditId: uuid('credit_id').references(() => customerCredits.id, { onDelete: 'set null' }),
    /** The friend's payment must still stand on this day. Null = made before rewards waited: never touched. */
    giveAfter: ts('give_after'),
    takenBackAt: ts('taken_back_at'),
    takenBackReason: text('taken_back_reason').$type<RewardTakenBackReason>(),
    /** The minus line that removed the unused part of a credit reward. */
    takenBackCreditId: uuid('taken_back_credit_id').references(() => customerCredits.id, { onDelete: 'set null' }),
    /** The part that was already used, in cents: staff decide what to do about it. */
    recoverCents: bigint('recover_cents', { mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('referral_rewards_taken_back_credit_id_fk_idx').on(t.takenBackCreditId),
    index('referral_rewards_due_idx').on(t.giveAfter).where(sql`given_at is null and taken_back_at is null and give_after is not null`),
    index('referral_rewards_credit_id_fk_idx').on(t.creditId),
    index('referral_rewards_customer_id_fk_idx').on(t.customerId),
    uniqueIndex('referral_rewards_referral_uq').on(t.referralId),
  ],
);

/**
 * Conditional offer attached to a campaign (Customer Service Week, etc.).
 * Window is campaign startsAt/endsAt. Evaluated at pay-sheet / daily job.
 */
export type OfferAudience = 'active' | 'expiring_in_days' | 'expired' | 'inactive_days';
export type OfferType = 'extra_days' | 'amount_off_fixed' | 'percent_off';

export interface CampaignOfferRules {
  audience: OfferAudience;
  /** Days for expiring_in_days / inactive_days (default 3 / 30). */
  audienceDays?: number;
  offerType: OfferType;
  offerValue: number;
  /**
   * When false (default): if a voucher is already on the invoice, skip money offers
   * (extra_days may still apply). When true: stack money offer + voucher, capped at subtotal.
   */
  stackWithVoucher?: boolean;
  /** Prefer paying before the invoice due date (default true for money/extra offers). */
  requirePayBeforeDue?: boolean;
}

export const campaigns = pgTable(
  'campaigns',
  {
    id: pk(),
    tenantId: tenantRef(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    ctaLabel: text('cta_label').notNull(),
    ctaHref: text('cta_href').notNull().default('/app/subscription'),
    bannerUrl: text('banner_url'),
    accentColor: text('accent_color').notNull().default('162 75% 43%'),
    audience: text('audience').$type<'all' | 'plan' | 'segment' | 'users'>().notNull().default('all'),
    audiencePlanIds: jsonb('audience_plan_ids').$type<string[]>().notNull().default([]),
    audienceSegment: text('audience_segment').$type<'active' | 'expiring' | 'suspended' | 'new'>(),
    audienceCustomerIds: jsonb('audience_customer_ids').$type<string[]>().notNull().default([]),
    channels: jsonb('channels').$type<string[]>().notNull().default(['dashboard_card', 'in_app']),
    linkedVoucherId: uuid('linked_voucher_id'),
    /** Conditional offer rules (null = banner-only campaign). */
    offerRules: jsonb('offer_rules').$type<CampaignOfferRules | null>(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    isPaused: boolean('is_paused').notNull().default(false),
    createdById: uuid('created_by_id'),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('campaigns_tenant_idx').on(t.tenantId, t.startsAt)],
);

/** One offer a day per customer, from any campaign or bulk message: the unique key holds the limit. */
export const offerSends = pgTable(
  'offer_sends',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    /** Calendar day in Kenya. */
    day: date('day').notNull(),
    source: text('source').$type<'campaign' | 'broadcast'>().notNull(),
    sourceId: uuid('source_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('offer_sends_day_uq').on(t.tenantId, t.customerId, t.day),
    index('offer_sends_customer_id_fk_idx').on(t.customerId),
    index('offer_sends_tenant_day_idx').on(t.tenantId, t.day),
  ],
);

export type CampaignEventKind = 'impression' | 'click' | 'dismiss' | 'conversion' | 'offer_notified' | 'offer_applied';

export const campaignEvents = pgTable(
  'campaign_events',
  {
    id: pk(),
    tenantId: tenantRef(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id'),
    event: text('event').$type<CampaignEventKind>().notNull(),
    paymentId: uuid('payment_id'),
    revenue: integer('revenue').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('campaign_events_campaign_id_fk_idx').on(t.campaignId),
    index('campaign_events_campaign_idx').on(t.tenantId, t.campaignId, t.event),
    uniqueIndex('campaign_events_offer_notified_uq')
      .on(t.tenantId, t.campaignId, t.customerId)
      .where(sql`event = 'offer_notified'`),
  ],
);

export const feedbackRequests = pgTable(
  'feedback_requests',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    trigger: text('trigger').$type<'ticket_resolved' | 'job_completed' | 'manual' | 'periodic_nps' | 'post_payment'>().notNull(),
    subjectType: text('subject_type').$type<'ticket' | 'job' | 'staff' | 'service' | 'app' | 'billing'>().notNull(),
    subjectId: text('subject_id'),
    prompt: text('prompt').notNull(),
    expiresAt: ts('expires_at').notNull(),
    status: text('status').$type<'pending' | 'submitted' | 'expired'>().notNull().default('pending'),
    recipientMode: text('recipient_mode').$type<'individual' | 'segment'>().notNull().default('individual'),
    segment: text('segment'),
    lastReminderAt: ts('last_reminder_at'),
    reminderCount: integer('reminder_count').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('feedback_requests_customer_id_fk_idx').on(t.customerId),
    index('feedback_requests_customer_idx').on(t.tenantId, t.customerId, t.status),
    uniqueIndex('feedback_requests_ticket_uq')
      .on(t.tenantId, t.subjectType, t.subjectId)
      .where(sql`trigger = 'ticket_resolved'`),
    uniqueIndex('feedback_requests_job_uq')
      .on(t.tenantId, t.subjectType, t.subjectId)
      .where(sql`trigger = 'job_completed'`),
  ],
);

export const feedbackResponses = pgTable(
  'feedback_responses',
  {
    id: pk(),
    tenantId: tenantRef(),
    requestId: uuid('request_id').references(() => feedbackRequests.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    subjectType: text('subject_type').$type<'ticket' | 'job' | 'staff' | 'service' | 'app' | 'billing'>().notNull(),
    subjectId: text('subject_id'),
    /** The person who served the customer: ticket assignee, job technician, or the staff member rated by code. */
    staffId: uuid('staff_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    rating: integer('rating'),
    npsScore: integer('nps_score'),
    category: text('category').$type<'internet_quality' | 'speed' | 'billing' | 'app' | 'support'>(),
    comment: text('comment'),
    /** The rated person really served this customer (system-sent request, or a recent job/ticket). */
    verified: boolean('verified').notNull().default(true),
    /** Counts toward the score: verified, and this customer's latest rating of this person. */
    counted: boolean('counted').notNull().default(true),
    /** Given within 15 minutes of the technician closing a visit (possibly in front of them). */
    onSpot: boolean('on_spot').notNull().default(false),
    submittedAt: createdAt(),
  },
  (t) => [
    index('feedback_responses_customer_id_fk_idx').on(t.customerId),
    index('feedback_responses_tenant_idx').on(t.tenantId, t.submittedAt),
    index('feedback_responses_staff_idx').on(t.tenantId, t.staffId, t.submittedAt),
    uniqueIndex('feedback_responses_request_uq').on(t.requestId),
  ],
);
