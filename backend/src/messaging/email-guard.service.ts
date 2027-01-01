import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { hashToken } from '../common/crypto';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { emailSuppressions, messageDeliveryLogs, tenants, type EmailBlockReason } from '../database/schema';

/** Who goes first when the provider's limit comes near: the part of it each kind may use. */
const SHARE = {
  /** Sign-in codes, password links, receipts, urgent alerts: never held back by our own count. */
  first: Infinity,
  /** Messages to an ISP's own team. */
  staff: 0.9,
  later: 0.8,
} as const;
export type EmailPriority = keyof typeof SHARE;
const WARN_AT = 0.8;
/** The checks before a send may not hold up an alert when the database is the thing that is broken. */
const CHECK_TIMEOUT_MS = 3_000;
const NO_TENANT = '00000000-0000-0000-0000-000000000000';
// security-check: the fixed id above; the index needs it written out
const NO_TENANT_SQL = sql.raw(`'${NO_TENANT}'`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BLOCK_TEXT: Record<EmailBlockReason, string> = {
  bounced: 'This email address does not work: mail to it came back.',
  complained: 'This person marked our mail as spam, so no more email is sent to them.',
  refused: 'The mail provider no longer sends to this email address.',
};

const hashOf = (email: string) => hashToken(`email:${email.trim().toLowerCase()}`);

/** The start of the next UTC day or month: that is when Resend's limits start afresh. */
export function nextPeriod(period: 'day' | 'month', now = new Date()): Date {
  return period === 'day' ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** What a Resend event means for the address; null = nothing to remember. */
export function blockReasonOf(type: string, bounceType?: string): EmailBlockReason | null {
  if (type === 'email.complained') return 'complained';
  if (type === 'email.suppressed') return 'refused';
  // Only bounces for good: a full mailbox or a busy server may work tomorrow.
  if (type === 'email.bounced' && bounceType === 'Permanent') return 'bounced';
  return null;
}

/** Stands between the app and the email provider: addresses that do not work, and the provider's limits. */
@Injectable()
export class EmailGuardService {
  private readonly logger = new Logger(EmailGuardService.name);

  constructor(
    private readonly db: DatabaseService,
    /** Resolved when needed: AlertsService itself sends through MessagingService. */
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Why nothing may be sent to this address, or null. For an ISP: its own list and the common one. */
  async blocked(tenantId: string | null | undefined, email: string): Promise<{ reason: EmailBlockReason; at: Date } | null> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ reason: emailSuppressions.reason, at: emailSuppressions.eventAt, tenantId: emailSuppressions.tenantId })
        .from(emailSuppressions)
        .where(
          and(
            eq(emailSuppressions.addressHash, hashOf(email)),
            isNull(emailSuppressions.clearedAt),
            tenantId ? or(eq(emailSuppressions.tenantId, tenantId), isNull(emailSuppressions.tenantId)) : isNull(emailSuppressions.tenantId),
          ),
        )
        // The ISP's own report says more about its customer than the common one.
        .orderBy(sql`${emailSuppressions.tenantId} nulls last`)
        .limit(1),
    );
    if (!row) return null;
    // A spam report on the common list may be about mail that was not this ISP's: it learns only that the address gets none.
    return { reason: tenantId && !row.tenantId && row.reason === 'complained' ? 'refused' : row.reason, at: row.at };
  }

  /** Same question for the send path: when it cannot be answered quickly, the mail goes out. */
  async blockedNow(tenantId: string | null | undefined, email: string) {
    return this.quickly(this.blocked(tenantId, email), null, 'Address list not checked');
  }

  /** A signed report from the provider. Safe to receive twice, late, or in the wrong order. */
  async record(e: { type: string; at: Date; emailId?: string; to: string[]; tenantId?: string; bounceType?: string }): Promise<void> {
    const reason = blockReasonOf(e.type, e.bounceType);
    await this.db.asSystem(async (tx) => {
      const status = e.type.replace(/^email\./, '');
      if (e.emailId && ['bounced', 'complained', 'suppressed', 'failed'].includes(status)) {
        await tx
          .update(messageDeliveryLogs)
          .set({ dlrStatus: status, dlrAt: e.at })
          .where(and(eq(messageDeliveryLogs.provider, 'resend'), eq(messageDeliveryLogs.providerMessageId, e.emailId), isNull(messageDeliveryLogs.gatewayId)));
      }
      if (!reason) return;
      const tenantId = e.tenantId && UUID.test(e.tenantId) ? e.tenantId : null;
      // An ISP that was erased since: its list went with it.
      if (tenantId && !(await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId))).length) return;
      for (const to of e.to) {
        await tx.execute(sql`
          insert into email_suppressions as s (tenant_id, address_hash, reason, event_at)
          values (${tenantId}::uuid, ${hashOf(to)}, ${reason}, ${e.at.toISOString()}::timestamptz)
          on conflict (address_hash, (coalesce(tenant_id, ${NO_TENANT_SQL}::uuid))) do update
            set reason = excluded.reason, event_at = excluded.event_at, cleared_at = null
            where excluded.event_at > coalesce(s.cleared_at, s.event_at) and (s.cleared_at is not null or excluded.reason <> 'refused')`);
      }
    });
    if (reason) this.logger.log({ reason, tenantId: e.tenantId, emailId: e.emailId }, 'Email address blocked');
  }

  /** The platform owner says the address works again. Every list, as the provider keeps only one. */
  async unblock(email: string): Promise<{ cleared: number }> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(emailSuppressions)
        .set({ clearedAt: new Date() })
        .where(and(eq(emailSuppressions.addressHash, hashOf(email)), isNull(emailSuppressions.clearedAt)))
        .returning({ id: emailSuppressions.id }),
    );
    return { cleared: rows.length };
  }

  // ---------------------------------------------------------------- limits

  get counting(): boolean {
    return env.EMAIL_DAILY_LIMIT > 0 || env.EMAIL_MONTHLY_LIMIT > 0;
  }

  /** Counts one email about to go out. A date back means: not now, try again then. */
  async reserve(priority: EmailPriority): Promise<Date | null> {
    if (!this.counting) return null;
    return this.quickly(this.count(priority), null, 'Email not counted');
  }

  private async count(priority: EmailPriority): Promise<Date | null> {
    const share = SHARE[priority];
    const [dayLimit, monthLimit] = [env.EMAIL_DAILY_LIMIT, env.EMAIL_MONTHLY_LIMIT];
    const room = (limit: number) => (limit > 0 && share !== Infinity ? Math.floor(limit * share) : 2_000_000_000);
    const r = await this.db.asSystem(async (tx) => {
      await tx.execute(sql`insert into email_daily_counts (day) values (${UTC_DAY}) on conflict do nothing`);
      // Locks today's row, so emails sent at the same moment are counted one after the other.
      const { rows } = await tx.execute<{ day: number }>(sql`select sent as day from email_daily_counts where day = ${UTC_DAY} for update`);
      const month = await this.monthTotal(tx);
      const day = rows[0].day;
      if (month >= room(monthLimit)) return { wait: nextPeriod('month') };
      if (day >= room(dayLimit)) return { wait: nextPeriod('day') };
      await tx.execute(sql`update email_daily_counts set sent = sent + 1 where day = ${UTC_DAY}`);
      const warn: string[] = [];
      if (dayLimit > 0 && day + 1 >= dayLimit * WARN_AT) {
        const { rowCount } = await tx.execute(sql`update email_daily_counts set day_warned_at = now() where day = ${UTC_DAY} and day_warned_at is null`);
        if (rowCount) warn.push(`${day + 1} of today's ${dayLimit}`);
      }
      if (monthLimit > 0 && month + 1 >= monthLimit * WARN_AT) {
        const { rowCount } = await tx.execute(sql`
          update email_daily_counts set month_warned_at = now()
          where day = ${UTC_DAY} and not exists (select 1 from email_daily_counts where day >= date_trunc('month', ${UTC_DAY})::date and month_warned_at is not null)`);
        if (rowCount) warn.push(`${month + 1} of this month's ${monthLimit}`);
      }
      return { warn };
    });
    if (r.wait) return r.wait;
    if (r.warn?.length) void this.warn(r.warn);
    return null;
  }

  private async monthTotal(tx: Tx): Promise<number> {
    const { rows } = await tx.execute<{ n: number }>(sql`select coalesce(sum(sent), 0)::int as n from email_daily_counts where day >= date_trunc('month', ${UTC_DAY})::date`);
    return rows[0].n;
  }

  /** The provider did not take it, so it does not count. */
  async release(): Promise<void> {
    if (!this.counting) return;
    await this.quickly(
      this.db.asSystem((tx) => tx.execute(sql`update email_daily_counts set sent = greatest(sent - 1, 0) where day = ${UTC_DAY}`)).then(() => undefined),
      undefined,
      'Email count not corrected',
    );
  }

  /** Once a day and once a month: the claim is in the database, so two servers do not both tell. */
  private async warn(used: string[]): Promise<void> {
    try {
      const { AlertsService } = await import('../alerts/alerts.service');
      await this.moduleRef.get(AlertsService, { strict: false }).notify({
        kind: 'email.limit',
        title: 'Most of the email limit is used',
        body: `NetPort has sent ${used.join(' and ')} emails. Sign-in codes, password links and bills still go out; other mail now waits for the next day or month (UTC). First step: if this happens often, take a bigger plan at the email provider and raise EMAIL_DAILY_LIMIT and EMAIL_MONTHLY_LIMIT.`,
        severity: 'warning',
        everyTime: true,
      });
    } catch (err) {
      this.logger.error({ err }, 'Email limit warning failed');
    }
  }

  private async quickly<T>(work: Promise<T>, otherwise: T, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('The database did not answer in time')), CHECK_TIMEOUT_MS)));
    try {
      return await Promise.race([work, late]);
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, what);
      return otherwise;
    } finally {
      clearTimeout(timer);
    }
  }
}

const UTC_DAY = sql.raw(`(now() at time zone 'utc')::date`);
