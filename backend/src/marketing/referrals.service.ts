import { Injectable, OnModuleInit } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  connectionRequests,
  customerCredits,
  customers,
  notifications,
  payments,
  plans,
  referralPrograms,
  referralRewards,
  referrals,
  serviceExtensions,
  subscriptions,
  tenants,
  tenantSettings,
  voucherRedemptions,
  vouchers,
  type ReferralStatus,
} from '../database/schema';
import { badRequest, conflict, unprocessable } from '../common/errors';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { CustomerControlService } from '../customers/control/customer-control.service';
import { PaymentHooks } from '../payments/payment-hooks';
import { likePattern } from './segments';
import { checkInviteeFraud, checkReferrerEligibility, underMonthlyCap } from './referral-fraud';
import {
  describeReward,
  firstName,
  toMyReferralDto,
  toProgramDto,
  toReferralDto,
  toRewardDto,
  type ReferralProgramRow,
} from './marketing.dto';

export interface ProgramInput {
  name: string;
  isActive: boolean;
  rewardType: ReferralProgramRow['rewardType'];
  rewardValue: number;
  linkedVoucherId?: string | null;
  minQualifyingPlanIds: string[];
  maxReferralsPerMonth: number;
  qualifyingPaymentCount: number;
  referrerMinDays?: number;
  startsAt: string;
  endsAt?: string | null;
}

export type Attribution = { ok: true; referralId: string } | { ok: false; code: 'REFERRAL_INVALID' | 'INVITEE_ALREADY_CUSTOMER' | 'SELF_REFERRAL'; error: string };

export interface AttributionInput {
  code: string;
  name?: string;
  email?: string;
  phone?: string;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomSuffix = (n = 5) => Array.from({ length: n }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
const DAY = 86_400_000;
/** How long a personal reward code can be used. */
const REWARD_CODE_DAYS = 365;
/** A payment that really reached the customer's account: not a repeat, not a reversed one. */
const CREDITED = and(eq(payments.status, 'success'), isNotNull(payments.creditedAt));
const INVALID_CODE = 'This referral link is not valid. Ask your friend for a new one.';

const referee = alias(customers, 'referee');

function programLive(p: ReferralProgramRow | undefined, now = new Date()): p is ReferralProgramRow {
  return !!p && p.isActive && p.startsAt <= now && (!p.endsAt || p.endsAt > now);
}

function joinUrl(slug: string, code: string): string {
  const app = new URL(env.PUBLIC_APP_URL);
  if (env.TENANT_BASE_DOMAIN === 'localhost' || app.hostname === 'localhost') {
    return `${env.PUBLIC_APP_URL.replace(/\/$/, '')}/join/${code}?tenant=${slug}`;
  }
  return `${app.protocol}//${slug}.${env.TENANT_BASE_DOMAIN}/join/${code}`;
}

@Injectable()
export class ReferralsService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly hooks: PaymentHooks,
    private readonly control: CustomerControlService,
  ) {}

  onModuleInit() {
    this.hooks.onCredited('referral-qualification', (tx, payment) =>
      payment.customerId ? this.qualify(tx, payment.tenantId, payment.customerId, payment.id) : Promise.resolve(),
    );
  }

  /** Every tenant has exactly one program row; created lazily with defaults (inactive). */
  private async program(tx: Tx, tenantId: string): Promise<ReferralProgramRow> {
    await tx.insert(referralPrograms).values({ tenantId }).onConflictDoNothing();
    const [p] = await tx.select().from(referralPrograms).where(eq(referralPrograms.tenantId, tenantId));
    return p;
  }

  private async slug(tx: Tx, tenantId: string): Promise<string> {
    const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.slug ?? '';
  }

  async getProgram(tenantId: string) {
    return toProgramDto(await this.db.tx((tx) => this.program(tx, tenantId)));
  }

