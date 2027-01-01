import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, count, desc, eq, getTableColumns, gte, lte, ne, sql } from 'drizzle-orm';
import { encryptSecret } from '../common/crypto';
import { badRequest, notFound } from '../common/errors';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  messageDeliveryLogs,
  tenantMessageBalances,
  tenantMessageLedger,
  type DeliveryChannel,
  type DeliveryMessageClass,
  type DeliveryStatus,
  type MessageLedgerReason,
} from '../database/schema';
import { countSmsSegments, estimateSmsSegments, maskDestination } from './sms-segments';
import { AUTH_OVERDRAFT_CENTS, centsToSms, DEFAULT_PRICE_KES, drift, kes, kesText, mirror, priceCents, smsToCents, stageOf, urgentBelow } from './wallet-rules';

export { countSmsSegments, estimateSmsSegments, maskDestination };

/** First question to a provider about the result of an SMS. */
const FIRST_CHECK_MS = 2 * 60_000;

/** Classes the ISP pays for when NetPort's provider carries them. */
const BILLABLE_CLASSES = new Set<DeliveryMessageClass>([
  'otp',
  'password_reset',
  'lifecycle',
  'broadcast',
  'marketing',
]);

/** Somebody is locked out without these: they may go a little below zero, and never throw. */
const AUTH_CLASSES = new Set<DeliveryMessageClass>(['otp', 'password_reset']);

export type ReserveFailMode = 'soft' | 'hard';

export interface ReserveResult {
  ok: true;
  ledgerId: string;
  /** Taken from the balance, in cents. */
  chargedCents: number;
  balanceCents: number;
  billed: boolean;
}

export interface ReserveDenied {
  ok: false;
  reason: 'insufficient_credits';
  neededCents: number;
  balanceCents: number;
}

export type ReserveOutcome = ReserveResult | ReserveDenied;

export interface DeliveryLogInput {
  tenantId?: string | null;
  channel: DeliveryChannel;
  messageClass?: DeliveryMessageClass;
  to: string;
  segments?: number;
  status: DeliveryStatus;
  provider?: string | null;
  providerMessageId?: string | null;
  error?: string | null;
  relatedType?: string | null;
  relatedId?: string | null;
  ledgerId?: string | null;
  gatewayId?: string | null;
  /** NetPort's own provider (platform_sms_gateways) that carried it. */
  platformGatewayId?: string | null;
  messageKey?: string | null;
  attempt?: number;
  /** What NetPort paid the provider for this message, KES. */
  costKes?: number | null;
  /** Left out: looked up by the address, within this ISP. */
  customerId?: string | null;
  /** Kept (encrypted) so it can be sent again. Only what {@link keepsText} allows. */
  text?: string | null;
  /** The text was left out on purpose: a code, a password or a private link. */
  textHidden?: boolean;
  chargedCents?: number | null;
  resendOfId?: string | null;
  /** The provider can be asked later whether it arrived. */
  canAsk?: boolean;
}

interface EntryOpts {
  reason: MessageLedgerReason;
  relatedType?: string | null;
  relatedId?: string | null;
  note?: string | null;
  createdById?: string | null;
}

type BalanceRow = typeof tenantMessageBalances.$inferSelect;

/**
 * The ISP's prepaid message balance, in money: charge before a send, give it back when no provider
 * took the message, add what was paid. Every change locks the balance row and writes one ledger row.
 */
@Injectable()
export class MessagingCreditsService {
  private readonly logger = new Logger(MessagingCreditsService.name);

  constructor(
    private readonly db: DatabaseService,
    /** The warnings service needs this one: looked up when used. */
    private readonly moduleRef: ModuleRef,
  ) {}

  isBillableClass(messageClass: DeliveryMessageClass): boolean {
    return BILLABLE_CLASSES.has(messageClass);
  }

  /** Ensure a balance row exists (empty). Idempotent. */
  async ensureBalance(tenantId: string, tx?: Tx) {
    const run = async (t: Tx) => {
      await t.insert(tenantMessageBalances).values({ tenantId, priceKesPerSegment: DEFAULT_PRICE_KES }).onConflictDoNothing();
      const [row] = await t.select().from(tenantMessageBalances).where(eq(tenantMessageBalances.tenantId, tenantId)).limit(1);
      return row;
    };
    return tx ? run(tx) : this.db.asSystem(run);
  }

