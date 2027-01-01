import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, asc, eq, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { badRequest } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { staffRoleAssignments, staffRolePermissions, staffUsers, tenantMessageBalances, tenantMessageLedger, tenants, tenantSettings } from '../database/schema';
import { SmsRouter } from './gateways/sms-router.service';
import { MessagingCreditsService } from './messaging-credits.service';
import { MessagingService } from './messaging.service';
import { centsToSms, drift, kes, kesText, MAX_LEVEL_CENTS, MIN_LEVEL_CENTS, priceCents, STAGE, stageOf, urgentBelow, type Stage } from './wallet-rules';

type Row = typeof tenantMessageBalances.$inferSelect;
const WORD = ['ok', 'low', 'urgent', 'empty'] as const;
/** Fewer days or messages than this say nothing about a usual day. */
const ENOUGH_DAYS = 7;
const ENOUGH_MESSAGES = 10;

export interface WarningPatch {
  lowBalanceKes?: number;
  urgentBalanceKes?: number | null;
  staffIds?: string[];
  sms?: boolean;
}

/**
 * Tells an ISP that its message balance runs out, before messages stop: once per level the ISP
 * chose and once when it is used up. Email never needs the balance; everyone who can top up also
 * sees the notice in the console for as long as it is low.
 */
@Injectable()
export class WalletWarningsService {
  private readonly logger = new Logger(WalletWarningsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly credits: MessagingCreditsService,
    private readonly router: SmsRouter,
    private readonly messaging: MessagingService,
    /** AlertsService needs the messaging services: looked up when used. */
    private readonly moduleRef: ModuleRef,
  ) {}

