import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, count, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { badRequest } from '../common/errors';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  messageDeliveryLogs,
  tenantMessageBalances,
  tenantMessageLedger,
  tenants,
  type DeliveryChannel,
  type DeliveryMessageClass,
  type DeliveryStatus,
  type MessageLedgerReason,
} from '../database/schema';
import { EmailSender } from './senders';
import { countSmsSegments, estimateSmsSegments, maskDestination } from './sms-segments';

export { countSmsSegments, estimateSmsSegments, maskDestination };

/** What ISPs pay per SMS segment unless the platform owner sets their own price. */
const DEFAULT_PRICE_KES = 0.6;
const DEFAULT_LOW_THRESHOLD = 100;
/** Debounce low-balance emails (6 hours). */
const LOW_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** Classes that debit the ISP prepaid wallet when using platform AT. */
const BILLABLE_CLASSES = new Set<DeliveryMessageClass>([
  'otp',
  'password_reset',
  'lifecycle',
  'broadcast',
  'marketing',
]);

/** Soft-fail (no throw) when unpaid — OTP / password reset. */
const SOFT_FAIL_CLASSES = new Set<DeliveryMessageClass>(['otp', 'password_reset']);

export type ReserveFailMode = 'soft' | 'hard';

export interface ReserveResult {
  ok: true;
  segments: number;
  ledgerId: string;
  balanceAfter: number;
  billed: boolean;
}

export interface ReserveDenied {
  ok: false;
  segments: number;
  reason: 'insufficient_credits';
  balance: number;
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
  messageKey?: string | null;
  attempt?: number;
  /** What NetPort paid the provider for this message, KES. */
  costKes?: number | null;
}

/**
 * Prepaid ISP SMS credits: reserve/debit before send, credit on top-up, delivery audit log.
 *
 * Password-auth / OTP callers: use {@link tryDebitForAuthSms} — returns false when unpaid
 * so the auth path can soft-fail with a generic response.
 */
@Injectable()
export class MessagingCreditsService {
  private readonly logger = new Logger(MessagingCreditsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly email: EmailSender,
    /** Lazy resolve AlertsService to avoid Alerts ↔ Messaging circular DI. */
    private readonly moduleRef: ModuleRef,
  ) {}

  isBillableClass(messageClass: DeliveryMessageClass): boolean {
    return BILLABLE_CLASSES.has(messageClass);
  }

  /** Ensure a balance row exists (zero segments). Idempotent. */
  async ensureBalance(tenantId: string, tx?: Tx) {
    const run = async (t: Tx) => {
      await t
        .insert(tenantMessageBalances)
        .values({
          tenantId,
          balanceSegments: 0,
          lowThreshold: DEFAULT_LOW_THRESHOLD,
          priceKesPerSegment: DEFAULT_PRICE_KES,
        })
        .onConflictDoNothing();
      const [row] = await t.select().from(tenantMessageBalances).where(eq(tenantMessageBalances.tenantId, tenantId)).limit(1);
      return row;
    };
    return tx ? run(tx) : this.db.asSystem(run);
  }

