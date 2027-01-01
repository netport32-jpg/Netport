import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { conflict, notFound } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { ispClosingRequests, platformInvoices, platformUsers, tenants, type ClosingStatus } from '../database/schema';
import { MessagingCreditsService } from '../messaging/messaging-credits.service';
import { MessagingService } from '../messaging/messaging.service';
import { billingPeriods } from './saas-billing.rules';
import { SaasInvoicingService } from './saas-invoicing.service';

const DAY = 86_400_000;
/** Terms, section 13: "After the agreement ends you have 30 days to export your data". */
const EXPORT_DAYS = 30;
const longDate = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'long', year: 'numeric' });

type TenantRow = typeof tenants.$inferSelect;
type RequestRow = typeof ispClosingRequests.$inferSelect;

/** What the owner sees before asking, and while it waits. */
export interface ClosingView {
  /** When it would close if asked for now, or the day already agreed. */
  closesAt: string;
  exportUntil: string;
  /** Closing during the free trial costs nothing. */
  onTrial: boolean;
  unpaidKes: number;
  /** Paid ahead for the plan, and left for messages. Neither is paid back by itself. */
  unusedCreditKes: number;
  messageMoneyKes: number;
  request: { id: string; status: 'waiting' | 'closed'; reason: string | null; requestedBy: string; requestedAt: string; closedAt: string | null } | null;
}

export interface ClosingRequestDto {
  id: string;
  tenantId: string;
  tenantName: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  status: ClosingStatus;
  reason: string | null;
  requestedBy: string;
  requestedAt: string;
  closesAt: string;
  exportUntil: string;
  endedAt: string | null;
  endedBy: string | null;
  endedNote: string | null;
}

/**
 * An ISP owner closes the account, as the Terms say: it ends with the current billing month. Asking
 * changes nothing for anybody until that day. Then the workspace can be read and downloaded but not
 * changed. Nothing here deletes data or sends anything to a router: removing a closed ISP is a
 * separate decision by NetPort (Platform, ISPs, Delete).
 */
@Injectable()
export class IspClosingService {
  private readonly logger = new Logger(IspClosingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
    private readonly invoicing: SaasInvoicingService,
    private readonly credits: MessagingCreditsService,
  ) {}

  /** The end of the free trial, or of the billing month that is running. */
  private closesAt(t: Pick<TenantRow, 'trialEndsAt' | 'createdAt'>, now: Date): Date {
    return t.trialEndsAt && t.trialEndsAt > now ? t.trialEndsAt : billingPeriods(t, now).current.end;
  }

  async view(tenantId: string, now = new Date()): Promise<ClosingView> {
    const messageMoneyKes = (await this.credits.getBalance(tenantId)).balanceKes;
    return this.db.asSystem(async (tx) => {
      const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
      if (!t) throw notFound('ISP', 'TENANT_NOT_FOUND');
      const open = await this.open(tx, tenantId);
      const [due] = await tx
        .select({ n: sql<number>`coalesce(sum(${platformInvoices.amountKes}), 0)::int` })
        .from(platformInvoices)
        .where(and(eq(platformInvoices.tenantId, tenantId), inArray(platformInvoices.status, ['open', 'overdue'])));
      const closesAt = open?.closesAt ?? this.closesAt(t, now);
      return {
        closesAt: closesAt.toISOString(),
        exportUntil: (open?.exportUntil ?? new Date(closesAt.getTime() + EXPORT_DAYS * DAY)).toISOString(),
        onTrial: !!t.trialEndsAt && t.trialEndsAt >= closesAt,
        unpaidKes: due.n,
        unusedCreditKes: await this.invoicing.creditKes(tx, tenantId),
        messageMoneyKes,
        request: open
          ? { id: open.id, status: open.status as 'waiting' | 'closed', reason: open.reason, requestedBy: open.requestedByName, requestedAt: open.createdAt.toISOString(), closedAt: open.status === 'closed' ? (open.endedAt?.toISOString() ?? null) : null }
          : null,
      };
    });
  }

  private async open(tx: Tx, tenantId: string): Promise<RequestRow | undefined> {
    const [r] = await tx
      .select()
      .from(ispClosingRequests)
      .where(and(eq(ispClosingRequests.tenantId, tenantId), inArray(ispClosingRequests.status, ['waiting', 'closed'])));
    return r;
  }

  /** Every change of a request holds the ISP's row, so asking, cancelling and the job never cross. */
  private async lock(tx: Tx, tenantId: string): Promise<TenantRow> {
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    if (!t || t.deletedAt) throw notFound('ISP', 'TENANT_NOT_FOUND');
    return t;
  }