  /** An ISP whose own gateways send everything is not warned about a NetPort balance it never used. */
  private async usesBalance(tenantId: string): Promise<boolean> {
    for (const c of ['otp', 'lifecycle', 'marketing'] as const) if (await this.router.platformCarries(tenantId, c)) return true;
    return this.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.select({ fallback: tenantSettings.smsPlatformFallback }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
      if (s && !s.fallback) return false;
      const [bought] = await tx
        .select({ id: tenantMessageLedger.id })
        .from(tenantMessageLedger)
        .where(and(eq(tenantMessageLedger.tenantId, tenantId), eq(tenantMessageLedger.direction, 'credit'), ne(tenantMessageLedger.reason, 'refund')))
        .limit(1);
      return !!bought;
    });
  }

  /** The balance as the ISP's console shows it, with how near the end it is. */
  async balance(tenantId: string) {
    const b = await this.credits.getBalance(tenantId);
    const levels = {
      lowThresholdCents: Math.round(b.lowBalanceKes * 100),
      urgentThresholdCents: b.urgentBalanceKes === null ? null : Math.round(b.urgentBalanceKes * 100),
      priceKesPerSegment: b.priceKes,
    };
    const stage = stageOf(b.balanceCents, levels);
    const shown = stage > STAGE.ok && (await this.usesBalance(tenantId)) ? stage : STAGE.ok;
    return { ...b, level: WORD[shown], lowBalance: shown > STAGE.ok };
  }

  /**
   * Warns when the balance is in a stage they were not told about. The stage is claimed under the
   * row lock, so of many sends at the same moment one warns. Not sent: the claim is undone and the
   * next check tries again.
   */
  async check(tenantId: string): Promise<boolean> {
    if (!(await this.usesBalance(tenantId))) return false;
    const claim = await this.db.asSystem(async (tx) => {
      const [row] = await tx.select().from(tenantMessageBalances).where(eq(tenantMessageBalances.tenantId, tenantId)).for('update');
      if (!row) return null;
      const cents = row.balanceCents + drift(row).cents;
      const stage = stageOf(cents, row);
      if (stage <= row.warnedStage) return null;
      // A new ISP that never sent or bought anything has nothing that could stop.
      const [used] = await tx.select({ id: tenantMessageLedger.id }).from(tenantMessageLedger).where(eq(tenantMessageLedger.tenantId, tenantId)).limit(1);
      if (!used) return null;
      const at = new Date();
      await tx.update(tenantMessageBalances).set({ warnedStage: stage, lowAlertSentAt: at }).where(eq(tenantMessageBalances.tenantId, tenantId));
      return { row, cents, stage, at };
    });
    if (!claim) return false;
    try {
      await this.tell(claim.row, claim.cents, claim.stage, claim.at);
      return true;
    } catch (err) {
      this.logger.error({ tenantId, err: (err as Error).message }, 'Low balance warning not sent; the next check tries again');
      await this.db.asSystem((tx) =>
        tx
          .update(tenantMessageBalances)
          .set({ warnedStage: claim.row.warnedStage })
          .where(and(eq(tenantMessageBalances.tenantId, tenantId), eq(tenantMessageBalances.warnedStage, claim.stage), eq(tenantMessageBalances.lowAlertSentAt, claim.at))),
      );
      return false;
    }
  }

  /** Every 15 minutes: warnings that could not be sent, and levels the balance was already below. */
  async sweep(): Promise<{ warned: number }> {
    const b = tenantMessageBalances;
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: b.tenantId })
        .from(b)
        .innerJoin(tenants, eq(tenants.id, b.tenantId))
        .where(
          and(
            isNull(tenants.deletedAt),
            isNull(tenants.closedAt),
            notInArray(tenants.status, ['suspended', 'cancelled', 'purge_scheduled']),
            lt(b.warnedStage, STAGE.empty),
            or(sql`${b.balanceCents} <= ${b.lowThresholdCents}`, sql`${b.balanceCents} < ${b.priceKesPerSegment} * 100`),
          ),
        ),
    );
    let warned = 0;
    for (const r of rows) {
      const told = await this.check(r.id).catch((err: Error) => {
        this.logger.error({ tenantId: r.id, err: err.message }, 'Message balance check failed');
        return false;
      });
      if (told) warned++;
    }
    return { warned };
  }

  /** Active staff who may see the balance and top up. */
  private holders(tx: Tx, tenantId: string) {
    return tx
      .select({ id: staffUsers.id, name: staffUsers.fullName, email: staffUsers.email, phone: staffUsers.phone, isOwner: staffUsers.isOwner })
      .from(staffUsers)
      .where(
        and(
          eq(staffUsers.tenantId, tenantId),
          eq(staffUsers.status, 'active'),
          inArray(
            staffUsers.id,
            tx
              .select({ id: staffRoleAssignments.staffId })
              .from(staffRoleAssignments)
              .innerJoin(staffRolePermissions, eq(staffRolePermissions.roleId, staffRoleAssignments.roleId))
              .where(eq(staffRolePermissions.permissionCode, 'messages.wallet')),
          ),
        ),
      )
      .orderBy(asc(staffUsers.fullName));
  }

  private async tell(row: Row, cents: number, stage: Stage, at: Date) {
    const { tenantId } = row;
    const { tenant, people } = await this.db.withTenant(tenantId, async (tx) => ({
      tenant: (await tx.select({ name: tenants.name, ownerEmail: tenants.ownerEmail }).from(tenants).where(eq(tenants.id, tenantId)))[0],
      // Asked now, not when they were chosen: who left or lost the permission hears nothing.
      people: await this.holders(tx, tenantId),
    }));
    const left = kesText(cents);
    const more = `about ${centsToSms(cents, priceCents(row.priceKesPerSegment)).toLocaleString('en-KE')} messages`;
    const empty = stage === STAGE.empty;
    const subject = empty ? 'Messages have stopped: your balance is used up' : stage === STAGE.urgent ? `Urgent: ${left} left for messages` : `Your message balance is low: ${left}`;
    const text = [
      empty
        ? `Messages have stopped for ${tenant.name}. Your message balance is ${left}. Sign-in codes still go out for a short while.`
        : `${tenant.name} has ${left} left for messages, ${more}. When it is used up, reminders, receipts and other messages to your customers stop.`,
      '',
      `Top up here: ${env.PUBLIC_APP_URL}/admin/messages`,
      '',
      `You choose when we warn you: ${env.PUBLIC_APP_URL}/admin/messages?tab=settings`,
    ].join('\n');

    const chosen = people.filter((p) => row.warnStaffIds.includes(p.id));
    const emails = new Set([tenant.ownerEmail, ...chosen.map((p) => p.email)].flatMap((e) => (e ? [e.trim().toLowerCase()] : [])));
    const key = `msgbal:${tenantId}:${stage}:${at.getTime()}`;
    let n = 0;
    // Email costs the ISP nothing, and goes first: an SMS is never the only warning.
    for (const to of emails) await this.messaging.queueEmail({ to, subject, text, buttonLabel: 'Top up' }, `${key}:e${n++}`, { tenantId, brand: 'netport', messageClass: 'staff', urgent: true });

    if (row.warnSms && !(empty && (await this.router.platformCarries(tenantId, 'lifecycle')))) {
      const sms = empty ? `NetPort: messages have stopped for ${tenant.name}, the balance is used up. Top up in Messages.` : `NetPort: ${left} left for messages (${more}). Top up in Messages before they stop.`;
      const phones = new Set(people.filter((p) => p.isOwner || row.warnStaffIds.includes(p.id)).flatMap((p) => (p.phone ? [p.phone] : [])));
      for (const to of phones) {
        await this.messaging
          .queueSms(to, sms, { jobId: `${key}:s${n++}`, tenantId, messageClass: 'lifecycle', relatedType: 'message_balance' })
          .catch((err: Error) => this.logger.warn({ tenantId, err: err.message }, 'Low balance SMS not queued'));
      }
    }
    const { AlertsService } = await import('../alerts/alerts.service');
    await this.moduleRef.get(AlertsService, { strict: false }).notifyLowSmsBalance(tenantId, left, kesText(row.lowThresholdCents));
  }

  // ---------------------------------------------------------------- settings

  async settings(tenantId: string) {
    const row = await this.credits.ensureBalance(tenantId);
    const { staff, usual } = await this.db.withTenant(tenantId, async (tx) => ({ staff: await this.holders(tx, tenantId), usual: await this.usualDay(tx, tenantId) }));
    const may = new Set(staff.map((p) => p.id));
    return {
      lowBalanceKes: kes(row.lowThresholdCents),
      urgentBalanceKes: row.urgentThresholdCents === null ? null : kes(row.urgentThresholdCents),
      staffIds: row.warnStaffIds.filter((id) => may.has(id)),
      sms: row.warnSms,
      /** Who can be chosen. The owner always gets the email. */
      staff: staff.filter((p) => !p.isOwner && p.email).map((p) => ({ id: p.id, name: p.name, email: p.email })),
      minKes: kes(MIN_LEVEL_CENTS),
      maxKes: kes(MAX_LEVEL_CENTS),
      priceKes: kes(priceCents(row.priceKesPerSegment)),
      /** What a usual day costs; null when there is too little to go by. */
      perDayKes: usual,
      /** False: their own gateways send everything, so there is nothing to warn about. */
      used: await this.usesBalance(tenantId),
    };
  }

  /** Spent a day on average over the last 30 days, or since the first message when that is shorter. */
  private async usualDay(tx: Tx, tenantId: string): Promise<number | null> {
    const l = tenantMessageLedger;
    const sign = sql`case when ${l.direction} = 'debit' then 1 else -1 end`;
    const [r] = await tx
      .select({
        cents: sql<number>`coalesce(sum(${sign} * coalesce(${l.amountCents}, round(${l.kesAmount}::numeric * 100))), 0)::float8`,
        n: sql<number>`coalesce(sum(${sign}), 0)::int`,
        days: sql<number>`coalesce(extract(epoch from now() - min(${l.createdAt})) / 86400, 0)::float8`,
      })
      .from(l)
      .where(
        and(
          eq(l.tenantId, tenantId),
          sql`${l.createdAt} >= now() - interval '30 days'`,
          sql`(${l.direction} = 'debit' and ${l.reason} not in ('adjustment', 'conversion') or ${l.reason} = 'refund')`,
        ),
      );
    return r.days >= ENOUGH_DAYS && r.n >= ENOUGH_MESSAGES && r.cents > 0 ? r.cents / 100 / r.days : null;
  }

  async save(tenantId: string, p: WarningPatch) {
    await this.credits.ensureBalance(tenantId);
    await this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.select().from(tenantMessageBalances).where(eq(tenantMessageBalances.tenantId, tenantId)).for('update');
      const low = p.lowBalanceKes === undefined ? row.lowThresholdCents : Math.round(p.lowBalanceKes * 100);
      // Only the first level sent: the urgent one moves below it. Both sent: they must make sense.
      const urgent = p.urgentBalanceKes === undefined ? urgentBelow(low, row.urgentThresholdCents) : p.urgentBalanceKes === null ? null : Math.round(p.urgentBalanceKes * 100);
      if (p.lowBalanceKes !== undefined && (low < MIN_LEVEL_CENTS || low > MAX_LEVEL_CENTS)) {
        throw badRequest('WARNING_LEVEL_RANGE', `Choose a first level between ${kesText(MIN_LEVEL_CENTS)} and ${kesText(MAX_LEVEL_CENTS)}.`);
      }
      if (p.urgentBalanceKes !== undefined && urgent !== null && (urgent <= 0 || urgent >= low)) {
        throw badRequest('WARNING_LEVEL_ORDER', `The urgent level must be above zero and below the first level (${kesText(low)}).`);
      }
      if (p.staffIds?.length) {
        const may = new Map((await this.holders(tx, tenantId)).map((h) => [h.id, h]));
        if (p.staffIds.some((id) => !may.get(id)?.email)) throw badRequest('WARNING_STAFF', 'Choose active staff with an email address who may see the message balance.');
      }
      const levels = { lowThresholdCents: low, urgentThresholdCents: urgent };
      await tx
        .update(tenantMessageBalances)
        .set({
          ...levels,
          ...(p.staffIds ? { warnStaffIds: [...new Set(p.staffIds)] } : {}),
          ...(p.sms !== undefined ? { warnSms: p.sms } : {}),
          // Above the new level: the next fall warns again. Still below: what they know is not repeated.
          warnedStage: Math.min(row.warnedStage, stageOf(row.balanceCents + drift(row).cents, { ...row, ...levels })),
        })
        .where(eq(tenantMessageBalances.tenantId, tenantId));
    });
    await this.check(tenantId);
    return this.settings(tenantId);
  }
}
