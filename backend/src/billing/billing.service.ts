import { resumedExpiry } from './pause.rules';
import { ACTIVE_CUSTOMER, staffMustLift } from './suspension';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import {
  campaigns,
  customerCredits,
  customers,
  invoices,
  plans,
  subscriptionChanges,
  subscriptions,
  tenantSettings,
  voucherRedemptions,
  vouchers,
  subscriptionPauses,
} from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import { AccessQueueService } from '../network/access-queue.service';
import { isValidOfferRules, matchesOfferAudience, mergeOfferWithVoucher, quoteOffer } from '../marketing/offer-rules';
import { checkEligibility, ELIGIBILITY_MESSAGES, quoteVoucher, type VoucherQuote, type VoucherRow } from '../marketing/voucher-rules';
import { DEFAULT_PLAN_CHANGE_POLICY, quotePlanChange, type PlanChangeQuote, type PricedPlan } from './plan-change';
import { addValidity, approxDays, validityLabel, type Validity } from './period';

export type InvoiceRow = typeof invoices.$inferSelect;
export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type PlanRow = typeof plans.$inferSelect;
export type SubscriptionChangeRow = typeof subscriptionChanges.$inferSelect;

export const validityOf = (p: Pick<PlanRow, 'validityUnit' | 'validityValue'>): Validity => ({ unit: p.validityUnit, value: p.validityValue });
export const pricedPlan = (p: PlanRow): PricedPlan => ({ id: p.id, price: p.price, validity: validityOf(p) });

/** End of the period a paid invoice buys, from `from` (legacy invoices carry days only). */
export function addInvoicePeriod(from: Date, inv: Pick<InvoiceRow, 'periodUnit' | 'periodValue' | 'periodDays' | 'offerExtraDays'>): Date {
  const base = inv.periodUnit && inv.periodValue ? addValidity(from, { unit: inv.periodUnit, value: inv.periodValue }) : new Date(from.getTime() + inv.periodDays * DAY);
  return new Date(base.getTime() + (inv.offerExtraDays ?? 0) * DAY);
}

export interface SettlementResult {
  paidInvoiceIds: string[];
  /** True when at least one invoice extended service. */
  extended: boolean;
  restoredAccess: boolean;
  balanceAfter: number;
}

/** What a customer still has to pay, after their credit. The one figure every screen and message uses. */
export interface LeftToPay {
  amount: number;
  /** Full price of what it is for: the package, plus debts that are settled before it. */
  price: number;
  /** Credit already put towards it; below zero when they owe. */
  credit: number;
  /** The package it buys; null when only an older debt is left. */
  planId: string | null;
  planName: string | null;
  /** False while the service they have is still running and nothing is asked for yet. */
  dueNow: boolean;
}

const DAY = 86_400_000;

/** These prices hold only while the period they were worked out for is still running. */
export const PRICED_FOR_TIME_LEFT: (string | null)[] = ['upgrade_now', 'restart_now'];

/** Paid time left, counting the frozen days of a pause. */
function hasTimeLeft(sub: SubscriptionRow, now: Date): boolean {
  if (!sub.expiresAt) return false;
  if (sub.status === 'paused') return !sub.pausedAt || resumedExpiry(sub.expiresAt, sub.pausedAt, now) > now;
  return (sub.status === 'active' || sub.status === 'suspended') && sub.expiresAt > now;
}

/**
 * Money rules (owner decision 3):
 *  - every confirmed payment is posted to the customer's credit ledger;
 *  - money goes to debts without a package first, then the oldest invoice, then the next period
 *    of a customer who is offline; the rest stays as credit;
 *  - an open invoice is settled only when the balance covers it in full: less than the price never
 *    buys less time, and a price worked out for time that is over is replaced by the full price;
 *  - settling an invoice is the only thing that extends service;
 *  - partial payments and overpayments remain as credit.
 * All methods take the caller's transaction so ledger writes are atomic with payment state.
 */
@Injectable()
export class BillingService {
  constructor(private readonly access: AccessQueueService) {}

  async balance(tx: Tx, customerId: string): Promise<number> {
    const [r] = await tx
      .select({ total: sql<string>`coalesce(sum(${customerCredits.amount}), 0)` })
      .from(customerCredits)
      .where(eq(customerCredits.customerId, customerId));
    return Number(r?.total ?? 0);
  }