  async getBalance(tenantId: string) {
    const row = await this.ensureBalance(tenantId);
    return {
      tenantId: row.tenantId,
      balanceSegments: row.balanceSegments,
      lowThreshold: row.lowThreshold,
      priceKesPerSegment: row.priceKesPerSegment,
      lowBalance: row.balanceSegments <= row.lowThreshold,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  estimate(message: string, recipientCount = 1) {
    const per = estimateSmsSegments(message);
    return {
      ...per,
      recipientCount,
      totalSegments: per.segments * Math.max(0, recipientCount),
    };
  }

  /**
   * Debit segments for an auth SMS (OTP / password reset).
   * Returns `{ ok: false }` when unpaid — do not throw; caller soft-fails generically.
   * Returns `{ ok: true, billed: false }` when BYO (no platform debit).
   */
  async tryDebitForAuthSms(
    tenantId: string,
    message: string,
    opts: {
      messageClass?: 'otp' | 'password_reset';
      byo?: boolean;
      relatedType?: string;
      relatedId?: string;
    } = {},
  ): Promise<ReserveOutcome> {
    const messageClass = opts.messageClass ?? 'otp';
    if (opts.byo) {
      return { ok: true, segments: countSmsSegments(message), ledgerId: '', balanceAfter: -1, billed: false };
    }
    return this.reserve(tenantId, countSmsSegments(message), {
      reason: messageClass,
      messageClass,
      failMode: 'soft',
      relatedType: opts.relatedType,
      relatedId: opts.relatedId,
    });
  }

  /**
   * Atomic check-and-decrement. Hard-fail throws `INSUFFICIENT_SMS_CREDITS` for marketing/broadcast.
   * Soft-fail returns `{ ok: false }` for OTP/password reset.
   */
  async reserve(
    tenantId: string,
    segments: number,
    opts: {
      reason: MessageLedgerReason;
      messageClass: DeliveryMessageClass;
      failMode?: ReserveFailMode;
      relatedType?: string | null;
      relatedId?: string | null;
      note?: string | null;
      createdById?: string | null;
      /** Skip debit (BYO AT). Still returns ok with billed=false. */
      skipDebit?: boolean;
    },
  ): Promise<ReserveOutcome> {
    const segs = Math.max(0, Math.floor(segments));
    if (opts.skipDebit || segs === 0) {
      return { ok: true, segments: segs, ledgerId: '', balanceAfter: -1, billed: false };
    }

    const failMode: ReserveFailMode =
      opts.failMode ?? (SOFT_FAIL_CLASSES.has(opts.messageClass) ? 'soft' : 'hard');

    const outcome = await this.db.asSystem(async (tx) => {
      await this.ensureBalance(tenantId, tx);
      const [locked] = await tx
        .select()
        .from(tenantMessageBalances)
        .where(eq(tenantMessageBalances.tenantId, tenantId))
        .limit(1)
        .for('update');

      if (!locked) {
        return { kind: 'denied' as const, balance: 0, segments: segs };
      }
      if (locked.balanceSegments < segs) {
        return { kind: 'denied' as const, balance: locked.balanceSegments, segments: segs };
      }

      const balanceAfter = locked.balanceSegments - segs;
      const kesAmount = segs * locked.priceKesPerSegment;
      await tx
        .update(tenantMessageBalances)
        .set({ balanceSegments: balanceAfter, updatedAt: new Date() })
        .where(eq(tenantMessageBalances.tenantId, tenantId));

      const [entry] = await tx
        .insert(tenantMessageLedger)
        .values({
          tenantId,
          direction: 'debit',
          reason: opts.reason,
          segments: segs,
          kesAmount,
          balanceAfter,
          refType: opts.relatedType ?? null,
          refId: opts.relatedId ?? null,
          note: opts.note ?? null,
          createdById: opts.createdById ?? null,
        })
        .returning({ id: tenantMessageLedger.id });

      return {
        kind: 'ok' as const,
        segments: segs,
        ledgerId: entry.id,
        balanceAfter,
        lowThreshold: locked.lowThreshold,
        lowAlertSentAt: locked.lowAlertSentAt,
      };
    });

    if (outcome.kind === 'denied') {
      if (failMode === 'hard') {
        throw badRequest(
          'INSUFFICIENT_SMS_CREDITS',
          `Not enough SMS credits (need ${outcome.segments}, have ${outcome.balance}). Recharge to send.`,
          { needed: outcome.segments, balance: outcome.balance },
        );
      }
      return { ok: false, segments: outcome.segments, reason: 'insufficient_credits', balance: outcome.balance };
    }

    void this.maybeLowBalanceAlert(tenantId, outcome.balanceAfter, outcome.lowThreshold, outcome.lowAlertSentAt);
    return {
      ok: true,
      segments: outcome.segments,
      ledgerId: outcome.ledgerId,
      balanceAfter: outcome.balanceAfter,
      billed: true,
    };
  }

  /** Credit segments (platform top-up or refund). */
  async credit(
    tenantId: string,
    segments: number,
    opts: {
      reason?: MessageLedgerReason;
      kesAmount?: number;
      note?: string | null;
      createdById?: string | null;
      relatedType?: string | null;
      relatedId?: string | null;
    } = {},
    /** The payment's transaction, so credits and payment are saved together or not at all. */
    within?: Tx,
  ) {
    const segs = Math.floor(segments);
    if (segs <= 0) throw badRequest('INVALID_SEGMENTS', 'Segments must be a positive integer');

    const add = async (tx: Tx) => {
      await this.ensureBalance(tenantId, tx);
      const [locked] = await tx
        .select()
        .from(tenantMessageBalances)
        .where(eq(tenantMessageBalances.tenantId, tenantId))
        .limit(1)
        .for('update');
      const price = locked?.priceKesPerSegment ?? DEFAULT_PRICE_KES;
      const balanceAfter = (locked?.balanceSegments ?? 0) + segs;
      const kesAmount = opts.kesAmount ?? segs * price;
      await tx
        .update(tenantMessageBalances)
        .set({
          balanceSegments: balanceAfter,
          // Clear alert latch when recharged above threshold so next dip can notify again.
          lowAlertSentAt:
            balanceAfter > (locked?.lowThreshold ?? DEFAULT_LOW_THRESHOLD) ? null : locked?.lowAlertSentAt ?? null,
          updatedAt: new Date(),
        })
        .where(eq(tenantMessageBalances.tenantId, tenantId));
      const [entry] = await tx
        .insert(tenantMessageLedger)
        .values({
          tenantId,
          direction: 'credit',
          reason: opts.reason ?? 'topup',
          segments: segs,
          kesAmount,
          balanceAfter,
          refType: opts.relatedType ?? null,
          refId: opts.relatedId ?? null,
          note: opts.note ?? null,
          createdById: opts.createdById ?? null,
        })
        .returning();
      return {
        tenantId,
        balanceSegments: balanceAfter,
        ledgerId: entry.id,
        segments: segs,
        kesAmount,
      };
    };
    return within ? add(within) : this.db.asSystem(add);
  }

  /** Platform adjustment debit (clawback). Hard-fails if balance too low. */
  async debitAdjustment(
    tenantId: string,
    segments: number,
    opts: { note?: string; createdById?: string | null } = {},
  ) {
    return this.reserve(tenantId, segments, {
      reason: 'adjustment',
      messageClass: 'other',
      failMode: 'hard',
      note: opts.note ?? 'Platform adjustment',
      createdById: opts.createdById,
    });
  }

  async setPricing(
    tenantId: string,
    patch: { priceKesPerSegment?: number; lowThreshold?: number },
  ) {
    await this.ensureBalance(tenantId);
    await this.db.asSystem((tx) =>
      tx
        .update(tenantMessageBalances)
        .set({
          ...(patch.priceKesPerSegment !== undefined ? { priceKesPerSegment: patch.priceKesPerSegment } : {}),
          ...(patch.lowThreshold !== undefined ? { lowThreshold: patch.lowThreshold } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tenantMessageBalances.tenantId, tenantId)),
    );
    return this.getBalance(tenantId);
  }

  async refund(
    tenantId: string,
    segments: number,
    opts: { note?: string; relatedType?: string; relatedId?: string; createdById?: string } = {},
  ) {
    return this.credit(tenantId, segments, {
      reason: 'refund',
      note: opts.note ?? 'Refund after failed delivery',
      relatedType: opts.relatedType,
      relatedId: opts.relatedId,
      createdById: opts.createdById,
    });
  }

  async logDelivery(input: DeliveryLogInput) {
    try {
      await this.db.asSystem((tx) =>
        tx.insert(messageDeliveryLogs).values({
          tenantId: input.tenantId ?? null,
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
          messageKey: input.messageKey ?? null,
          attempt: input.attempt ?? 1,
          costKes: input.costKes ?? null,
        })
        // A second 'sent' row for the same message key loses the race: the first one stands.
        .onConflictDoNothing(),
      );
    } catch (err) {
      this.logger.error({ err }, 'Failed to write message delivery log');
    }
  }

  listLedger(tenantId: string, q: PageQuery) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [{ total }] = await tx
        .select({ total: count() })
        .from(tenantMessageLedger)
        .where(eq(tenantMessageLedger.tenantId, tenantId));
      const rows = await tx
        .select()
        .from(tenantMessageLedger)
        .where(eq(tenantMessageLedger.tenantId, tenantId))
        .orderBy(desc(tenantMessageLedger.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({
          id: r.id,
          direction: r.direction,
          reason: r.reason,
          segments: r.segments,
          kesAmount: r.kesAmount,
          balanceAfter: r.balanceAfter,
          refType: r.refType,
          refId: r.refId,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
        total,
        q,
      );
    });
  }

  listDeliveryLogs(
    tenantId: string,
    q: PageQuery & { channel?: DeliveryChannel; status?: DeliveryStatus },
  ) {
    return this.db.withTenant(tenantId, async (tx) => {
      const filters = [eq(messageDeliveryLogs.tenantId, tenantId)];
      if (q.channel) filters.push(eq(messageDeliveryLogs.channel, q.channel));
      if (q.status) filters.push(eq(messageDeliveryLogs.status, q.status));
      const where = and(...filters);
      const [{ total }] = await tx.select({ total: count() }).from(messageDeliveryLogs).where(where);
      const rows = await tx
        .select()
        .from(messageDeliveryLogs)
        .where(where)
        .orderBy(desc(messageDeliveryLogs.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({
          id: r.id,
          channel: r.channel,
          messageClass: r.messageClass,
          toMasked: r.toMasked,
          segments: r.segments,
          status: r.status,
          provider: r.provider,
          providerMessageId: r.providerMessageId,
          error: r.error,
          relatedType: r.relatedType,
          relatedId: r.relatedId,
          gatewayId: r.gatewayId,
          attempt: r.attempt,
          dlrStatus: r.dlrStatus,
          createdAt: r.createdAt.toISOString(),
        })),
        total,
        q,
      );
    });
  }

  /** Usage summary for platform (segments debited in a window). */
  async usageSummary(opts: { tenantId?: string; from?: Date; to?: Date } = {}) {
    return this.db.asSystem(async (tx) => {
      const filters = [eq(tenantMessageLedger.direction, 'debit')];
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

  async requestRecharge(
    tenantId: string,
    input: { segmentsRequested?: number; note?: string; staffName?: string },
  ) {
    const bal = await this.getBalance(tenantId);
    const [tenant] = await this.db.asSystem((tx) =>
      tx.select({ name: tenants.name, ownerEmail: tenants.ownerEmail, ownerName: tenants.ownerName }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    );
    const segs = input.segmentsRequested ?? Math.max(bal.lowThreshold * 2, 500);
    const kes = segs * bal.priceKesPerSegment;
    const subject = `[NetPort] SMS credit recharge request — ${tenant?.name ?? tenantId}`;
    const text = [
      `ISP: ${tenant?.name ?? tenantId}`,
      `Requested by: ${input.staffName ?? 'admin'}`,
      `Current balance: ${bal.balanceSegments} segments`,
      `Requested: ${segs} segments (~KES ${kes})`,
      input.note ? `Note: ${input.note}` : null,
      '',
      'Pay from Admin → Billing (platform Till/bank claim or STK), or ask NetPort to grant credits.',
    ]
      .filter(Boolean)
      .join('\n');

    const recipients = [...env.ALERT_EMAIL_TO, tenant?.ownerEmail].filter(Boolean);
    // Prefer platform ops inbox; always keep owner in the loop via copy.
    for (const to of recipients.length ? [...new Set(recipients)] : tenant?.ownerEmail ? [tenant.ownerEmail] : []) {
      await this.email.send({ to, subject, text }).catch((err) => this.logger.error({ err, to }, 'Recharge request email failed'));
    }
    return {
      ok: true,
      balanceSegments: bal.balanceSegments,
      segmentsRequested: segs,
      estimatedKes: kes,
      priceKesPerSegment: bal.priceKesPerSegment,
      message: 'Recharge request recorded. Prefer Admin → Billing to pay the platform Till, or wait for a manual credit.',
    };
  }

  /** @deprecated Prefer /saas-billing/sms-credits/stk — kept for older platform UI stubs. */
  async mpesaTopupStub(tenantId: string, segments: number) {
    const bal = await this.getBalance(tenantId);
    const kes = segments * bal.priceKesPerSegment;
    return {
      status: 'use_saas_billing' as const,
      message: 'Use Admin → Billing → Buy SMS credits (claim or STK to the platform Till).',
      tenantId,
      segments,
      estimatedKes: kes,
      priceKesPerSegment: bal.priceKesPerSegment,
    };
  }

  private async maybeLowBalanceAlert(
    tenantId: string,
    balanceAfter: number,
    lowThreshold: number,
    lowAlertSentAt: Date | null,
  ) {
    if (balanceAfter > lowThreshold) return;
    if (lowAlertSentAt && Date.now() - lowAlertSentAt.getTime() < LOW_ALERT_COOLDOWN_MS) return;

    await this.db.asSystem((tx) =>
      tx
        .update(tenantMessageBalances)
        .set({ lowAlertSentAt: new Date() })
        .where(eq(tenantMessageBalances.tenantId, tenantId)),
    );

    try {
      const { AlertsService } = await import('../alerts/alerts.service');
      const alerts = this.moduleRef.get(AlertsService, { strict: false });
      await alerts.notifyLowSmsBalance(tenantId, balanceAfter, lowThreshold);
    } catch (err) {
      this.logger.warn({ err }, 'Alerts module low-SMS notify failed');
    }

    // Always notify the ISP owner (alerts module targets ALERT_EMAIL_TO / ops).
    const [tenant] = await this.db.asSystem((tx) =>
      tx.select({ name: tenants.name, ownerEmail: tenants.ownerEmail }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    );
    if (!tenant?.ownerEmail) return;
    const subject = `[NetPort] Low SMS credits — ${tenant.name}`;
    const text = `Your SMS credit balance is ${balanceAfter} segments (threshold ${lowThreshold}).\n\nTop up from Settings → Business settings → Messages, or ask NetPort support to credit your wallet.\n\n${env.PUBLIC_APP_URL}/admin/settings?tab=messages`;
    await this.email.send({ to: tenant.ownerEmail, subject, text }).catch((err) =>
      this.logger.error({ err, to: tenant.ownerEmail }, 'Low-balance owner email failed'),
    );
  }
}