  async putProgram(s: StaffPrincipal, input: ProgramInput) {
    const startsAt = new Date(input.startsAt);
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && endsAt <= startsAt) throw badRequest('PROGRAM_WINDOW_INVALID', 'The end date must be after the start date');
    const v = input.rewardValue;
    if (input.rewardType === 'discount' && (v < 1 || v > 100)) throw badRequest('REWARD_INVALID', 'Discount must be between 1 and 100%');
    if (input.rewardType === 'free_days' && (v < 1 || v > 365)) throw badRequest('REWARD_INVALID', 'Free days must be between 1 and 365');
    if (input.rewardType === 'credit' && v < 1) throw badRequest('REWARD_INVALID', 'Enter the credit amount in KES');
    if (input.rewardType === 'voucher' && !input.linkedVoucherId) throw badRequest('REWARD_INVALID', 'Choose the voucher to reward referrers with');
    return this.db.tx(async (tx) => {
      if (input.rewardType === 'voucher') {
        const [voucher] = await tx
          .select({ id: vouchers.id })
          .from(vouchers)
          .where(and(eq(vouchers.id, input.linkedVoucherId!), isNull(vouchers.deletedAt)));
        if (!voucher) throw badRequest('VOUCHER_NOT_FOUND', 'The linked voucher does not exist');
      }
      if (input.minQualifyingPlanIds.length) {
        const [{ n }] = await tx
          .select({ n: count() })
          .from(plans)
          .where(and(inArray(plans.id, input.minQualifyingPlanIds), isNull(plans.deletedAt)));
        if (n !== new Set(input.minQualifyingPlanIds).size) throw badRequest('PLANS_INVALID', 'One or more plans do not exist');
      }
      const values = {
        name: input.name,
        isActive: input.isActive,
        rewardType: input.rewardType,
        rewardValue: v,
        linkedVoucherId: input.rewardType === 'voucher' ? input.linkedVoucherId! : null,
        minQualifyingPlanIds: input.minQualifyingPlanIds,
        maxReferralsPerMonth: input.maxReferralsPerMonth,
        qualifyingPaymentCount: input.qualifyingPaymentCount,
        referrerMinDays: input.referrerMinDays ?? 0,
        startsAt,
        endsAt,
      };
      const [row] = await tx
        .insert(referralPrograms)
        .values({ tenantId: s.tenantId, ...values })
        .onConflictDoUpdate({ target: referralPrograms.tenantId, set: values })
        .returning();
      return toProgramDto(row);
    });
  }

  list(tenantId: string, q: PageQuery & { status?: ReferralStatus; referrerCustomerId?: string; search?: string }) {
    const where = and(
      q.status ? eq(referrals.status, q.status) : undefined,
      q.referrerCustomerId ? eq(referrals.referrerCustomerId, q.referrerCustomerId) : undefined,
      q.search
        ? or(
            ilike(referrals.code, likePattern(q.search)),
            ilike(customers.fullName, likePattern(q.search)),
            ilike(referrals.refereeName, likePattern(q.search)),
          )
        : undefined,
    );
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx
        .select({ total: count() })
        .from(referrals)
        .innerJoin(customers, eq(customers.id, referrals.referrerCustomerId))
        .where(where);
      const rows = await tx
        .select({ r: referrals, referrerName: customers.fullName, refereeCustomerName: referee.fullName })
        .from(referrals)
        .innerJoin(customers, eq(customers.id, referrals.referrerCustomerId))
        .leftJoin(referee, eq(referee.id, referrals.refereeCustomerId))
        .where(where)
        .orderBy(desc(referrals.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      const slug = await this.slug(tx, tenantId);
      // The newest request made through each invite.
      const asked = rows.length
        ? await tx
            .selectDistinctOn([connectionRequests.referralId], { referralId: connectionRequests.referralId, id: connectionRequests.id, number: connectionRequests.number, status: connectionRequests.status })
            .from(connectionRequests)
            .where(inArray(connectionRequests.referralId, rows.map((r) => r.r.id)))
            .orderBy(connectionRequests.referralId, desc(connectionRequests.createdAt))
        : [];
      return paged(
        rows.map((r) => toReferralDto(r.r, { ...r, request: asked.find((a) => a.referralId === r.r.id) ?? null, shareUrl: joinUrl(slug, r.r.code) })),
        total,
        q,
      );
    });
  }

  /** Unused codes (status pending) are not counted as referrals. */
  async kpis() {
    return this.db.tx(async (tx) => {
      const [k] = await tx
        .select({
          codesIssued: sql<number>`count(*) filter (where ${referrals.status} = 'pending')::int`,
          totalReferrals: sql<number>`count(*) filter (where ${referrals.status} <> 'pending')::int`,
          signedUp: sql<number>`count(*) filter (where ${referrals.status} = 'signed_up')::int`,
          qualified: sql<number>`count(*) filter (where ${referrals.status} in ('qualified', 'rewarded'))::int`,
          rewarded: sql<number>`count(*) filter (where ${referrals.status} = 'rewarded')::int`,
          thisMonth: sql<number>`count(*) filter (where ${referrals.status} <> 'pending' and ${referrals.createdAt} >= date_trunc('month', now()))::int`,
        })
        .from(referrals);
      const paid = tx
        .select({ customerId: payments.customerId, total: sql<number>`sum(${payments.amountReceived})`.as('total') })
        .from(payments)
        .where(CREDITED)
        .groupBy(payments.customerId)
        .as('paid');
      const [rev] = await tx
        .select({ revenue: sql<number>`coalesce(sum(${paid.total}), 0)::int` })
        .from(referrals)
        .innerJoin(paid, eq(paid.customerId, referrals.refereeCustomerId));
      const [cost] = await tx
        .select({ rewardCost: sql<number>`coalesce(sum(${referralRewards.rewardValue}), 0)::int` })
        .from(referralRewards)
        .where(and(eq(referralRewards.rewardType, 'credit'), ne(referralRewards.status, 'revoked')));
      // Promised earlier but never given. Shown only: nothing pays these by itself.
      const [owed] = await tx
        .select({ n: count() })
        .from(referralRewards)
        .where(and(isNull(referralRewards.givenAt), inArray(referralRewards.status, ['pending', 'available'])));
      const topReferrers = await tx
        .select({
          customerId: referrals.referrerCustomerId,
          name: customers.fullName,
          count: sql<number>`count(*)::int`,
          qualified: sql<number>`count(*) filter (where ${referrals.status} in ('qualified', 'rewarded'))::int`,
          revenue: sql<number>`coalesce(sum(${paid.total}), 0)::int`,
        })
        .from(referrals)
        .innerJoin(customers, eq(customers.id, referrals.referrerCustomerId))
        .leftJoin(paid, eq(paid.customerId, referrals.refereeCustomerId))
        .where(ne(referrals.status, 'pending'))
        .groupBy(referrals.referrerCustomerId, customers.fullName)
        .orderBy(desc(sql`count(*)`))
        .limit(5);
      return {
        ...k,
        conversionRate: k.totalReferrals === 0 ? 0 : Math.round((k.qualified / k.totalReferrals) * 100),
        revenueFromReferrals: rev?.revenue ?? 0,
        rewardCost: cost.rewardCost,
        rewardsOwed: owed.n,
        topReferrers,
      };
    });
  }

  /** Returns the subscriber's unused code, issuing a new one (`PREFIX-XXXXX`) when needed. */
  async myCode(s: SubscriberPrincipal) {
    return this.db.tx(async (tx) => {
      const program = await this.program(tx, s.tenantId);
      const [settings] = await tx
        .select({ prefix: tenantSettings.accountPrefix, features: tenantSettings.features })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, s.tenantId));
      if (!programLive(program) || settings?.features.referrals === false) {
        throw unprocessable('REFERRALS_INACTIVE', 'The referral programme is not running right now');
      }
      const [me] = await tx
        .select({ createdAt: customers.createdAt, status: customers.status })
        .from(customers)
        .where(eq(customers.id, s.id));
      if (!me) throw unprocessable('REFERRALS_INACTIVE', 'The referral programme is not running right now');
      const eligible = checkReferrerEligibility(me, program.referrerMinDays);
      if (!eligible.ok) throw unprocessable(eligible.code, eligible.message);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`referral-code:${s.id}`}))`);
      const slug = await this.slug(tx, s.tenantId);
      let [row] = await tx
        .select()
        .from(referrals)
        .where(and(eq(referrals.referrerCustomerId, s.id), eq(referrals.programId, program.id), eq(referrals.status, 'pending')))
        .orderBy(desc(referrals.createdAt))
        .limit(1);
      for (let attempt = 0; !row && attempt < 5; attempt++) {
        [row] = await tx
          .insert(referrals)
          .values({
            tenantId: s.tenantId,
            programId: program.id,
            referrerCustomerId: s.id,
            code: `${settings?.prefix ?? 'REF'}-${randomSuffix()}`,
          })
          .onConflictDoNothing()
          .returning();
      }
      if (!row) throw conflict('REFERRAL_CODE_UNAVAILABLE', 'Could not issue a referral code. Please try again.');
      return { ...toMyReferralDto(row, { refereeCustomerName: null, shareUrl: joinUrl(slug, row.code) }), rewardDescription: describeReward(program) };
    });
  }

  listMine(s: SubscriberPrincipal, q: PageQuery) {
    const where = eq(referrals.referrerCustomerId, s.id);
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(referrals).where(where);
      const rows = await tx
        .select({ r: referrals, refereeCustomerName: referee.fullName })
        .from(referrals)
        .leftJoin(referee, eq(referee.id, referrals.refereeCustomerId))
        .where(where)
        .orderBy(desc(referrals.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      const slug = await this.slug(tx, s.tenantId);
      return paged(
        rows.map((r) => toMyReferralDto(r.r, { refereeCustomerName: r.refereeCustomerName, shareUrl: joinUrl(slug, r.r.code) })),
        total,
        q,
      );
    });
  }

  listMyRewards(s: SubscriberPrincipal, q: PageQuery) {
    const where = eq(referralRewards.customerId, s.id);
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(referralRewards).where(where);
      const rows = await tx
        .select({
          r: referralRewards,
          code: vouchers.code,
          validUntil: vouchers.validUntil,
          used: sql<boolean>`exists (select 1 from ${voucherRedemptions} vr where vr.voucher_id = ${vouchers.id} and vr.status in ('reserved', 'applied'))`,
        })
        .from(referralRewards)
        .leftJoin(vouchers, eq(vouchers.id, referralRewards.voucherId))
        .where(where)
        .orderBy(desc(referralRewards.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(rows.map(({ r, ...voucher }) => toRewardDto(r, voucher)), total, q);
    });
  }

  /** A link keeps working for the next friend: what counts is the programme and the person who shared it. */
  private async sharable(tx: Tx, tenantId: string, program: ReferralProgramRow, referrer: { createdAt: Date; status: string }): Promise<boolean> {
    if (!programLive(program) || !checkReferrerEligibility(referrer, program.referrerMinDays).ok) return false;
    const [s] = await tx.select({ features: tenantSettings.features }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return s?.features.referrals !== false;
  }

  /** Landing page lookup: no PII beyond the referrer's first name. */
  async publicLookup(tenantId: string, code: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx
        .select({ referrerName: customers.fullName, createdAt: customers.createdAt, status: customers.status, program: referralPrograms })
        .from(referrals)
        .innerJoin(customers, eq(customers.id, referrals.referrerCustomerId))
        .innerJoin(referralPrograms, eq(referralPrograms.id, referrals.programId))
        .where(sql`upper(${referrals.code}) = ${code.trim().toUpperCase()}`)
        .limit(1);
      const valid = !!r && (await this.sharable(tx, tenantId, r.program, r));
      return {
        valid,
        referrerFirstName: valid ? firstName(r.referrerName) : null,
        rewardDescription: valid ? describeReward(r.program) : null,
      };
    });
  }

  /** Records who landed on a referral link (old browser tabs; new requests use `attributeIn`). */
  async attribute(tenantId: string, input: AttributionInput) {
    const r = await this.db.withTenant(tenantId, (tx) => this.attributeIn(tx, tenantId, input));
    return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
  }

  /**
   * One referral row per friend. Fraud rules: invitee phone/email must not already be a customer;
   * self-referral is rejected. The first friend takes the shared code's own row; later ones get
   * their own row with a fresh code for the same referrer, and a friend who comes back keeps theirs.
   */
  async attributeIn(tx: Tx, tenantId: string, input: AttributionInput): Promise<Attribution> {
    const invalid = { ok: false as const, code: 'REFERRAL_INVALID' as const, error: INVALID_CODE };
    const [r] = await tx
      .select({
        id: referrals.id,
        status: referrals.status,
        referrerId: referrals.referrerCustomerId,
        program: referralPrograms,
        referrerPhone: customers.phone,
        referrerCreatedAt: customers.createdAt,
        referrerStatus: customers.status,
      })
      .from(referrals)
      .innerJoin(referralPrograms, eq(referralPrograms.id, referrals.programId))
      .innerJoin(customers, eq(customers.id, referrals.referrerCustomerId))
      .where(sql`upper(${referrals.code}) = ${input.code.trim().toUpperCase()}`)
      .limit(1)
      .for('update', { of: referrals });
    if (!r || !(await this.sharable(tx, tenantId, r.program, { createdAt: r.referrerCreatedAt, status: r.referrerStatus }))) return invalid;

    let existing = false;
    if (input.phone) {
      const [hit] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.phone, input.phone), isNull(customers.deletedAt)))
        .limit(1);
      existing = !!hit;
    }
    if (!existing && input.email) {
      const [hit] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(and(sql`lower(${customers.email}) = ${input.email.toLowerCase()}`, isNull(customers.deletedAt)))
        .limit(1);
      existing = !!hit;
    }
    const fraud = checkInviteeFraud({
      inviteePhone: input.phone,
      inviteeEmail: input.email,
      existingCustomer: existing,
      referrerPhone: r.referrerPhone,
    });
    if (!fraud.ok) return { ok: false, code: fraud.code, error: fraud.message };

    const friend = { refereeName: input.name ?? null, refereeEmail: input.email ?? null, refereePhone: input.phone ?? null, status: 'signed_up' as const };
    const same = input.phone ? eq(referrals.refereePhone, input.phone) : input.email ? sql`lower(${referrals.refereeEmail}) = ${input.email.toLowerCase()}` : undefined;
    const [known] = same
      ? await tx
          .select({ id: referrals.id })
          .from(referrals)
          .where(and(eq(referrals.referrerCustomerId, r.referrerId), isNull(referrals.refereeCustomerId), eq(referrals.status, 'signed_up'), same))
          .orderBy(asc(referrals.createdAt))
          .limit(1)
      : [];
    const row = known?.id ?? (r.status === 'pending' ? r.id : null);
    if (row) {
      await tx.update(referrals).set(friend).where(eq(referrals.id, row));
      return { ok: true, referralId: row };
    }
    const [settings] = await tx.select({ prefix: tenantSettings.accountPrefix }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    for (let attempt = 0; attempt < 5; attempt++) {
      const [made] = await tx
        .insert(referrals)
        .values({ tenantId, programId: r.program.id, referrerCustomerId: r.referrerId, code: `${settings?.prefix ?? 'REF'}-${randomSuffix()}`, ...friend })
        .onConflictDoNothing()
        .returning({ id: referrals.id });
      if (made) return { ok: true, referralId: made.id };
    }
    return invalid;
  }

  /**
   * Runs inside the payment-credit transaction. Links the paying customer to a signed-up referral
   * (by id, or by phone for customers created after the code was issued), then qualifies it and
   * rewards the referrer once the program's payment threshold is met. Idempotent via
   * referral_rewards_referral_uq.
   */
  private async qualify(tx: Tx, tenantId: string, customerId: string, paymentId: string) {
    const [cust] = await tx
      .select({ id: customers.id, phone: customers.phone, createdAt: customers.createdAt })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!cust) return;

    let [ref] = await tx
      .select()
      .from(referrals)
      .where(and(eq(referrals.refereeCustomerId, cust.id), eq(referrals.status, 'signed_up')))
      .limit(1)
      .for('update');
    if (!ref) {
      const [linked] = await tx.select({ id: referrals.id }).from(referrals).where(eq(referrals.refereeCustomerId, cust.id)).limit(1);
      if (linked) return;
      [ref] = await tx
        .select()
        .from(referrals)
        .where(
          and(
            isNull(referrals.refereeCustomerId),
            eq(referrals.refereePhone, cust.phone),
            eq(referrals.status, 'signed_up'),
            ne(referrals.referrerCustomerId, cust.id),
            lte(referrals.createdAt, cust.createdAt),
          ),
        )
        .orderBy(asc(referrals.createdAt))
        .limit(1)
        .for('update');
      if (!ref) return;
      await tx.update(referrals).set({ refereeCustomerId: cust.id }).where(eq(referrals.id, ref.id));
    }

    const [program] = await tx.select().from(referralPrograms).where(eq(referralPrograms.id, ref.programId));
    if (!program?.isActive) return;
    if (program.minQualifyingPlanIds.length) {
      const [sub] = await tx.select({ planId: subscriptions.planId }).from(subscriptions).where(eq(subscriptions.customerId, cust.id));
      if (!sub || !program.minQualifyingPlanIds.includes(sub.planId)) return;
    }
    const [{ paid }] = await tx
      .select({ paid: count() })
      .from(payments)
      .where(and(eq(payments.customerId, cust.id), CREDITED));
    if (paid < program.qualifyingPaymentCount) return;

    const [referrer] = await tx
      .select({ createdAt: customers.createdAt, status: customers.status })
      .from(customers)
      .where(eq(customers.id, ref.referrerCustomerId));
    if (!referrer || !checkReferrerEligibility(referrer, program.referrerMinDays, ref.createdAt).ok) {
      await tx.update(referrals).set({ status: 'rejected' }).where(eq(referrals.id, ref.id));
      return;
    }

    const now = new Date();
    await tx
      .update(referrals)
      .set({ status: 'qualified', qualifiedAt: now, qualifyingPaymentId: paymentId })
      .where(eq(referrals.id, ref.id));

    // One referrer at a time, or two friends paying together would both pass the monthly cap.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`referral-reward:${ref.referrerCustomerId}`}))`);
    // Over the monthly cap the referral stays "qualified" without a reward.
    const [{ monthly }] = await tx
      .select({ monthly: count() })
      .from(referralRewards)
      .where(and(eq(referralRewards.customerId, ref.referrerCustomerId), gte(referralRewards.createdAt, sql`date_trunc('month', now())`)));
    if (!underMonthlyCap(monthly, program.maxReferralsPerMonth)) return;

    const [reward] = await tx
      .insert(referralRewards)
      .values({
        tenantId,
        referralId: ref.id,
        customerId: ref.referrerCustomerId,
        rewardType: program.rewardType,
        rewardValue: program.rewardValue,
        status: 'available',
      })
      .onConflictDoNothing()
      .returning();
    if (!reward) return;

    // The unique reward row above is what makes this happen once.
    const given = await this.give(tx, tenantId, ref, program);
    if (given) {
      await tx.update(referralRewards).set({ ...given.links, givenAt: now }).where(eq(referralRewards.id, reward.id));
      await tx.update(referrals).set({ status: 'rewarded', rewardedAt: now }).where(eq(referrals.id, ref.id));
    }
    await tx
      .insert(notifications)
      .values({
        tenantId,
        customerId: ref.referrerCustomerId,
        type: 'payment',
        title: 'You earned a referral reward',
        body: `Your friend joined and paid. Reward: ${describeReward(program)}.${given ? given.how : ' We will add it to your account soon.'}`,
        href: '/app/referrals',
        dedupeKey: `referral_reward:${ref.id}`,
      })
      .onConflictDoNothing();
  }

  /**
   * Hands over one reward in the payment's own transaction. Null = it cannot be given right now
   * (no plan to add days to, or the voucher is gone): the reward then stays listed as not given.
   */
  private async give(
    tx: Tx,
    tenantId: string,
    ref: typeof referrals.$inferSelect,
    program: ReferralProgramRow,
  ): Promise<{ links: { creditId?: string; voucherId?: string }; how: string } | null> {
    const customerId = ref.referrerCustomerId;
    const note = `Referral reward (${ref.code})`;

    if (program.rewardType === 'credit') {
      if (program.rewardValue < 1) return null;
      const [line] = await tx
        .insert(customerCredits)
        .values({ tenantId, customerId, amount: program.rewardValue, kind: 'referral_reward', note })
        .returning({ id: customerCredits.id });
      return { links: { creditId: line.id }, how: ' It is in your account.' };
    }

    if (program.rewardType === 'free_days') {
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId)).for('update');
      if (!sub?.expiresAt || program.rewardValue < 1) return null;
      const seconds = (program.rewardValue * DAY) / 1000;
      if (sub.status === 'paused') {
        // The days wait on the plan; the customer decides when the pause ends.
        const to = new Date(sub.expiresAt.getTime() + seconds * 1000);
        await tx.update(subscriptions).set({ expiresAt: to }).where(eq(subscriptions.id, sub.id));
        await tx
          .insert(serviceExtensions)
          .values({ tenantId, customerId, subscriptionId: sub.id, fromExpiresAt: sub.expiresAt, toExpiresAt: to, seconds, reason: 'promo', note });
      } else {
        const to = new Date(Math.max(sub.expiresAt.getTime(), Date.now()) + seconds * 1000);
        await this.control.addTime(tx, sub, { to, seconds }, { reason: 'promo', note, actorId: null });
      }
      return { links: {}, how: ' The days are on your plan.' };
    }

    // A code of their own, so a shared voucher that ran out or ended cannot take the reward away.
    let terms: Pick<typeof vouchers.$inferInsert, 'type' | 'value' | 'eligiblePlanIds'> = { type: 'percent', value: program.rewardValue };
    if (program.rewardType === 'voucher') {
      const [linked] = program.linkedVoucherId ? await tx.select().from(vouchers).where(eq(vouchers.id, program.linkedVoucherId)) : [];
      if (!linked) return null;
      terms = { type: linked.type, value: linked.value, eligiblePlanIds: linked.eligiblePlanIds };
    } else if (program.rewardValue < 1) return null;
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt++) {
      const [v] = await tx
        .insert(vouchers)
        .values({
          tenantId,
          code: `REF-${randomSuffix(8)}`,
          ...terms,
          assignmentScope: 'users',
          assignedCustomerIds: [customerId],
          maxRedemptions: 1,
          maxPerUser: 1,
          validFrom: new Date(now),
          validUntil: new Date(now + REWARD_CODE_DAYS * DAY),
        })
        .onConflictDoNothing()
        .returning({ id: vouchers.id, code: vouchers.code });
      if (v) return { links: { voucherId: v.id }, how: ` Use code ${v.code} when you renew.` };
    }
    return null;
  }
}