  /** Asking twice is one request: the second answer is the first one's. */
  async request(tenantId: string, by: { id: string; name: string }, reason: string | undefined, now = new Date()): Promise<ClosingView> {
    const made = await this.db.asSystem(async (tx) => {
      const t = await this.lock(tx, tenantId);
      if (await this.open(tx, tenantId)) return null;
      const closesAt = this.closesAt(t, now);
      const [r] = await tx
        .insert(ispClosingRequests)
        .values({ tenantId, reason: reason || null, requestedById: by.id, requestedByName: by.name, closesAt, exportUntil: new Date(closesAt.getTime() + EXPORT_DAYS * DAY) })
        .returning();
      await tx.update(tenants).set({ closingAt: closesAt }).where(eq(tenants.id, tenantId));
      return { r, t };
    });
    if (made) {
      const { r, t } = made;
      await this.audit.record({ action: 'isp.closing_requested', targetType: 'tenant', targetId: t.id, tenantId: t.id, metadata: { closesAt: r.closesAt.toISOString(), reason: r.reason } });
      await this.email(
        t,
        r,
        `You asked to close ${t.name} on NetPort`,
        [
          `${by.name} asked to close ${t.name} on NetPort. It closes on ${longDate(r.closesAt)}.`,
          'Until then everything works as before, for you and your customers.',
          `After that day you can sign in, read and download your data, but not change anything. Your customers can no longer open your app or pay through NetPort. NetPort does not disconnect anybody.`,
          `You can download your data until at least ${longDate(r.exportUntil)}.`,
          `Changed your mind, or was this not you? Cancel it before ${longDate(r.closesAt)}: ${env.PUBLIC_APP_URL}/admin/billing`,
        ],
        'asked',
      );
      await this.tellTeam(t, r, `${t.name} asked to close its account`, `It closes on ${longDate(r.closesAt)}.${r.reason ? ` Reason: ${r.reason}` : ' No reason given.'}`);
    }
    return this.view(tenantId, now);
  }

  async cancel(tenantId: string, by: { name: string }, now = new Date()): Promise<ClosingView> {
    const { t, r } = await this.db.asSystem(async (tx) => {
      const t = await this.lock(tx, tenantId);
      const open = await this.open(tx, tenantId);
      if (!open) throw conflict('NOT_CLOSING', 'This account is not being closed');
      if (open.status === 'closed') throw conflict('ALREADY_CLOSED', 'This account is already closed. Write to NetPort to open it again.');
      const [r] = await tx.update(ispClosingRequests).set({ status: 'cancelled', endedAt: now, endedByName: by.name }).where(eq(ispClosingRequests.id, open.id)).returning();
      await tx.update(tenants).set({ closingAt: null }).where(eq(tenants.id, tenantId));
      return { t, r };
    });
    await this.audit.record({ action: 'isp.closing_cancelled', targetType: 'tenant', targetId: t.id, tenantId: t.id });
    await this.email(t, r, `${t.name} stays open on NetPort`, [`${by.name} cancelled the request to close ${t.name}. Nothing changes: NetPort carries on as before, with the usual monthly bill.`], 'cancelled');
    await this.tellTeam(t, r, `${t.name} stays: closing was cancelled`, 'Nothing to do.');
    return this.view(tenantId, now);
  }

  /**
   * Closes the ISPs whose day has come. Runs after the monthly bills: the last month must be counted
   * first, and a bill that could not be made holds the closing back until the next run.
   */
  async closeDue(now = new Date()): Promise<{ closed: number }> {
    const due = await this.db.asSystem((tx) =>
      tx.select({ tenantId: ispClosingRequests.tenantId }).from(ispClosingRequests).where(and(eq(ispClosingRequests.status, 'waiting'), lte(ispClosingRequests.closesAt, now))).orderBy(asc(ispClosingRequests.closesAt)).limit(50),
    );
    let closed = 0;
    for (const { tenantId } of due) {
      try {
        const done = await this.db.asSystem(async (tx) => {
          const t = await this.lock(tx, tenantId);
          const r = await this.open(tx, tenantId);
          if (!r || r.status !== 'waiting' || r.closesAt > now) return null;
          const free = !!t.trialEndsAt && t.trialEndsAt >= r.closesAt;
          const counted = free || !['trial', 'active', 'past_due'].includes(t.status) || (!!t.billedThrough && t.billedThrough >= r.closesAt);
          if (!counted) return null;
          const [row] = await tx.update(ispClosingRequests).set({ status: 'closed', endedAt: now }).where(eq(ispClosingRequests.id, r.id)).returning();
          // No erase date, ever, from here: also takes away one that an unpaid bill had set.
          await tx
            .update(tenants)
            .set({ status: 'suspended', suspendedAt: sql`coalesce(${tenants.suspendedAt}, ${now.toISOString()}::timestamptz)`, suspendedReason: 'Closed at the owner’s request.', scheduledPurgeAt: null, closedAt: now })
            .where(eq(tenants.id, tenantId));
          return { t, r: row };
        });
        if (!done) continue;
        closed++;
        await this.audit.record({ action: 'isp.closed', targetType: 'tenant', targetId: tenantId, tenantId, scope: 'platform', metadata: { closesAt: done.r.closesAt.toISOString() } });
        await this.email(
          done.t,
          done.r,
          `${done.t.name} is closed on NetPort`,
          [
            `${done.t.name} is closed, as asked on ${longDate(done.r.createdAt)}. No more monthly bills will be made. A bill that is still open stays due.`,
            `You can sign in, read and download your data until at least ${longDate(done.r.exportUntil)}: ${env.PUBLIC_APP_URL}/admin/billing`,
            'Want to come back? Answer this email.',
          ],
          'closed',
        );
        await this.tellTeam(done.t, done.r, `${done.t.name} is now closed`, `Its data is kept. Deleting it is your decision, after ${longDate(done.r.exportUntil)} and only when the law allows it.`);
      } catch (err) {
        // One ISP's problem must not hold back the others; the next run tries again.
        this.logger.error({ err, tenantId }, 'ISP could not be closed; trying again on the next run');
      }
    }
    return { closed };
  }

