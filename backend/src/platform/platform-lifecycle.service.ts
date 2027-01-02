import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { AuditService, type AuditEntry } from '../audit/audit.service';
import { notHeld } from '../common/legal-hold';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  platformInvoices,
  platformPayments,
  platformPlans,
  tenants,
  type TenantPlanTier,
  type TenantStatus,
} from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { PlatformReceivingService } from './platform-receiving.service';
import { billingPeriods } from './saas-billing.rules';
import { IspClosingService } from './isp-closing.service';
import { SaasInvoicingService } from './saas-invoicing.service';

const DAY = 86_400_000;
const longDate = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'long', year: 'numeric' });
const PLAN_RANK: Record<TenantPlanTier, number> = { starter: 0, growth: 1, scale: 2, enterprise: 3 };

/** The day an ISP's data goes. None while erasing is paused, so no page or message promises one. */
export const eraseDate = (d: Date | null) => (env.TENANT_ERASURE_ENABLED ? d : null);

export function addMonthsUtc(from: Date, months = 1): Date {
  const d = new Date(from.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

/**
 * SaaS subscription lifecycle for ISP tenants (not end-subscriber billing).
 * Status path: active → past_due → suspended → purge_scheduled → erased.
 */
@Injectable()
export class PlatformLifecycleService {
  private readonly logger = new Logger(PlatformLifecycleService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly receiving: PlatformReceivingService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly invoicing: SaasInvoicingService,
    private readonly closing: IspClosingService,
  ) {}

  /**
   * Extend paid-through date, activate tenant, clear purge. Runs inside the payment's own
   * transaction, so a payment is never recorded without what it paid for. Returns the audit entry
   * for the caller to write after the commit.
   */
  async activateOnSaasPayment(tx: Tx, tenantId: string, opts: { planTier?: TenantPlanTier; periodMonths?: number } = {}): Promise<AuditEntry | null> {
    const months = opts.periodMonths ?? 1;
    const now = new Date();
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    // A late payment from a deleted ISP is still recorded, but must not cancel its erase date.
    // One from an ISP that closed its account pays its last bill and does not open it again.
    if (!t || t.deletedAt || t.closedAt) return null;

    const base =
      t.billingPeriodEnd && t.billingPeriodEnd.getTime() > now.getTime() ? t.billingPeriodEnd : now;
    const billingPeriodEnd = addMonthsUtc(base, months);

    let planTier = opts.planTier ?? t.planTier;
    if (t.pendingPlanTier && PLAN_RANK[t.pendingPlanTier] < PLAN_RANK[t.planTier]) {
      // Apply deferred downgrade on successful pay / period rollover.
      planTier = t.pendingPlanTier;
    }

    await tx
      .update(tenants)
      .set({
        status: 'active',
        planTier,
        pendingPlanTier: null,
        billingPeriodEnd,
        suspendedReason: null,
        suspendedAt: null,
        scheduledPurgeAt: null,
      })
      .where(eq(tenants.id, tenantId));

    return {
      action: 'saas.activated',
      targetType: 'tenant',
      targetId: tenantId,
      tenantId,
      scope: 'platform',
      metadata: { planTier, billingPeriodEnd: billingPeriodEnd.toISOString() },
    };
  }

  /**
   * An ISP chose a plan and paid its first month in advance. The plan applies now (its limits
   * replace the trial's); bills start after the free trial, and the advance comes off them.
   * Same transaction and audit rules as `activateOnSaasPayment`.
   */
  async startPlan(tx: Tx, tenantId: string, planTier: TenantPlanTier): Promise<AuditEntry | null> {
    const now = new Date();
    const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
    if (!t || t.deletedAt || t.closedAt) return null;
    const from = t.trialEndsAt && t.trialEndsAt > now ? t.trialEndsAt : now;
    const billingPeriodEnd = addMonthsUtc(from, 1);
    await tx
      .update(tenants)
      .set({ status: 'active', planTier, pendingPlanTier: null, billingPeriodEnd, suspendedReason: null, suspendedAt: null, scheduledPurgeAt: null })
      .where(eq(tenants.id, tenantId));
    return {
      action: 'saas.plan_started',
      targetType: 'tenant',
      targetId: tenantId,
      tenantId,
      scope: 'platform',
      metadata: { planTier, billingPeriodEnd: billingPeriodEnd.toISOString() },
    };
  }

  /** Upgrade immediate / downgrade at billingPeriodEnd. */
  async changePlan(tenantId: string, next: TenantPlanTier) {
    const [t] = await this.db.asSystem((tx) => tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1));
    if (!t) return { applied: false as const, reason: 'not_found' };
    const [plan] = await this.db.asSystem((tx) =>
      tx.select().from(platformPlans).where(and(eq(platformPlans.id, next), eq(platformPlans.isActive, true))).limit(1),
    );
    if (!plan) return { applied: false as const, reason: 'plan_inactive' };

    const upgrading = PLAN_RANK[next] >= PLAN_RANK[t.planTier];
    if (upgrading || next === t.planTier) {
      await this.db.asSystem((tx) =>
        tx.update(tenants).set({ planTier: next, pendingPlanTier: null }).where(eq(tenants.id, tenantId)),
      );
      return { applied: true as const, mode: 'immediate' as const, planTier: next };
    }
    await this.db.asSystem((tx) =>
      tx.update(tenants).set({ pendingPlanTier: next }).where(eq(tenants.id, tenantId)),
    );
    return {
      applied: true as const,
      mode: 'deferred' as const,
      planTier: t.planTier,
      pendingPlanTier: next,
      appliesAt: t.billingPeriodEnd?.toISOString() ?? null,
    };
  }

  /** Apply deferred downgrades whose period has ended. */
  async applyDeferredPlanChanges(now = new Date()) {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(tenants)
        .where(
          and(
            isNotNull(tenants.pendingPlanTier),
            isNotNull(tenants.billingPeriodEnd),
            lte(tenants.billingPeriodEnd, now),
            isNull(tenants.deletedAt),
          ),
        ),
    );
    let applied = 0;
    for (const t of rows) {
      if (!t.pendingPlanTier) continue;
      await this.db.asSystem((tx) =>
        tx
          .update(tenants)
          .set({ planTier: t.pendingPlanTier!, pendingPlanTier: null })
          .where(eq(tenants.id, t.id)),
      );
      applied++;
    }
    return { applied };
  }

  /** The free trial is over: the service carries on by itself and the first bill comes a month later. Not for an ISP that asked to stop. */
  async endTrials(now = new Date()) {
    const ended = await this.db.asSystem((tx) =>
      tx
        .update(tenants)
        .set({ status: 'active' })
        .where(and(eq(tenants.status, 'trial'), lte(tenants.trialEndsAt, now), isNull(tenants.deletedAt), isNull(tenants.closingAt)))
        .returning(),
    );
    for (const t of ended) {
      if (t.demoSince) continue;
      const firstBill = longDate(billingPeriods(t, now).current.end);
      await this.audit.record({ action: 'saas.trial_ended', targetType: 'tenant', targetId: t.id, tenantId: t.id, scope: 'platform', metadata: { firstBill } });
      await this.messaging
        .queueEmail(
          {
            to: t.ownerEmail,
            subject: `${t.name} carries on with NetPort: nothing to pay today`,
            text: `Hello ${t.ownerName},\n\nYour free trial has ended and everything keeps working. There is nothing to pay today.\n\nYour next bill comes on ${firstBill}, for the month you will have used by then.\n\nSee your price and this month so far: ${env.PUBLIC_APP_URL}/admin/billing`,
          },
          `saas-trial-ended:${t.id}`,
        )
        .catch((err) => this.logger.warn({ err, tenantId: t.id }, 'Trial-ended email failed'));
    }
    return { ended: ended.length };
  }

  async markOverdueInvoices(now = new Date()) {
    const overdue = await this.db.asSystem((tx) =>
      tx
        .update(platformInvoices)
        .set({ status: 'overdue' })
        .where(and(eq(platformInvoices.status, 'open'), lt(platformInvoices.dueAt, now)))
        .returning({ tenantId: platformInvoices.tenantId, id: platformInvoices.id, number: platformInvoices.number }),
    );
    const ids = [...new Set(overdue.map((o) => o.tenantId))];
    if (ids.length) {
      await this.db.asSystem((tx) =>
        tx
          .update(tenants)
          .set({ status: 'past_due' })
          .where(and(inArray(tenants.id, ids), eq(tenants.status, 'active'), isNull(tenants.deletedAt))),
      );
    }
    return { overdue: overdue.length, tenantsPastDue: ids.length };
  }

  async suspendOverdueTenants(now = new Date()) {
    const settings = await this.receiving.ensureRow();
    const suspendAfterMs = settings.suspendAfterDays * DAY;
    const graceDays = settings.suspensionGraceDays;
    const cutoff = new Date(now.getTime() - suspendAfterMs);

    const candidates = await this.db.asSystem((tx) =>
      tx
        .selectDistinct({ id: tenants.id, ownerEmail: tenants.ownerEmail, ownerName: tenants.ownerName, name: tenants.name })
        .from(tenants)
        .innerJoin(platformInvoices, eq(platformInvoices.tenantId, tenants.id))
        .where(
          and(
            inArray(tenants.status, ['past_due', 'active']),
            isNull(tenants.deletedAt),
            eq(platformInvoices.status, 'overdue'),
            lt(platformInvoices.dueAt, cutoff),
          ),
        ),
    );

    const suspended: string[] = [];
    for (const t of candidates) {
      const scheduledPurgeAt = new Date(now.getTime() + graceDays * DAY);
      await this.db.asSystem((tx) =>
        tx
          .update(tenants)
          .set({
            status: 'suspended',
            suspendedAt: now,
            scheduledPurgeAt,
            suspendedReason: 'Your NetPort bill was not paid.',
          })
          .where(and(eq(tenants.id, t.id), inArray(tenants.status, ['past_due', 'active']))),
      );
      suspended.push(t.id);
      await this.audit.record({
        action: 'saas.suspended',
        targetType: 'tenant',
        targetId: t.id,
        tenantId: t.id,
        scope: 'platform',
        metadata: { graceDays, scheduledPurgeAt: scheduledPurgeAt.toISOString() },
      });
      await this.messaging
        .queueEmail(
          {
            to: t.ownerEmail,
            subject: `Action required: ${t.name} NetPort workspace suspended`,
            text: [
              `Hello ${t.ownerName},`,
              '',
              `${t.name} on NetPort is paused because its bill was not paid.`,
              'Your team can only open Billing, and the customer portal is closed.',
              'Paying the bill brings everything back at once.',
              ...(env.TENANT_ERASURE_ENABLED ? [`If it is not paid by ${longDate(scheduledPurgeAt)}, the workspace and its data are permanently deleted.`] : []),
              '',
              `Pay now: ${env.PUBLIC_APP_URL}/admin/billing`,
            ].join('\n'),
          },
          `saas-suspend:${t.id}:${scheduledPurgeAt.toISOString().slice(0, 10)}`,
          { urgent: true },
        )
        .catch((err) => this.logger.warn({ err, tenantId: t.id }, 'Suspend email failed'));
    }
    return { suspended: suspended.length, graceDays };
  }

  /** Deleting can't be undone, so the ISP is told a week before and again the day before. */
  async warnBeforePurge(now = new Date()) {
    if (!env.TENANT_ERASURE_ENABLED) return { warned: 0 };
    const rows = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(tenants)
        .where(and(eq(tenants.status, 'suspended'), lte(tenants.scheduledPurgeAt, new Date(now.getTime() + 7 * DAY)), gt(tenants.scheduledPurgeAt, now), isNull(tenants.deletedAt))),
    );
    for (const t of rows) {
      const on = t.scheduledPurgeAt!;
      const last = on.getTime() - now.getTime() <= DAY;
      await this.messaging
        .queueEmail(
          {
            to: t.ownerEmail,
            subject: `${last ? 'Last notice' : 'One week left'}: ${t.name}'s NetPort data will be deleted on ${longDate(on)}`,
            text: `Hello ${t.ownerName},\n\n${t.name} is paused because its NetPort bill is not paid. On ${longDate(on)} its customers, payments and settings will be permanently deleted. This can't be undone.\n\nPaying the bill stops this and brings everything back: ${env.PUBLIC_APP_URL}/admin/billing`,
          },
          `saas-purge-warning:${t.id}:${on.toISOString().slice(0, 10)}:${last ? 'day' : 'week'}`,
          { urgent: true },
        )
        .catch((err) => this.logger.warn({ err, tenantId: t.id }, 'Deletion warning failed'));
    }
    return { warned: rows.length };
  }

  /** Move suspended past grace start into purge_scheduled (idempotent marker before hard delete). */
  async markPurgeScheduled(now = new Date()) {
    if (!env.TENANT_ERASURE_ENABLED) return { marked: 0 };
    const rows = await this.db.asSystem((tx) =>
      tx
        .update(tenants)
        .set({ status: 'purge_scheduled' })
        .where(
          and(
            eq(tenants.status, 'suspended'),
            isNotNull(tenants.scheduledPurgeAt),
            lte(tenants.scheduledPurgeAt, now),
            isNull(tenants.deletedAt),
          ),
        )
        .returning({ id: tenants.id, ownerEmail: tenants.ownerEmail, ownerName: tenants.ownerName, name: tenants.name }),
    );
    for (const t of rows) {
      await this.audit.record({
        action: 'saas.purge_scheduled',
        targetType: 'tenant',
        targetId: t.id,
        tenantId: t.id,
        scope: 'platform',
      });
      await this.messaging
        .queueEmail(
          {
            to: t.ownerEmail,
            subject: `Final notice: ${t.name} data purge starting`,
            text: `Hello ${t.ownerName},\n\nGrace has ended for ${t.name}. NetPort will permanently delete workspace data shortly unless payment clears first.\n\n${env.PUBLIC_APP_URL}/admin/billing`,
          },
          `saas-purge-notice:${t.id}`,
          { urgent: true },
        )
        .catch(() => undefined);
    }
    return { marked: rows.length };
  }

  /**
   * Erases ISPs whose date has come: unpaid ones, and ones the owner deleted 30 days ago.
   * Irreversible. One that fails keeps its date, so the next run tries again.
   */
  async purgeDueTenants(now = new Date()): Promise<{ purged: number; ids: string[] }> {
    if (!env.TENANT_ERASURE_ENABLED) return { purged: 0, ids: [] };
    const due = await this.db.asSystem((tx) =>
      tx.select({ id: tenants.id, name: tenants.name, slug: tenants.slug }).from(tenants).where(this.eraseDue(now)).orderBy(asc(tenants.scheduledPurgeAt)).limit(20),
    );

    const purged: string[] = [];
    for (const t of due) {
      try {
        const erased = await this.erase(t.id, now);
        if (!erased) continue; // Paid or restored a moment ago.
        purged.push(t.id);
        await this.audit.record({
          action: 'saas.purged',
          targetType: 'tenant',
          targetId: t.id,
          scope: 'platform',
          metadata: { name: t.name, slug: t.slug, ...erased },
        });
        this.logger.warn({ tenantId: t.id, slug: t.slug, ...erased }, 'ISP erased');
      } catch (err) {
        this.logger.error({ err, tenantId: t.id }, 'ISP could not be erased; trying again on the next run');
      }
    }
    return { purged: purged.length, ids: purged };
  }

  private eraseDue(now: Date) {
    return and(
      isNull(tenants.erasedAt),
      // A dispute about the ISP, or about any one of its customers, keeps everything.
      notHeld(sql`${tenants.id}`, 'any'),
      isNotNull(tenants.scheduledPurgeAt),
      lte(tenants.scheduledPurgeAt, now),
      or(isNotNull(tenants.deletedAt), inArray(tenants.status, ['purge_scheduled', 'suspended'])),
    );
  }

  /**
   * Deletes the ISP row, which takes all of its data with it (foreign keys cascade). NetPort's own
   * invoices and the payments received for them must be kept for tax: they move to a stand-in row
   * that holds only the company name.
   */
  private erase(tenantId: string, now: Date): Promise<{ invoicesKept: number; paymentsKept: number } | null> {
    return this.db.asMaintenance(async (tx) => {
      const [t] = await tx.select().from(tenants).where(and(eq(tenants.id, tenantId), this.eraseDue(now))).for('update');
      if (!t) return null;

      const ours = and(eq(platformInvoices.tenantId, t.id), ne(platformInvoices.status, 'draft'));
      const received = and(eq(platformPayments.tenantId, t.id), eq(platformPayments.status, 'success'));
      const [[inv], [pay]] = [await tx.select({ n: count() }).from(platformInvoices).where(ours), await tx.select({ n: count() }).from(platformPayments).where(received)];
      if (inv.n + pay.n > 0) {
        const id = randomUUID();
        await tx.insert(tenants).values({
          id,
          slug: `erased-${id}`,
          name: t.name,
          status: 'cancelled',
          planTier: t.planTier,
          country: t.country,
          ownerName: '',
          ownerEmail: '',
          ownerPhone: '',
          deletedAt: t.deletedAt ?? now,
          erasedAt: now,
          createdAt: t.createdAt,
          updatedAt: t.deletedAt ?? now,
        });
        await tx.update(platformInvoices).set({ tenantId: id }).where(ours);
        // The receipt number and amount prove the payment; who paid from which phone is not needed.
        await tx.update(platformPayments).set({ tenantId: id, phone: null, raw: null, submittedByStaffId: null }).where(received);
      }
      // Money records are refused by the database unless this transaction names the ISP being erased.
      await tx.execute(sql`select set_config('app.erase_isp', ${t.id}, true)`);
      await tx.delete(tenants).where(eq(tenants.id, t.id));
      return { invoicesKept: inv.n, paymentsKept: pay.n };
    });
  }

  async extendGrace(tenantId: string, extraDays: number) {
    const [t] = await this.db.asSystem((tx) => tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1));
    if (!t?.scheduledPurgeAt) return null;
    const scheduledPurgeAt = new Date(t.scheduledPurgeAt.getTime() + extraDays * DAY);
    const status: TenantStatus =
      t.status === 'purge_scheduled' || t.status === 'suspended' ? 'suspended' : t.status;
    await this.db.asSystem((tx) =>
      tx
        .update(tenants)
        .set({ scheduledPurgeAt, status, suspendedReason: t.suspendedReason ?? 'Grace extended by platform' })
        .where(eq(tenants.id, tenantId)),
    );
    return { scheduledPurgeAt: scheduledPurgeAt.toISOString(), status };
  }

  async cancelPurge(tenantId: string) {
    await this.db.asSystem((tx) =>
      tx
        .update(tenants)
        .set({ scheduledPurgeAt: null, status: 'suspended' })
        .where(and(eq(tenants.id, tenantId), inArray(tenants.status, ['suspended', 'purge_scheduled']))),
    );
  }

  /** Nightly/hourly automation entrypoint. */
  async runLifecycleTick(now = new Date()) {
    const deferred = await this.applyDeferredPlanChanges(now);
    const trials = await this.endTrials(now);
    const overdue = await this.markOverdueInvoices(now);
    const suspended = await this.suspendOverdueTenants(now);
    await this.warnBeforePurge(now);
    const purgeMarked = await this.markPurgeScheduled(now);
    const purged = await this.purgeDueTenants(now);
    const run = await this.invoicing.generateMonthly({ automatic: true, now });
    const reminders = await this.invoicing.remindUnpaid(now);
    const closing = await this.closing.closeDue(now);
    const invoices = { created: run.created.length };
    return { deferred, trials, overdue, reminders, suspended, purgeMarked, purged, invoices, closing, at: now.toISOString() };
  }
}
