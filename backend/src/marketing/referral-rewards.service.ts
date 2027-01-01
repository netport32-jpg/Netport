import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customerCredits,
  customers,
  invoices,
  notifications,
  paymentDecisions,
  payments,
  plans,
  referralRewards,
  referrals,
  serviceExtensions,
  subscriptionChanges,
  subscriptions,
  tenants,
  voucherRedemptions,
  vouchers,
  type RewardTakenBackReason,
} from '../database/schema';
import { approxDays } from '../billing/period';
import { CustomerControlService } from '../customers/control/customer-control.service';
import { PaymentHooks } from '../payments/payment-hooks';
import { describeReward } from './marketing.dto';

type RewardRow = typeof referralRewards.$inferSelect;

/** A friend's reward is given this many days after their first full payment, if that payment still stands. */
export const REWARD_WAIT_DAYS = 14;
const DAY = 86_400_000;
/** How long a personal reward code can be used. */
const REWARD_CODE_DAYS = 365;
const PAGE = 500;
/** A payment that really reached the customer's account: not a repeat, not a reversed one. */
export const CREDITED = and(eq(payments.status, 'success'), isNotNull(payments.creditedAt));

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const randomSuffix = (n = 5) => Array.from({ length: n }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

/** Not given yet, and still to come. */
const WAITING = and(isNull(referralRewards.givenAt), isNull(referralRewards.takenBackAt), isNotNull(referralRewards.giveAfter), inArray(referralRewards.status, ['pending', 'available']));

/**
 * What happens to a friend reward after it is earned: it waits, is given once, and is taken back
 * when the friend's payment is fully reversed. Rewards without `give_after` were made before this
 * rule and are never touched. Lock order: reward, referrer, referrer's package.
 */
@Injectable()
export class ReferralRewardsService implements OnModuleInit {
  private readonly logger = new Logger(ReferralRewardsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly hooks: PaymentHooks,
    private readonly control: CustomerControlService,
  ) {}

  onModuleInit() {
    this.hooks.onReversed('referral-reward', (tx, p) => this.paymentReversed(tx, p.id, p.customerId));
  }

  /**
   * True when the friend paid for `needed` packages in full with their own money: a part payment, or
   * a package covered by a voucher or by credit from the ISP, does not earn a reward.
   */
  async paidInFull(tx: Tx, friendId: string, needed: number, until?: Date): Promise<boolean> {
    const bought = await tx
      .select({ amount: invoices.amount })
      .from(invoices)
      .where(and(eq(invoices.customerId, friendId), eq(invoices.status, 'paid'), isNotNull(invoices.planId), gt(invoices.amount, 0), until ? lte(invoices.paidAt, until) : undefined))
      .orderBy(asc(invoices.amount))
      .limit(needed);
    if (!bought.length) return false;
    // Money paid ahead waits as credit until the next renewal: it counts as a payment of the same price.
    const price = bought.reduce((s, i) => s + i.amount, 0) + (needed - bought.length) * bought[bought.length - 1].amount;
    const [{ n, received }] = await tx
      .select({ n: sql<number>`count(*)::int`, received: sql<number>`coalesce(sum(${payments.amountReceived}), 0)::int` })
      .from(payments)
      .where(and(eq(payments.customerId, friendId), CREDITED, until ? lte(payments.creditedAt, until) : undefined));
    return n >= needed && received >= price;
  }

  /** Gives every reward whose wait is over, and catches up on reversals a failed step missed. */
  async run(now = new Date()): Promise<{ given: number; takenBack: number }> {
    const due = await this.db.asSystem((tx) =>
      tx
        .select({ id: referralRewards.id, tenantId: referralRewards.tenantId })
        .from(referralRewards)
        .innerJoin(tenants, and(eq(tenants.id, referralRewards.tenantId), isNull(tenants.deletedAt)))
        .where(and(WAITING, lte(referralRewards.giveAfter, now)))
        // Newly due ones first: one that cannot be given yet must not hold up the rest.
        .orderBy(desc(referralRewards.giveAfter))
        .limit(PAGE),
    );
    const missed = await this.db.asSystem((tx) =>
      tx
        .select({ id: referralRewards.id, tenantId: referralRewards.tenantId })
        .from(referralRewards)
        .innerJoin(referrals, eq(referrals.id, referralRewards.referralId))
        .innerJoin(payments, and(eq(payments.id, referrals.qualifyingPaymentId), eq(payments.status, 'reversed')))
        .where(and(isNotNull(referralRewards.giveAfter), isNull(referralRewards.takenBackAt)))
        .limit(PAGE),
    );
    const sum = { given: 0, takenBack: 0 };
    for (const r of missed) {
      if (await this.safely(r, (tx) => this.takeBack(tx, r.id, 'payment_reversed'))) sum.takenBack++;
    }
    for (const r of due) {
      const done = await this.safely(r, (tx) => this.giveOne(tx, r.id, now));
      if (done === 'given') sum.given++;
      if (done === 'cancelled') sum.takenBack++;
    }
    return sum;
  }

  /** One reward that fails must not stop the others. */
  private async safely<T>(r: { id: string; tenantId: string }, fn: (tx: Tx) => Promise<T>): Promise<T | null> {
    try {
      return await this.db.withTenant(r.tenantId, fn);
    } catch (err) {
      this.logger.error({ err, rewardId: r.id, tenantId: r.tenantId }, 'Referral reward step failed');
      return null;
    }
  }

  private async giveOne(tx: Tx, id: string, now: Date): Promise<'given' | 'cancelled' | 'later' | null> {
    const [reward] = await tx.select().from(referralRewards).where(and(eq(referralRewards.id, id), WAITING, lte(referralRewards.giveAfter, now))).for('update', { skipLocked: true });
    if (!reward) return null;
    const [ref] = await tx.select().from(referrals).where(eq(referrals.id, reward.referralId));
    const why = await this.whyNot(tx, ref, reward);
    if (why) return (await this.takeBack(tx, id, why)) ? 'cancelled' : null;

    await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, reward.customerId)).for('no key update');
    const given = await this.give(tx, reward.tenantId, reward.customerId, ref.code, reward);
    if (!given) return 'later';
    await tx.update(referralRewards).set({ ...given.links, givenAt: now, status: 'available' }).where(eq(referralRewards.id, id));
    await tx.update(referrals).set({ status: 'rewarded', rewardedAt: now }).where(eq(referrals.id, ref.id));
    await this.tell(tx, reward, 'given', 'You got your referral reward', `${describeReward(reward)}.${given.how}`);
    return 'given';
  }

  /** Why a waiting reward must not be given, or null. */
  private async whyNot(tx: Tx, ref: typeof referrals.$inferSelect, reward: RewardRow): Promise<RewardTakenBackReason | null> {
    const [friend] = ref.refereeCustomerId ? await tx.select({ deletedAt: customers.deletedAt }).from(customers).where(eq(customers.id, ref.refereeCustomerId)) : [];
    if (!friend || friend.deletedAt) return 'friend_left';
    const [referrer] = await tx.select({ deletedAt: customers.deletedAt }).from(customers).where(eq(customers.id, reward.customerId));
    if (!referrer || referrer.deletedAt) return 'referrer_left';
    const [p] = ref.qualifyingPaymentId ? await tx.select({ status: payments.status }).from(payments).where(eq(payments.id, ref.qualifyingPaymentId)) : [];
    if (p?.status !== 'success') return 'payment_reversed';
    const [moved] = await tx.select({ id: paymentDecisions.id, to: paymentDecisions.toCustomerId }).from(paymentDecisions).where(and(eq(paymentDecisions.paymentId, ref.qualifyingPaymentId!), eq(paymentDecisions.kind, 'moved'))).orderBy(desc(paymentDecisions.createdAt)).limit(1);
    return moved && moved.to !== ref.refereeCustomerId ? 'payment_moved' : null;
  }

  /** Runs inside the reversal's transaction, for every way a payment is taken back in full. */
  private async paymentReversed(tx: Tx, paymentId: string, friendId: string | null): Promise<void> {
    if (!friendId) return;
    const rows = await tx
      .select({ id: referralRewards.id, qualifying: referrals.qualifyingPaymentId, at: referrals.qualifiedAt, creditedAt: payments.creditedAt })
      .from(referralRewards)
      .innerJoin(referrals, eq(referrals.id, referralRewards.referralId))
      .innerJoin(payments, eq(payments.id, paymentId))
      .where(and(eq(referrals.refereeCustomerId, friendId), isNotNull(referralRewards.giveAfter), isNull(referralRewards.takenBackAt)));
    for (const r of rows) {
      // Paid in parts: taking back an earlier part also leaves the first package unpaid.
      const part = r.qualifying !== paymentId && !!r.at && !!r.creditedAt && r.creditedAt <= r.at && !(await this.paidInFull(tx, friendId, 1, r.at));
      if (r.qualifying === paymentId || part) await this.takeBack(tx, r.id, 'payment_reversed');
    }
  }

  /**
   * Cancels a waiting reward, or removes a given one as far as it is unused. What was used is
   * recorded for staff. Never ends or shortens service below now, and happens once.
   */
  private async takeBack(tx: Tx, id: string, reason: RewardTakenBackReason): Promise<boolean> {
    const [reward] = await tx.select().from(referralRewards).where(and(eq(referralRewards.id, id), isNotNull(referralRewards.giveAfter), isNull(referralRewards.takenBackAt))).for('update');
    if (!reward) return false;
    const [ref] = await tx.select().from(referrals).where(eq(referrals.id, reward.referralId));
    const back = reward.givenAt ? await this.remove(tx, reward, ref.code) : { recoverCents: 0 };
    await tx
      .update(referralRewards)
      .set({ status: 'revoked', takenBackAt: new Date(), takenBackReason: reason, ...back })
      .where(eq(referralRewards.id, id));
    await tx.update(referrals).set({ status: 'rejected' }).where(eq(referrals.id, ref.id));
    if (reason !== 'referrer_left') {
      const cause = reason === 'friend_left' ? 'Your friend is no longer a customer' : 'Your friend’s payment was returned';
      await this.tell(tx, reward, 'back', 'Referral reward cancelled', `${cause}, so the reward of ${describeReward(reward)} was cancelled. Your internet stays on as paid.`);
    }
    return true;
  }

  private async remove(tx: Tx, reward: RewardRow, code: string): Promise<{ recoverCents: number; takenBackCreditId?: string }> {
    const customerId = reward.customerId;
    await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId)).for('no key update');
    const note = `Referral reward taken back (${code})`;

    if (reward.rewardType === 'credit') {
      // Oldest credit is spent first, so money they added later is never taken for the reward.
      const [{ balance, later }] = await tx
        .select({
          balance: sql<number>`coalesce(sum(${customerCredits.amount}), 0)::int`,
          later: sql<number>`coalesce(sum(${customerCredits.amount}) filter (where ${customerCredits.kind} <> 'invoice_settlement' and ${customerCredits.createdAt} > (select g.created_at from customer_credits g where g.id = ${reward.creditId})), 0)::int`,
        })
        .from(customerCredits)
        .where(eq(customerCredits.customerId, customerId));
      const unused = Math.min(reward.rewardValue, Math.max(0, balance - Math.max(0, later)));
      const recoverCents = (reward.rewardValue - unused) * 100;
      if (unused === 0) return { recoverCents };
      const [line] = await tx.insert(customerCredits).values({ tenantId: reward.tenantId, customerId, amount: -unused, kind: 'referral_reward', note }).returning({ id: customerCredits.id });
      return { recoverCents, takenBackCreditId: line.id };
    }

    if (reward.rewardType === 'free_days') {
      const [row] = await tx
        .select({ sub: subscriptions, plan: plans })
        .from(subscriptions)
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(eq(subscriptions.customerId, customerId))
        .for('update', { of: subscriptions });
      if (!row) return { recoverCents: 0 };
      const { sub, plan } = row;
      const to = sub.expiresAt && new Date(sub.expiresAt.getTime() - reward.rewardValue * DAY);
      const endsFrom = sub.status === 'paused' ? sub.pausedAt : new Date();
      const [booked] = await tx.select({ id: subscriptionChanges.id }).from(subscriptionChanges).where(and(eq(subscriptionChanges.subscriptionId, sub.id), eq(subscriptionChanges.status, 'scheduled')));
      // Only days still ahead are removed: internet never stops because of this, and a booked package keeps its date.
      if (to && endsFrom && to > endsFrom && !booked) {
        await tx.update(subscriptions).set({ expiresAt: to, lastReminderAt: null }).where(eq(subscriptions.id, sub.id));
        await tx.insert(serviceExtensions).values({ tenantId: reward.tenantId, customerId, subscriptionId: sub.id, fromExpiresAt: sub.expiresAt, toExpiresAt: to, seconds: -((reward.rewardValue * DAY) / 1000), reason: 'correction', note });
        return { recoverCents: 0 };
      }
      const days = approxDays({ unit: plan.validityUnit, value: plan.validityValue });
      return { recoverCents: Math.round((reward.rewardValue * plan.price * 100) / Math.max(1, days)) };
    }

    // A code already on an invoice stays on it, so a payment under way still covers the price.
    if (!reward.voucherId) return { recoverCents: 0 };
    await tx.update(vouchers).set({ isActive: false }).where(eq(vouchers.id, reward.voucherId));
    const [{ used }] = await tx
      .select({ used: sql<number>`coalesce(sum(${voucherRedemptions.discountAmount}), 0)::int` })
      .from(voucherRedemptions)
      .where(and(eq(voucherRedemptions.voucherId, reward.voucherId), inArray(voucherRedemptions.status, ['reserved', 'applied'])));
    return { recoverCents: used * 100 };
  }

  private async tell(tx: Tx, reward: RewardRow, step: string, title: string, body: string): Promise<void> {
    await tx
      .insert(notifications)
      .values({ tenantId: reward.tenantId, customerId: reward.customerId, type: 'payment', title, body, href: '/app/referrals', dedupeKey: `referral_reward_${step}:${reward.referralId}` })
      .onConflictDoNothing();
  }

  /**
   * Hands over one reward. Null = it cannot be given right now (no plan to add days to, or the
   * voucher is gone): the reward then stays listed as not given and is tried again.
   */
  private async give(
    tx: Tx,
    tenantId: string,
    customerId: string,
    code: string,
    reward: Pick<RewardRow, 'rewardType' | 'rewardValue' | 'voucherId'>,
  ): Promise<{ links: { creditId?: string; voucherId?: string }; how: string } | null> {
    const note = `Referral reward (${code})`;

    if (reward.rewardType === 'credit') {
      if (reward.rewardValue < 1) return null;
      const [line] = await tx
        .insert(customerCredits)
        .values({ tenantId, customerId, amount: reward.rewardValue, kind: 'referral_reward', note })
        .returning({ id: customerCredits.id });
      return { links: { creditId: line.id }, how: ' It is in your account.' };
    }

    if (reward.rewardType === 'free_days') {
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId)).for('update');
      if (!sub?.expiresAt || reward.rewardValue < 1) return null;
      const seconds = (reward.rewardValue * DAY) / 1000;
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
    let terms: Pick<typeof vouchers.$inferInsert, 'type' | 'value' | 'eligiblePlanIds'> = { type: 'percent', value: reward.rewardValue };
    if (reward.rewardType === 'voucher') {
      const [linked] = reward.voucherId ? await tx.select().from(vouchers).where(eq(vouchers.id, reward.voucherId)) : [];
      if (!linked) return null;
      terms = { type: linked.type, value: linked.value, eligiblePlanIds: linked.eligiblePlanIds };
    } else if (reward.rewardValue < 1) return null;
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