  async openInvoices(tx: Tx, customerId: string): Promise<InvoiceRow[]> {
    return tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.customerId, customerId), eq(invoices.status, 'open')))
      .orderBy(sql`${invoices.planId} is not null`, asc(invoices.createdAt));
  }

  /**
   * Amount the customer must still pay (open invoices minus credit), never negative.
   * `available` is the credit left for a package after debts without one; below zero when they owe.
   */
  async amountDue(tx: Tx, customerId: string): Promise<{ openTotal: number; credit: number; due: number; available: number }> {
    const open = await this.openInvoices(tx, customerId);
    const openTotal = open.reduce((s, i) => s + i.amount, 0);
    const credit = await this.balance(tx, customerId);
    const available = credit - open.filter((i) => !i.planId).reduce((s, i) => s + i.amount, 0);
    return { openTotal, credit, due: Math.max(0, openTotal - credit), available };
  }

  /**
   * What must be paid now for `invoice` to be settled: everything `settle` pays before it is
   * included. An upgrade priced for a period that is over comes back at its full price.
   */
  async toPay(tx: Tx, customerId: string, invoice: InvoiceRow): Promise<{ invoice: InvoiceRow; amount: number }> {
    const inv = (await this.repriceLapsedUpgrade(tx, invoice)) ?? invoice;
    const open = await this.openInvoices(tx, customerId);
    const upTo = open.slice(0, open.findIndex((i) => i.id === inv.id) + 1).reduce((s, i) => s + i.amount, 0);
    const amount = Math.max(0, upTo - (await this.balance(tx, customerId)));
    if (amount === 0) {
      const [c] = await tx.select().from(customers).where(eq(customers.id, customerId));
      if (c && staffMustLift(c)) throw conflict('ACCOUNT_SUSPENDED', 'This account is suspended. Its credit is used when staff lift the suspension.');
    }
    return { invoice: inv, amount };
  }

  /**
   * What is left to pay, after credit, for the customer to have their package: what `settle` needs
   * before it starts or renews the service. Reads only. Null when they have no package and owe nothing.
   */
  async leftToPay(tx: Tx, customerId: string, now = new Date()): Promise<LeftToPay | null> {
    const [open, credit, [row]] = await Promise.all([
      this.openInvoices(tx, customerId),
      this.balance(tx, customerId),
      tx.select({ sub: subscriptions, plan: plans }).from(subscriptions).innerJoin(plans, eq(plans.id, subscriptions.planId)).where(eq(subscriptions.customerId, customerId)),
    ]);
    const debts = open.filter((i) => !i.planId).reduce((s, i) => s + i.amount, 0);
    const figure = (plan: { id: string; name: string } | null, price: number, dueNow: boolean): LeftToPay => ({
      amount: Math.max(0, price - credit),
      price,
      credit,
      planId: plan?.id ?? null,
      planName: plan?.name ?? null,
      dueNow,
    });

    const inv = open.find((i) => i.planId);
    if (inv) {
      const [plan] = await tx.select().from(plans).where(eq(plans.id, inv.planId!));
      if (!row || !(await this.isLapsedPrice(tx, inv, row.sub, now))) return figure(plan, debts + inv.amount, true);
      const fresh = await this.stillSold(tx, row.sub, inv.planId!);
      if (fresh) return figure(fresh, debts + (await this.priceFor(tx, { tenantId: inv.tenantId, customerId, sub: row.sub, plan: fresh })).amount, true);
      // That package is gone, so the invoice asks for nothing any more: their usual one is next.
    }
    if (!row) return debts > 0 ? figure(null, debts, true) : null;
    const running = hasTimeLeft(row.sub, now);
    if (running && credit < debts) return figure(null, debts, true);
    const booked = await this.bookedChange(tx, row.sub.id);
    const [next] = booked ? await tx.select().from(plans).where(eq(plans.id, booked.toPlanId)) : [row.plan];
    return figure(next, debts + next.price, !running);
  }

  /** What is left to pay for the package the customer is choosing: what the payment prompt asks for. */
  async leftForPlan(tx: Tx, input: { tenantId: string; customerId: string; plan: PlanRow; voucherCode?: string }): Promise<LeftToPay & { discount: number; amountOutside: number }> {
    const [[sub], open, credit] = await Promise.all([
      tx.select().from(subscriptions).where(eq(subscriptions.customerId, input.customerId)),
      this.openInvoices(tx, input.customerId),
      this.balance(tx, input.customerId),
    ]);
    const p = await this.priceFor(tx, { ...input, sub: sub ?? null });
    const same = input.voucherCode ? undefined : this.sameInvoice(open, input.plan.id, p.change);
    const packagePrice = same?.amount ?? p.amount;
    const debts = open.filter((i) => !i.planId).reduce((s, i) => s + i.amount, 0);
    const price = packagePrice + debts;
    // Paid at the Paybill or bank, no invoice carries a new voucher or offer: that takes the usual price.
    const outside = (this.sameInvoice(open, input.plan.id, p.change)?.amount ?? p.change.amount) + debts;
    return { amount: Math.max(0, price - credit), price, credit, planId: input.plan.id, planName: input.plan.name, dueNow: true, discount: p.change.amount - packagePrice, amountOutside: Math.max(0, outside - credit) };
  }

  /** Priced for time left that has since run out, so the price no longer holds. */
  private async isLapsedPrice(tx: Tx, inv: InvoiceRow, known: SubscriptionRow | null, now: Date): Promise<boolean> {
    if (!PRICED_FOR_TIME_LEFT.includes(inv.changeMode) || inv.status !== 'open' || !inv.planId || !inv.subscriptionId) return false;
    const sub = known ?? (await tx.select().from(subscriptions).where(eq(subscriptions.id, inv.subscriptionId)))[0];
    return !!sub && !hasTimeLeft(sub, now);
  }

  /** The package, unless it can no longer be bought or another one is booked. */
  private async stillSold(tx: Tx, sub: Pick<SubscriptionRow, 'id'>, planId: string): Promise<PlanRow | null> {
    const [plan] = await tx.select().from(plans).where(and(eq(plans.id, planId), isNull(plans.deletedAt), eq(plans.isActive, true)));
    const booked = await this.bookedChange(tx, sub.id);
    return !plan || (booked && booked.toPlanId !== plan.id) ? null : plan;
  }

  /**
   * An upgrade invoice asks only for the price difference until the period ends. Once that period
   * is over there is nothing left to upgrade, so it is replaced by the package at its full price.
   * Null when it still holds, or when the package can no longer be bought.
   */
  async repriceLapsedUpgrade(tx: Tx, inv: InvoiceRow, now = new Date()): Promise<InvoiceRow | null> {
    if (!(await this.isLapsedPrice(tx, inv, null, now))) return null;
    const plan = await this.stillSold(tx, { id: inv.subscriptionId! }, inv.planId!);
    return plan && this.ensureInvoiceForPlan(tx, { tenantId: inv.tenantId, customerId: inv.customerId, planId: plan.id });
  }

  async nextInvoiceNumber(tx: Tx, tenantId: string): Promise<string> {
    const [s] = await tx
      .update(tenantSettings)
      .set({ nextInvoiceSeq: sql`${tenantSettings.nextInvoiceSeq} + 1` })
      .where(eq(tenantSettings.tenantId, tenantId))
      .returning({ seq: sql<number>`${tenantSettings.nextInvoiceSeq} - 1`, prefix: tenantSettings.accountPrefix });
    return `${s.prefix}-INV-${String(s.seq).padStart(6, '0')}`;
  }

  async nextAccountNumber(tx: Tx, tenantId: string): Promise<string> {
    const [s] = await tx
      .update(tenantSettings)
      .set({ nextAccountSeq: sql`${tenantSettings.nextAccountSeq} + 1` })
      .where(eq(tenantSettings.tenantId, tenantId))
      .returning({ seq: sql<number>`${tenantSettings.nextAccountSeq} - 1`, prefix: tenantSettings.accountPrefix });
    // Used as STK AccountReference (max 12) and C2B BillRefNumber; kept to ≤10 [A-Z0-9] so subscribers can type it.
    const accountNumber = `${s.prefix}${s.seq}`.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (accountNumber.length > 10) throw new Error(`Account number space exhausted for tenant ${tenantId}`);
    return accountNumber;
  }

  /** `n` consecutive account numbers in one statement (bulk import). */
  async reserveAccountNumbers(tx: Tx, tenantId: string, n: number): Promise<string[]> {
    if (n <= 0) return [];
    const [s] = await tx
      .update(tenantSettings)
      .set({ nextAccountSeq: sql`${tenantSettings.nextAccountSeq} + ${n}` })
      .where(eq(tenantSettings.tenantId, tenantId))
      .returning({ first: sql<number>`${tenantSettings.nextAccountSeq} - ${n}`, prefix: tenantSettings.accountPrefix });
    const out = Array.from({ length: n }, (_, i) => `${s.prefix}${Number(s.first) + i}`.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (out.some((a) => a.length > 10)) throw new Error(`Account number space exhausted for tenant ${tenantId}`);
    return out;
  }

  // ---------------- Vouchers ----------------

  /**
   * Resolves a voucher for quoting or reservation. Pass `lock: true` inside the same
   * transaction that inserts a redemption so concurrent checkouts cannot exceed maxRedemptions.
   */
  async quoteVoucherFor(
    tx: Tx,
    input: { tenantId: string; customerId: string; planId: string; price: number; code?: string; voucherId?: string; lock?: boolean },
  ): Promise<{ ok: true; voucher: VoucherRow; quote: VoucherQuote } | { ok: false; error: string }> {
    const where = input.voucherId
      ? eq(vouchers.id, input.voucherId)
      : sql`upper(${vouchers.code}) = ${(input.code ?? '').trim().toUpperCase()}`;
    const base = tx
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.tenantId, input.tenantId), isNull(vouchers.deletedAt), where))
      .limit(1);
    const [v] = input.lock ? await base.for('update') : await base;
    if (!v) return { ok: false, error: 'Voucher not found' };
    const [c] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.id, input.customerId));
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, input.customerId));
    const counts = await tx
      .select({
        total: sql<number>`count(*)::int`,
        mine: sql<number>`count(*) filter (where ${voucherRedemptions.customerId} = ${input.customerId})::int`,
      })
      .from(voucherRedemptions)
      .where(and(eq(voucherRedemptions.voucherId, v.id), inArray(voucherRedemptions.status, ['reserved', 'applied'])));
    const err = checkEligibility(v, {
      customerId: input.customerId,
      planId: input.planId,
      customerStatus: c?.status ?? 'pending',
      isExpiring: !!sub?.expiresAt && sub.expiresAt.getTime() - Date.now() < 7 * DAY,
      customerRedemptionCount: counts[0]?.mine ?? 0,
      totalRedemptionCount: counts[0]?.total ?? 0,
    });
    if (err) return { ok: false, error: ELIGIBILITY_MESSAGES[err] };
    return { ok: true, voucher: v, quote: quoteVoucher(input.price, v) };
  }

  // ---------------- Invoices ----------------

  async ensureSubscription(tx: Tx, tenantId: string, customerId: string, planId: string): Promise<SubscriptionRow> {
    const [existing] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId));
    if (existing) return existing;
    const [created] = await tx.insert(subscriptions).values({ tenantId, customerId, planId, status: 'pending' }).returning();
    return created;
  }

  /**
   * Returns an open invoice for this plan, creating one if needed. Choosing a different
   * plan voids other unpaid plan invoices so the customer only ever owes one renewal.
   * Evaluates an eligible conditional campaign offer at quote time (pay sheet).
   */
  async ensureInvoiceForPlan(
    tx: Tx,
    input: { tenantId: string; customerId: string; planId: string; voucherCode?: string },
  ): Promise<InvoiceRow> {
    const [plan] = await tx
      .select()
      .from(plans)
      .where(and(eq(plans.id, input.planId), isNull(plans.deletedAt), eq(plans.isActive, true)));
    if (!plan) throw notFound('Plan', 'PLAN_NOT_FOUND');
    const sub = await this.ensureSubscription(tx, input.tenantId, input.customerId, plan.id);
    const open = await this.openInvoices(tx, input.customerId);
    const { change, quote, offer, merged, amount: finalAmount } = await this.priceFor(tx, { ...input, sub, plan, lock: true });
    const samePlan = this.sameInvoice(open, plan.id, change);
    if (samePlan && !input.voucherCode) return samePlan;

    for (const inv of open.filter((i) => i.planId && i.kind !== 'manual')) {
      await this.voidInvoice(tx, inv.id);
    }

    const kind = sub.status === 'pending' && !sub.expiresAt ? 'new' : change.mode === 'renewal' ? 'renewal' : 'plan_change';
    const dueAt = sub.expiresAt && sub.expiresAt > new Date() ? sub.expiresAt : new Date();
    const offerLabel = offer && (merged.applyOfferMoney || merged.extraDays > 0) ? ` · offer ${offer.label}` : '';
    const length = validityLabel(validityOf(plan));
    const description =
      change.mode === 'upgrade_now'
        ? `Upgrade to ${plan.name} until ${change.expiresAt.toISOString().slice(0, 10)}`
        : change.mode === 'scheduled'
          ? `${plan.name} — ${length} from ${change.effectiveAt.toISOString().slice(0, 10)}${offerLabel}`
          : change.mode === 'restart_now'
            ? `Switch to ${plan.name} now — ${length}, KES ${change.credit} unused value credited${offerLabel}`
            : `${plan.name} — ${length}${offerLabel}`;
    const [inv] = await tx
      .insert(invoices)
      .values({
        tenantId: input.tenantId,
        customerId: input.customerId,
        subscriptionId: sub.id,
        planId: plan.id,
        number: await this.nextInvoiceNumber(tx, input.tenantId),
        kind,
        subtotal: change.subtotal,
        discount: merged.discount,
        prorationCredit: change.credit,
        amount: finalAmount,
        periodDays: change.period ? approxDays(change.period) : 0,
        periodUnit: change.period?.unit ?? null,
        periodValue: change.period?.value ?? null,
        changeMode: change.mode,
        campaignId: offer && (merged.applyOfferMoney || merged.extraDays > 0) ? offer.campaignId : null,
        offerExtraDays: merged.extraDays,
        description,
        dueAt,
      })
      .returning();

    if (quote.voucherId) {
      const [red] = await tx
        .insert(voucherRedemptions)
        .values({
          tenantId: input.tenantId,
          voucherId: quote.voucherId,
          customerId: input.customerId,
          invoiceId: inv.id,
          planId: plan.id,
          originalAmount: quote.original,
          discountAmount: quote.discount,
          finalAmount,
          status: 'reserved',
        })
        .returning({ id: voucherRedemptions.id });
      await tx.update(invoices).set({ voucherRedemptionId: red.id }).where(eq(invoices.id, inv.id));
      inv.voucherRedemptionId = red.id;
    }
    return inv;
  }

  /** Reuse the open invoice only while its price still holds (proration changes with time). */
  private sameInvoice(open: InvoiceRow[], planId: string, change: PlanChangeQuote): InvoiceRow | undefined {
    return open.find((i) => i.planId === planId && i.kind !== 'manual' && i.changeMode === change.mode && i.subtotal === change.subtotal && i.prorationCredit === change.credit);
  }

  /** The price of `plan` for this customer now, after any voucher and offer. */
  private async priceFor(tx: Tx, input: { tenantId: string; customerId: string; sub: SubscriptionRow | null; plan: PlanRow; voucherCode?: string; lock?: boolean }) {
    const { sub, plan } = input;
    const change = sub ? await this.quoteChange(tx, sub, plan) : quotePlanChange({ current: null, target: pricedPlan(plan), expiresAt: null, live: false });
    // Vouchers and offers apply to what is actually owed after any unused-value credit.
    const subtotal = change.amount;
    let quote: VoucherQuote = { original: subtotal, discount: 0, final: subtotal, voucherId: null };
    if (input.voucherCode) {
      const q = await this.quoteVoucherFor(tx, { tenantId: input.tenantId, customerId: input.customerId, planId: plan.id, price: subtotal, code: input.voucherCode, lock: input.lock });
      if (!q.ok) throw badRequest('VOUCHER_INVALID', q.error);
      quote = q.quote;
    }
    // Campaign offers (money off / bonus days) apply to whole periods, never to a prorated top-up.
    const offer = change.mode === 'upgrade_now' ? null : await this.eligibleOffer(tx, input.tenantId, input.customerId, subtotal);
    const merged = mergeOfferWithVoucher(subtotal, quote.discount, offer);
    return { change, quote, offer, merged, amount: Math.max(0, subtotal - merged.discount) };
  }

  /**
   * Prices a move to `plan` for this subscription. While a scheduled change is pending,
   * the only allowed choice is renewing that scheduled plan; anything else must cancel it first.
   */
  async quoteChange(tx: Tx, sub: SubscriptionRow, plan: PlanRow): Promise<PlanChangeQuote> {
    const booked = await this.bookedChange(tx, sub.id);
    if (booked && plan.id !== booked.toPlanId) {
      throw conflict('PLAN_CHANGE_PENDING', 'A plan change is already booked for the next period. Cancel it before choosing another plan.');
    }
    const [[current], [settings]] = await Promise.all([
      tx.select().from(plans).where(eq(plans.id, sub.planId)),
      tx.select({ policy: tenantSettings.planChangePolicy }).from(tenantSettings).where(eq(tenantSettings.tenantId, sub.tenantId)),
    ]);
    const now = new Date();
    return quotePlanChange({
      current: sub.expiresAt && current ? pricedPlan(current) : null,
      target: pricedPlan(plan),
      expiresAt: sub.expiresAt,
      live: sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > now,
      scheduledPlanId: booked?.toPlanId ?? null,
      policy: settings?.policy ?? DEFAULT_PLAN_CHANGE_POLICY,
      now,
    });
  }

  /** The change booked for when the current period ends, if any. */
  async bookedChange(tx: Tx, subscriptionId: string): Promise<SubscriptionChangeRow | null> {
    const [row] = await tx
      .select()
      .from(subscriptionChanges)
      .where(and(eq(subscriptionChanges.subscriptionId, subscriptionId), eq(subscriptionChanges.status, 'scheduled')));
    return row ?? null;
  }

  /** Change history, newest first (customer timeline, staff detail). */
  changesFor(tx: Tx, customerId: string, limit = 20) {
    return tx.select().from(subscriptionChanges).where(eq(subscriptionChanges.customerId, customerId)).orderBy(desc(subscriptionChanges.createdAt)).limit(limit);
  }

  /** Newest live campaign offer matching this customer, quoted against subtotal. */
  private async eligibleOffer(tx: Tx, tenantId: string, customerId: string, subtotal: number) {
    const [c] = await tx
      .select({
        status: customers.status,
        updatedAt: customers.updatedAt,
        lastLoginAt: customers.lastLoginAt,
        subscriptionStatus: subscriptions.status,
        expiresAt: subscriptions.expiresAt,
      })
      .from(customers)
      .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
      .where(eq(customers.id, customerId));
    if (!c) return null;
    const rows = await tx
      .select()
      .from(campaigns)
      .where(
        and(
          eq(campaigns.tenantId, tenantId),
          isNull(campaigns.deletedAt),
          eq(campaigns.isPaused, false),
          sql`${campaigns.offerRules} is not null`,
          sql`${campaigns.startsAt} <= now()`,
          sql`${campaigns.endsAt} >= now()`,
        ),
      )
      .orderBy(desc(campaigns.startsAt))
      .limit(20);
    const ctx = {
      status: c.status,
      subscriptionStatus: c.subscriptionStatus,
      expiresAt: c.expiresAt,
      inactiveSince: c.lastLoginAt ?? c.updatedAt,
    };
    for (const row of rows) {
      if (!isValidOfferRules(row.offerRules)) continue;
      if (!matchesOfferAudience(row.offerRules, ctx)) continue;
      return quoteOffer(subtotal, row.offerRules, row.id);
    }
    return null;
  }

  async voidInvoice(tx: Tx, invoiceId: string): Promise<void> {
    await tx
      .update(invoices)
      .set({ status: 'void', voidedAt: new Date() })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.status, 'open')));
    await tx
      .update(voucherRedemptions)
      .set({ status: 'reverted' })
      .where(and(eq(voucherRedemptions.invoiceId, invoiceId), eq(voucherRedemptions.status, 'reserved')));
  }

  /** Renewal invoice for the subscription's current plan (billing-cycle worker). */
  async createRenewalInvoice(tx: Tx, sub: SubscriptionRow): Promise<InvoiceRow | null> {
    const open = await this.openInvoices(tx, sub.customerId);
    if (open.some((i) => i.subscriptionId === sub.id)) return null;
    // A booked change is what the customer renews into.
    const booked = await this.bookedChange(tx, sub.id);
    const [plan] = await tx.select().from(plans).where(eq(plans.id, booked?.toPlanId ?? sub.planId));
    if (!plan) return null;
    const validity = validityOf(plan);
    const [inv] = await tx
      .insert(invoices)
      .values({
        tenantId: sub.tenantId,
        customerId: sub.customerId,
        subscriptionId: sub.id,
        planId: plan.id,
        number: await this.nextInvoiceNumber(tx, sub.tenantId),
        kind: 'renewal',
        subtotal: plan.price,
        amount: plan.price,
        periodDays: approxDays(validity),
        periodUnit: validity.unit,
        periodValue: validity.value,
        changeMode: 'renewal',
        description: `${plan.name} renewal — ${validityLabel(validity)}`,
        dueAt: sub.expiresAt ?? new Date(),
      })
      .returning();
    return inv;
  }

  // ---------------- Settlement ----------------

  /**
   * Apply credit to open invoices in order, fully paying each one the balance covers, then buy the
   * next period for a customer who is offline. `nextPeriod`: credit typed by staff does not end a
   * pause by itself ('unless_paused'), and choosing a package must not buy another one ('never').
   */
  async settle(tx: Tx, tenantId: string, customerId: string, opts: { nextPeriod?: 'unless_paused' | 'never' } = {}): Promise<SettlementResult> {
    // Serialise settlement per customer.
    const [c] = await tx.select().from(customers).where(eq(customers.id, customerId)).for('no key update');
    const result: SettlementResult = { paidInvoiceIds: [], extended: false, restoredAccess: false, balanceAfter: await this.balance(tx, customerId) };
    // Deleted, or suspended for something money does not settle: it waits as credit.
    if (!c || c.deletedAt || staffMustLift(c)) return result;

    for (const inv of await this.openInvoices(tx, customerId)) {
      if (!(await this.payInvoice(tx, inv, result))) break;
    }
    if (!result.extended && opts.nextPeriod !== 'never') {
      const next = await this.nextPeriodInvoice(tx, customerId, result.balanceAfter, opts.nextPeriod === 'unless_paused');
      if (next) await this.payInvoice(tx, next, result);
    }
    if (!result.extended && c.status === 'suspended') result.restoredAccess = await this.liftPaidDebt(tx, tenantId, customerId, result);
    return result;
  }

  /** Pays one invoice from the balance and applies what it buys. False when the balance is too low. */
  private async payInvoice(tx: Tx, open: InvoiceRow, result: SettlementResult): Promise<boolean> {
    let inv = open;
    const now = new Date();
    if (PRICED_FOR_TIME_LEFT.includes(inv.changeMode)) {
      // Locked, and judged by one clock, so the time cannot run out between this check and the change.
      await tx.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.id, inv.subscriptionId!)).for('update');
      if (await this.isLapsedPrice(tx, inv, null, now)) {
        // The difference alone never buys a period: the money waits as credit towards the full price.
        const full = await this.repriceLapsedUpgrade(tx, inv, now);
        if (!full) {
          await this.voidInvoice(tx, inv.id);
          return true;
        }
        inv = full;
      }
    }
    if (result.balanceAfter < inv.amount) return false;
    const [paid] = await tx
      .update(invoices)
      .set({ status: 'paid', paidAt: new Date() })
      .where(and(eq(invoices.id, inv.id), eq(invoices.status, 'open')))
      .returning();
    if (!paid) return true;
    if (inv.amount > 0) {
      await tx.insert(customerCredits).values({
        tenantId: inv.tenantId,
        customerId: inv.customerId,
        amount: -inv.amount,
        kind: 'invoice_settlement',
        invoiceId: inv.id,
        note: `Settled ${inv.number}`,
      });
    }
    result.balanceAfter -= inv.amount;
    result.paidInvoiceIds.push(inv.id);
    if (inv.voucherRedemptionId) {
      await tx.update(voucherRedemptions).set({ status: 'applied' }).where(eq(voucherRedemptions.id, inv.voucherRedemptionId));
    }
    if (inv.planId && inv.subscriptionId) {
      const restored = await this.extendSubscription(tx, paid, now);
      result.extended = true;
      result.restoredAccess ||= restored;
    }
    return true;
  }

  /**
   * An offline customer whose money covers their package gets it, even when no invoice was waiting
   * or a dearer package was chosen but not covered (they can still upgrade for the difference).
   * Home packages only: a hotspot package would start running while nobody uses it.
   */
  private async nextPeriodInvoice(tx: Tx, customerId: string, balance: number, keepPause: boolean): Promise<InvoiceRow | null> {
    if (balance <= 0) return null;
    const [row] = await tx.select({ sub: subscriptions, plan: plans }).from(subscriptions).innerJoin(plans, eq(plans.id, subscriptions.planId)).where(eq(subscriptions.customerId, customerId));
    if (!row?.sub.expiresAt || row.plan.kind === 'hotspot' || row.plan.price <= 0 || balance < row.plan.price) return null;
    const { status, expiresAt } = row.sub;
    const offline = status === 'suspended' || (status === 'paused' && !keepPause) || ((status === 'active' || status === 'expired') && expiresAt <= new Date());
    if (!offline) return null;
    const open = await this.openInvoices(tx, customerId);
    // An unpaid debt comes first; an invoice for this same package was already refused above.
    if (open.some((i) => !i.planId || i.planId === row.plan.id)) return null;
    for (const inv of open) await this.voidInvoice(tx, inv.id);
    return this.createRenewalInvoice(tx, row.sub);
  }

  /** Suspended for debt with paid days left: reconnected once nothing that is due stays unpaid. */
  private async liftPaidDebt(tx: Tx, tenantId: string, customerId: string, result: SettlementResult): Promise<boolean> {
    const now = new Date();
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId)).for('update');
    if (sub?.status !== 'suspended' || !sub.expiresAt || sub.expiresAt <= now || result.balanceAfter < 0) return false;
    if ((await this.openInvoices(tx, customerId)).some((i) => i.dueAt <= now)) return false;
    const [last] = await tx.select().from(customerCredits).where(eq(customerCredits.customerId, customerId)).orderBy(desc(customerCredits.createdAt)).limit(1);
    // A small payment that settled nothing is not "enough": NetPort cannot see what it was for.
    if (!result.paidInvoiceIds.length && !(last && result.balanceAfter - last.amount < 0)) return false;
    await tx.update(customers).set(ACTIVE_CUSTOMER).where(eq(customers.id, customerId));
    await tx.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.id, sub.id));
    await this.access.queueCustomerAccess(tx, tenantId, customerId, 'restore', `debt:${result.paidInvoiceIds.at(-1) ?? last.id}`, { type: 'system' });
    return true;
  }

  /**
   * Applies a paid plan invoice to the subscription. Returns true if access had to be restored.
   * Modes (billing/plan-change.ts). Legacy invoices (no change_mode) behave as start_now when
   * lapsed and renewal when live. Every plan switch is recorded in subscription_changes.
   */
  private async extendSubscription(tx: Tx, inv: InvoiceRow, now: Date): Promise<boolean> {
    const [locked] = await tx.select().from(subscriptions).where(eq(subscriptions.id, inv.subscriptionId!)).for('update');
    if (!locked) return false;
    // Paying during a pause ends it: the frozen days come back first, then the renewal adds on.
    let sub = locked;
    if (locked.status === 'paused' && locked.pausedAt && locked.expiresAt) {
      [sub] = await tx
        .update(subscriptions)
        .set({ status: 'active', expiresAt: resumedExpiry(locked.expiresAt, locked.pausedAt, now), pausedAt: null, pausedUntil: null, updatedAt: now })
        .where(eq(subscriptions.id, locked.id))
        .returning();
      await tx
        .update(subscriptionPauses)
        .set({ endedAt: now, endedBy: 'payment' })
        .where(and(eq(subscriptionPauses.subscriptionId, locked.id), isNull(subscriptionPauses.endedAt)));
    }
    // Paid days left count even while suspended; whether the router must be told is a separate question.
    const wasLive = (sub.status === 'active' || sub.status === 'suspended') && !!sub.expiresAt && sub.expiresAt > now;
    const [customer] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.id, inv.customerId));
    const wasOnline = locked.status === 'active' && wasLive && customer?.status !== 'suspended';
    const targetPlanId = inv.planId ?? sub.planId;
    const mode = inv.changeMode ?? (wasLive ? 'renewal' : 'start_now');
    const base = { status: 'active' as const, startedAt: sub.startedAt ?? now, lastRenewedAt: now, lastReminderAt: null };
    const record = (m: typeof mode, status: 'applied' | 'scheduled', effectiveAt: Date) =>
      tx.insert(subscriptionChanges).values({
        tenantId: sub.tenantId,
        subscriptionId: sub.id,
        customerId: sub.customerId,
        fromPlanId: sub.planId,
        toPlanId: targetPlanId,
        mode: m,
        status,
        effectiveAt,
        invoiceId: inv.id,
        amount: inv.amount,
        credit: inv.prorationCredit,
        appliedAt: status === 'applied' ? now : null,
      });

    let profileChanged = false;
    if (mode === 'upgrade_now' && wasLive) {
      // Same expiry (plus any offer days), new package now.
      await tx.update(subscriptions).set({ ...base, planId: targetPlanId, expiresAt: addInvoicePeriod(sub.expiresAt!, { ...inv, periodUnit: null, periodDays: 0 }) }).where(eq(subscriptions.id, sub.id));
      profileChanged = targetPlanId !== sub.planId;
    } else if (mode === 'restart_now' && wasLive) {
      // New full period from now; the unused value was credited on the invoice.
      await tx.update(subscriptions).set({ ...base, planId: targetPlanId, expiresAt: addInvoicePeriod(now, inv) }).where(eq(subscriptions.id, sub.id));
      profileChanged = targetPlanId !== sub.planId;
    } else if ((mode === 'scheduled' || mode === 'start_now') && wasLive && targetPlanId !== sub.planId && !(await this.bookedChange(tx, sub.id))) {
      // Paid period is appended; the package switches when the current period ends. The same for a
      // package chosen while offline when days were given since: neither is lost.
      await tx.update(subscriptions).set({ ...base, expiresAt: addInvoicePeriod(sub.expiresAt!, inv) }).where(eq(subscriptions.id, sub.id));
      await record('scheduled', 'scheduled', sub.expiresAt!);
    } else if (wasLive) {
      // Renewal of whatever comes next (current package, or the already-booked one).
      await tx.update(subscriptions).set({ ...base, expiresAt: addInvoicePeriod(sub.expiresAt!, inv) }).where(eq(subscriptions.id, sub.id));
    } else {
      // Lapsed or new: the chosen package starts now; any booked change is moot.
      await tx
        .update(subscriptionChanges)
        .set({ status: 'cancelled', cancelledAt: now, note: 'Superseded: service restarted on a new purchase' })
        .where(and(eq(subscriptionChanges.subscriptionId, sub.id), eq(subscriptionChanges.status, 'scheduled')));
      await tx.update(subscriptions).set({ ...base, planId: targetPlanId, expiresAt: addInvoicePeriod(now, inv) }).where(eq(subscriptions.id, sub.id));
      profileChanged = targetPlanId !== sub.planId;
    }
    if (profileChanged && sub.expiresAt) await record(mode, 'applied', now);

    const [c] = await tx.update(customers).set(ACTIVE_CUSTOMER).where(eq(customers.id, inv.customerId)).returning({ id: customers.id });
    if (!c) return false;
    if (profileChanged && wasLive) {
      await this.access.queueCustomerProfile(tx, inv.tenantId, inv.customerId, `inv:${inv.id}`, { type: 'system' });
    }
    if (!wasOnline) {
      await this.access.queueCustomerAccess(tx, inv.tenantId, inv.customerId, 'restore', `inv:${inv.id}`, { type: 'system' });
      return true;
    }
    return false;
  }

  /** Switches a booked change whose period has started. Idempotent; safe to run every tick. */
  async applyDueScheduledChange(tx: Tx, changeId: string, now = new Date()): Promise<boolean> {
    const [change] = await tx
      .select()
      .from(subscriptionChanges)
      .where(and(eq(subscriptionChanges.id, changeId), eq(subscriptionChanges.status, 'scheduled'), sql`${subscriptionChanges.effectiveAt} <= ${now}`))
      .for('update', { skipLocked: true });
    if (!change) return false;
    const [sub] = await tx.update(subscriptions).set({ planId: change.toPlanId }).where(eq(subscriptions.id, change.subscriptionId)).returning();
    await tx.update(subscriptionChanges).set({ status: 'applied', appliedAt: now }).where(eq(subscriptionChanges.id, change.id));
    if (sub?.status === 'active') {
      await this.access.queueCustomerProfile(tx, sub.tenantId, sub.customerId, `chg:${change.id}`, { type: 'system' });
    }
    return true;
  }

  /**
   * Cancels a booked change: removes the appended period and returns its price to the
   * customer's credit (the money stays with the ISP as prepaid balance, never lost).
   */
  async cancelScheduledChange(tx: Tx, tenantId: string, customerId: string, note: string): Promise<{ refunded: number }> {
    await tx.execute(sql`select id from ${customers} where ${customers.id} = ${customerId} for no key update`);
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId)).for('update');
    const change = sub ? await this.bookedChange(tx, sub.id) : null;
    if (!sub || !change) throw badRequest('NO_PLAN_CHANGE', 'There is no booked plan change to cancel.');
    const [inv] = change.invoiceId ? await tx.select().from(invoices).where(eq(invoices.id, change.invoiceId)) : [];
    if (sub.expiresAt && inv) {
      const appended = addInvoicePeriod(change.effectiveAt, inv).getTime() - change.effectiveAt.getTime();
      const expiresAt = new Date(Math.max(change.effectiveAt.getTime(), sub.expiresAt.getTime() - appended));
      await tx.update(subscriptions).set({ expiresAt }).where(eq(subscriptions.id, sub.id));
    }
    await tx.update(subscriptionChanges).set({ status: 'cancelled', cancelledAt: new Date(), note }).where(eq(subscriptionChanges.id, change.id));
    const refunded = inv?.amount ?? 0;
    if (refunded > 0) {
      await tx.insert(customerCredits).values({ tenantId, customerId, amount: refunded, kind: 'adjustment', invoiceId: inv.id, note });
    }
    return { refunded };
  }
}