  async getBalance(tenantId: string) {
    const row = await this.ensureBalance(tenantId);
    const balanceCents = row.balanceCents + drift(row).cents;
    const price = priceCents(row.priceKesPerSegment);
    return {
      tenantId: row.tenantId,
      balanceCents,
      balanceKes: kes(balanceCents),
      priceCents: price,
      /** For one SMS of up to 160 characters. */
      priceKes: kes(price),
      /** About how many short SMS the balance pays for. */
      messagesLeft: centsToSms(balanceCents, price),
      lowBalanceKes: kes(row.lowThresholdCents),
      urgentBalanceKes: row.urgentThresholdCents === null ? null : kes(row.urgentThresholdCents),
      lowBalance: balanceCents <= row.lowThresholdCents,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** Spent since the 1st (Nairobi), without what was given back. */
  async usedThisMonth(tenantId: string): Promise<{ usedKes: number; messages: number }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const cents = sql`coalesce(${tenantMessageLedger.amountCents}, round(${tenantMessageLedger.kesAmount}::numeric * 100))`;
      const sign = sql`case when ${tenantMessageLedger.direction} = 'debit' then 1 else -1 end`;
      const [r] = await tx
        .select({
          cents: sql<number>`coalesce(sum(${sign} * ${cents}), 0)::float8`,
          messages: sql<number>`coalesce(sum(${sign}), 0)::int`,
        })
        .from(tenantMessageLedger)
        .where(
          and(
            eq(tenantMessageLedger.tenantId, tenantId),
            gte(tenantMessageLedger.createdAt, sql`date_trunc('month', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi'`),
            sql`(${tenantMessageLedger.direction} = 'debit' and ${tenantMessageLedger.reason} not in ('adjustment', 'conversion') or ${tenantMessageLedger.reason} = 'refund')`,
          ),
        );
      return { usedKes: kes(r.cents), messages: r.messages };
    });
  }

  estimate(message: string, recipientCount = 1) {
    const per = estimateSmsSegments(message);
    return {
      ...per,
      recipientCount,
      totalSegments: per.segments * Math.max(0, recipientCount),
    };
  }

  /** What sending this to so many people costs the ISP, and a sentence when it leaves them low. */
  async cost(tenantId: string, parts: number, recipients = 1) {
    const bal = await this.getBalance(tenantId);
    const eachCents = parts * bal.priceCents;
    const totalCents = eachCents * recipients;
    return { eachKes: kes(eachCents), totalCents, totalKes: kes(totalCents), balanceCents: bal.balanceCents, balanceKes: bal.balanceKes, balanceWarning: this.afterSpending(bal, totalCents) };
  }

  /** Said before a bulk send. Null when the balance stays above the ISP's levels. */
  afterSpending(bal: { balanceCents: number; lowBalanceKes: number; urgentBalanceKes: number | null }, costCents: number): string | null {
    if (costCents <= 0) return null;
    const left = bal.balanceCents - costCents;
    if (left < 0) return `This costs ${kesText(costCents)} and you have ${kesText(bal.balanceCents)}. Top up first.`;
    const level = [bal.urgentBalanceKes, bal.lowBalanceKes].find((l) => l !== null && left <= l * 100) ?? null;
    return level === null ? null : `This leaves ${kesText(left)}, at or below your warning level of ${kesText(level * 100)}. Top up soon so reminders and receipts keep going out.`;
  }

  /** Locks the balance and first counts what the old server version did to it, in its own ledger row. */
  private async lock(tx: Tx, tenantId: string): Promise<BalanceRow> {
    await this.ensureBalance(tenantId, tx);
    const [row] = await tx.select().from(tenantMessageBalances).where(eq(tenantMessageBalances.tenantId, tenantId)).limit(1).for('update');
    const d = drift(row);
    if (!d.sms) return row;
    return this.change(tx, row, d.cents, Math.abs(d.sms), { reason: 'conversion', note: 'SMS used or added while NetPort was being updated, in shillings' }).then((r) => r.row);
  }

  /** The only place that changes a balance: new balance and ledger row together. The row must be locked. */
  private async change(tx: Tx, row: BalanceRow, cents: number, parts: number, opts: EntryOpts & { paidKes?: number }) {
    const balanceCents = row.balanceCents + cents;
    const patch = {
      balanceCents,
      ...mirror(balanceCents, row),
      // Topped up above a level: falling through it again warns again. A charge given back does not
      // count, or one refused SMS after another would warn each time.
      warnedStage: cents > 0 && opts.reason !== 'refund' ? Math.min(row.warnedStage, stageOf(balanceCents, row)) : row.warnedStage,
      updatedAt: new Date(),
    };
    await tx.update(tenantMessageBalances).set(patch).where(eq(tenantMessageBalances.tenantId, row.tenantId));
    const [entry] = await tx
      .insert(tenantMessageLedger)
      .values({
        tenantId: row.tenantId,
        direction: cents < 0 || (cents === 0 && opts.reason !== 'conversion') ? 'debit' : 'credit',
        reason: opts.reason,
        segments: parts,
        kesAmount: opts.paidKes ?? kes(Math.abs(cents)),
        balanceAfter: patch.balanceSegments,
        amountCents: Math.abs(cents),
        balanceAfterCents: balanceCents,
        priceCents: priceCents(row.priceKesPerSegment),
        refType: opts.relatedType ?? null,
        refId: opts.relatedId ?? null,
        note: opts.note ?? null,
        createdById: opts.createdById ?? null,
        // The clock, not the start of the transaction: rows then sort in the order the lock was held.
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: tenantMessageLedger.id });
    return { row: { ...row, ...patch }, ledgerId: entry.id };
  }

  private async take(
    tenantId: string,
    costOf: (row: BalanceRow) => { cents: number; parts: number },
    opts: EntryOpts & { failMode: ReserveFailMode; overdraftCents: number },
  ): Promise<ReserveOutcome> {
    const r = await this.db.asSystem(async (tx) => {
      const row = await this.lock(tx, tenantId);
      const { cents, parts } = costOf(row);
      if (cents > 0 && row.balanceCents - cents < -opts.overdraftCents) return { ok: false as const, cents, balanceCents: row.balanceCents };
      const done = await this.change(tx, row, -cents, parts, opts);
      return { ok: true as const, cents, ledgerId: done.ledgerId, row: done.row };
    });
    if (!r.ok) {
      if (opts.failMode === 'hard') throw this.notEnough(r.cents, r.balanceCents);
      return { ok: false, reason: 'insufficient_credits', neededCents: r.cents, balanceCents: r.balanceCents };
    }
    void this.warnIfLower(r.row).catch((err: Error) => this.logger.warn({ tenantId, err: err.message }, 'Low balance warning failed'));
    return { ok: true, ledgerId: r.ledgerId, chargedCents: r.cents, balanceCents: r.row.balanceCents, billed: true };
  }

  notEnough(neededCents: number, balanceCents: number) {
    return badRequest(
      'INSUFFICIENT_SMS_CREDITS',
      `Your message balance is too low: this costs ${kesText(neededCents)} and you have ${kesText(balanceCents)}. Top up, then send again.`,
      { neededKes: kes(neededCents), balanceKes: kes(balanceCents) },
    );
  }

  /** Charges SMS parts at the ISP's price now. Codes and password links may go below zero, up to the limit. */
  async reserve(
    tenantId: string,
    parts: number,
    opts: EntryOpts & { messageClass: DeliveryMessageClass; failMode?: ReserveFailMode },
  ): Promise<ReserveOutcome> {
    const auth = AUTH_CLASSES.has(opts.messageClass);
    return this.take(tenantId, (row) => ({ parts, cents: parts * priceCents(row.priceKesPerSegment) }), {
      ...opts,
      failMode: opts.failMode ?? (auth ? 'soft' : 'hard'),
      overdraftCents: auth ? AUTH_OVERDRAFT_CENTS : 0,
    });
  }

  /** NetPort takes money back (a correction). Refused when the balance is too low. */
  async debitAdjustment(tenantId: string, cents: number, opts: { note?: string; createdById?: string | null } = {}) {
    if (!Number.isSafeInteger(cents) || cents <= 0) throw badRequest('INVALID_AMOUNT', 'The amount must be more than zero');
    const r = await this.take(tenantId, (row) => ({ cents, parts: centsToSms(cents, priceCents(row.priceKesPerSegment)) }), {
      reason: 'adjustment',
      note: opts.note ?? 'Correction by NetPort',
      createdById: opts.createdById,
      failMode: 'hard',
      overdraftCents: 0,
    });
    if (!r.ok) throw this.notEnough(r.neededCents, r.balanceCents);
    return { tenantId, balanceKes: kes(r.balanceCents), amountKes: kes(cents), ledgerId: r.ledgerId };
  }

  /** Adds money in cents. `{ sms }`: bought as a number of SMS before the balance was money. */
  async credit(
    tenantId: string,
    amount: number | { sms: number },
    opts: Partial<EntryOpts> & { paidKes?: number } = {},
    /** The payment's transaction, so credits and payment are saved together or not at all. */
    within?: Tx,
  ) {
    const given = typeof amount === 'number' ? amount : amount.sms;
    if (!Number.isSafeInteger(given) || given <= 0) throw badRequest('INVALID_AMOUNT', 'The amount must be more than zero');
    const add = async (tx: Tx) => {
      const row = await this.lock(tx, tenantId);
      const cents = typeof amount === 'number' ? amount : smsToCents(amount.sms, row.priceKesPerSegment);
      const parts = typeof amount === 'number' ? centsToSms(cents, priceCents(row.priceKesPerSegment)) : amount.sms;
      const r = await this.change(tx, row, cents, parts, { ...opts, reason: opts.reason ?? 'topup' });
      return { tenantId, balanceKes: kes(r.row.balanceCents), balanceCents: r.row.balanceCents, ledgerId: r.ledgerId, amountKes: kes(cents), amountCents: cents };
    };
    return within ? add(within) : this.db.asSystem(add);
  }

  async setPricing(tenantId: string, patch: { priceKes?: number; lowBalanceKes?: number }) {
    await this.db.asSystem(async (tx) => {
      // Locked first, so SMS the old version moved are counted at the old price.
      const row = await this.lock(tx, tenantId);
      const priceKesPerSegment = patch.priceKes ?? row.priceKesPerSegment;
      const lowThresholdCents = patch.lowBalanceKes === undefined ? row.lowThresholdCents : Math.round(patch.lowBalanceKes * 100);
      const levels = { lowThresholdCents, urgentThresholdCents: urgentBelow(lowThresholdCents, row.urgentThresholdCents) };
      await tx
        .update(tenantMessageBalances)
        .set({
          priceKesPerSegment,
          ...mirror(row.balanceCents, { ...row, priceKesPerSegment }),
          ...levels,
          warnedStage: Math.min(row.warnedStage, stageOf(row.balanceCents, { ...levels, priceKesPerSegment })),
          updatedAt: new Date(),
        })
        .where(eq(tenantMessageBalances.tenantId, tenantId));
    });
    await this.checkWarnings(tenantId);
    return this.getBalance(tenantId);
  }

  /** Gives one charge back in full. A second call for the same charge does nothing. */
  async refund(tenantId: string, ledgerId: string): Promise<boolean> {
    return this.db.asSystem(async (tx) => {
      const row = await this.lock(tx, tenantId);
      const [charge] = await tx
        .select()
        .from(tenantMessageLedger)
        .where(and(eq(tenantMessageLedger.id, ledgerId), eq(tenantMessageLedger.tenantId, tenantId), eq(tenantMessageLedger.direction, 'debit')));
      if (!charge) throw notFound('Charge', 'CHARGE_NOT_FOUND');
      // Under the lock, so two calls cannot both see "not yet"; a unique index guards it as well.
      const [given] = await tx
        .select({ id: tenantMessageLedger.id })
        .from(tenantMessageLedger)
        .where(and(eq(tenantMessageLedger.refId, ledgerId), eq(tenantMessageLedger.refType, 'sms_charge'), eq(tenantMessageLedger.reason, 'refund')));
      if (given || !charge.amountCents) return false;
      await this.change(tx, row, charge.amountCents, charge.segments, { reason: 'refund', relatedType: 'sms_charge', relatedId: ledgerId, note: 'No provider took the message' });
      return true;
    });
  }

  async logDelivery(input: DeliveryLogInput) {
    try {
      await this.db.asSystem(async (tx) => {
        const tenantId = input.tenantId ?? null;
        // Only a customer of this ISP, whatever the caller passed.
        const [customer] = tenantId
          ? await tx
              .select({ id: customers.id })
              .from(customers)
              .where(
                and(
                  eq(customers.tenantId, tenantId),
                  input.customerId ? eq(customers.id, input.customerId) : input.channel === 'sms' ? eq(customers.phone, input.to) : sql`lower(${customers.email}) = ${input.to.trim().toLowerCase()}`,
                ),
              )
              .limit(1)
          : [];
        await tx
          .insert(messageDeliveryLogs)
          .values({
            tenantId,
            channel: input.channel,
            messageClass: input.messageClass ?? 'other',
            toMasked: maskDestination(input.to, input.channel),
            segments: input.segments ?? 0,
            status: input.status,
            provider: input.provider ?? null,
            providerMessageId: input.providerMessageId ?? null,
            error: input.error ?? null,
            relatedType: input.relatedType ?? null,
            relatedId: input.relatedId ?? null,
            ledgerId: input.ledgerId || null,
            gatewayId: input.gatewayId ?? null,
            platformGatewayId: input.platformGatewayId ?? null,
            messageKey: input.messageKey ?? null,
            attempt: input.attempt ?? 1,
            costKes: input.costKes ?? null,
            customerId: customer?.id ?? null,
            bodyEnc: tenantId && input.text ? encryptSecret(input.text, tenantId) : null,
            bodyHidden: input.textHidden ?? false,
            chargedCents: input.chargedCents ?? null,
            resendOfId: input.resendOfId ?? null,
            checkAt: input.canAsk && input.status === 'sent' && input.providerMessageId ? new Date(Date.now() + FIRST_CHECK_MS) : null,
          })
          // A second 'sent' row for the same message key loses the race: the first one stands.
          .onConflictDoNothing();
      });
    } catch (err) {
      this.logger.error({ err }, 'Failed to write message delivery log');
    }
  }

  listLedger(tenantId: string, q: PageQuery) {
    return this.db.withTenant(tenantId, async (tx) => {
      const where = eq(tenantMessageLedger.tenantId, tenantId);
      const [{ total }] = await tx.select({ total: count() }).from(tenantMessageLedger).where(where);
      const rows = await tx
        .select({
          ...getTableColumns(tenantMessageLedger),
          // Read from the delivery log: a line in this list is never changed afterwards.
          unsure: sql<boolean>`exists (select 1 from message_delivery_logs d where d.ledger_id = "tenant_message_ledger"."id" and d.status = 'unknown')`,
        })
        .from(tenantMessageLedger)
        .where(where)
        .orderBy(desc(tenantMessageLedger.createdAt), desc(tenantMessageLedger.id))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({
          id: r.id,
          direction: r.direction,
          reason: r.reason,
          amountKes: kes(r.amountCents ?? Math.round(r.kesAmount * 100)),
          /** Not known for rows from before the balance was money. */
          balanceAfterKes: r.balanceAfterCents === null ? null : kes(r.balanceAfterCents),
          /** SMS parts, for charges. */
          parts: r.segments,
          note: r.unsure ? 'The SMS company did not answer. The message may have arrived, so it is charged.' : r.note,
          createdAt: r.createdAt.toISOString(),
        })),
        total,
        q,
      );
    });
  }

  /** What ISPs spent on SMS in a window, for the platform. */
  async usageSummary(opts: { tenantId?: string; from?: Date; to?: Date } = {}) {
    return this.db.asSystem(async (tx) => {
      const filters = [eq(tenantMessageLedger.direction, 'debit'), ne(tenantMessageLedger.reason, 'conversion')];
      if (opts.tenantId) filters.push(eq(tenantMessageLedger.tenantId, opts.tenantId));
      if (opts.from) filters.push(gte(tenantMessageLedger.createdAt, opts.from));
      if (opts.to) filters.push(lte(tenantMessageLedger.createdAt, opts.to));
      const rows = await tx
        .select({
          tenantId: tenantMessageLedger.tenantId,
          segments: sql<number>`coalesce(sum(${tenantMessageLedger.segments}), 0)::int`,
          kesAmount: sql<number>`coalesce(sum(${tenantMessageLedger.kesAmount}), 0)::float8`,
          entries: count(),
        })
        .from(tenantMessageLedger)
        .where(and(...filters))
        .groupBy(tenantMessageLedger.tenantId);
      return rows;
    });
  }

  /** Only when this charge took the balance into a stage they were not told about yet. */
  private async warnIfLower(row: BalanceRow) {
    if (stageOf(row.balanceCents, row) > row.warnedStage) await this.checkWarnings(row.tenantId);
  }

  private async checkWarnings(tenantId: string) {
    const { WalletWarningsService } = await import('./wallet-warnings.service');
    await this.moduleRef.get(WalletWarningsService, { strict: false }).check(tenantId);
  }
}