  /** For NetPort's team: open requests first, then the last ones that ended. */
  async list(): Promise<ClosingRequestDto[]> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ r: ispClosingRequests, t: tenants })
        .from(ispClosingRequests)
        .innerJoin(tenants, eq(tenants.id, ispClosingRequests.tenantId))
        .where(or(isNull(tenants.deletedAt), eq(ispClosingRequests.status, 'waiting')))
        .orderBy(sql`case ${ispClosingRequests.status} when 'waiting' then 0 when 'closed' then 1 else 2 end`, desc(ispClosingRequests.createdAt))
        .limit(100),
    );
    return rows.map(({ r, t }) => ({
      id: r.id,
      tenantId: t.id,
      tenantName: t.name,
      ownerName: t.ownerName,
      ownerEmail: t.ownerEmail,
      ownerPhone: t.ownerPhone,
      status: r.status,
      reason: r.reason,
      requestedBy: r.requestedByName,
      requestedAt: r.createdAt.toISOString(),
      closesAt: r.closesAt.toISOString(),
      exportUntil: r.exportUntil.toISOString(),
      endedAt: r.endedAt?.toISOString() ?? null,
      endedBy: r.endedByName,
      endedNote: r.endedNote,
    }));
  }

  /** The ISP comes back. Time it was closed is not billed; an unpaid bill pauses it again by the usual rules. */
  async reopen(id: string, by: { name: string }, note: string | undefined, now = new Date()): Promise<{ status: 'reopened' }> {
    const { t, r } = await this.db.asSystem(async (tx) => {
      const [seen] = await tx.select({ tenantId: ispClosingRequests.tenantId }).from(ispClosingRequests).where(eq(ispClosingRequests.id, id));
      if (!seen) throw notFound('Request', 'CLOSING_NOT_FOUND');
      const t = await this.lock(tx, seen.tenantId);
      const [r] = await tx.update(ispClosingRequests).set({ status: 'reopened', endedByName: by.name, endedNote: note || null }).where(and(eq(ispClosingRequests.id, id), eq(ispClosingRequests.status, 'closed'))).returning();
      if (!r) throw conflict('NOT_CLOSED', 'This account is not closed');
      const counted = billingPeriods(t, now).completed?.end ?? null;
      await tx
        .update(tenants)
        .set({
          status: t.trialEndsAt && t.trialEndsAt > now ? 'trial' : 'active',
          suspendedAt: null,
          suspendedReason: null,
          scheduledPurgeAt: null,
          closingAt: null,
          closedAt: null,
          ...(counted ? { billedThrough: sql`greatest(${tenants.billedThrough}, ${counted.toISOString()}::timestamptz)` } : {}),
        })
        .where(eq(tenants.id, t.id));
      return { t, r };
    });
    await this.audit.record({ action: 'isp.reopened', targetType: 'tenant', targetId: t.id, tenantId: t.id, scope: 'platform', metadata: { note: note ?? null } });
    await this.email(t, r, `${t.name} is open again on NetPort`, [`${t.name} is open again. You, your team and your customers can use NetPort as before: ${env.PUBLIC_APP_URL}/admin`], 'reopened');
    return { status: 'reopened' };
  }

  private async email(t: TenantRow, r: RequestRow, subject: string, paragraphs: string[], step: string): Promise<void> {
    await this.messaging
      .queueEmail({ to: t.ownerEmail, subject, text: [`Hello ${t.ownerName},`, ...paragraphs].join('\n\n') }, `isp-closing:${r.id}:${step}`, { urgent: true })
      .catch((err: Error) => this.logger.warn({ err: err.message, tenantId: t.id }, 'Closing email failed'));
  }

  private async tellTeam(t: TenantRow, r: RequestRow, subject: string, text: string): Promise<void> {
    const team = await this.db.asSystem((tx) => tx.select({ id: platformUsers.id, email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.status, 'active')));
    for (const u of team) {
      await this.messaging
        .queueEmail({ to: u.email, subject, text: `${text}\n\nOwner: ${t.ownerName}, ${t.ownerPhone}, ${t.ownerEmail}\n\nSee it: ${env.PUBLIC_APP_URL}/platform/tenants` }, `isp-closing:${r.id}:team:${u.id}:${r.status}`)
        .catch((err: Error) => this.logger.warn({ err: err.message }, 'Closing notice failed'));
    }
  }
}
