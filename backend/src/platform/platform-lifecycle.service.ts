import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import {
  platformInvoices,
  platformPlans,
  tenants,
  type TenantPlanTier,
  type TenantStatus,
} from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { SessionService } from '../auth/session.service';
import { PlatformReceivingService } from './platform-receiving.service';
import { SaasInvoicingService } from './saas-invoicing.service';

const DAY = 86_400_000;
const PLAN_RANK: Record<TenantPlanTier, number> = { starter: 0, growth: 1, scale: 2, enterprise: 3 };

export function addMonthsUtc(from: Date, months = 1): Date {
  const d = new Date(from.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

/**
 * SaaS subscription lifecycle for ISP tenants (not end-subscriber billing).
 * Status path: active → past_due → suspended → purge_scheduled → cancelled (purged).
 */
@Injectable()
export class PlatformLifecycleService {
  private readonly logger = new Logger(PlatformLifecycleService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly receiving: PlatformReceivingService,
    private readonly messaging: MessagingService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly invoicing: SaasInvoicingService,
  ) {}

  /** Extend paid-through date, activate tenant, clear purge. Called on SaaS invoice payment. */
  async activateOnSaasPayment(tenantId: string, opts: { planTier?: TenantPlanTier; periodMonths?: number } = {}) {
    const months = opts.periodMonths ?? 1;
    const now = new Date();
    const [t] = await this.db.asSystem((tx) => tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1));
    if (!t) return;

    const base =
      t.billingPeriodEnd && t.billingPeriodEnd.getTime() > now.getTime() ? t.billingPeriodEnd : now;
    const billingPeriodEnd = addMonthsUtc(base, months);

    let planTier = opts.planTier ?? t.planTier;
    if (t.pendingPlanTier && PLAN_RANK[t.pendingPlanTier] < PLAN_RANK[t.planTier]) {
      // Apply deferred downgrade on successful pay / period rollover.
      planTier = t.pendingPlanTier;
    }

    await this.db.asSystem((tx) =>
      tx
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
        .where(eq(tenants.id, tenantId)),
    );

    await this.audit.record({
      action: 'saas.activated',
      targetType: 'tenant',
      targetId: tenantId,
      tenantId,
      scope: 'platform',
      metadata: { planTier, billingPeriodEnd: billingPeriodEnd.toISOString() },
    });
  }

  /**
   * An ISP chose a plan and paid its first month in advance. The plan applies now (its limits
   * replace the trial's); bills start after the free trial, and the advance comes off them.
   */
  async startPlan(tenantId: string, planTier: TenantPlanTier) {
    const now = new Date();
    const [t] = await this.db.asSystem((tx) => tx.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1));
    if (!t) return;
    const from = t.trialEndsAt && t.trialEndsAt > now ? t.trialEndsAt : now;
    const billingPeriodEnd = addMonthsUtc(from, 1);
    await this.db.asSystem((tx) =>
      tx
        .update(tenants)
        .set({ status: 'active', planTier, pendingPlanTier: null, billingPeriodEnd, suspendedReason: null, suspendedAt: null, scheduledPurgeAt: null })
        .where(eq(tenants.id, tenantId)),
    );
    await this.audit.record({
      action: 'saas.plan_started',
      targetType: 'tenant',
      targetId: tenantId,
      tenantId,
      scope: 'platform',
      metadata: { planTier, billingPeriodEnd: billingPeriodEnd.toISOString() },
    });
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
            suspendedReason: `SaaS invoice overdue — ${graceDays}-day grace before data purge`,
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
              `Your NetPort workspace (${t.name}) is suspended for unpaid SaaS fees.`,
              `Staff admin (except Billing) and the subscriber portal are locked.`,
              `You have ${graceDays} days to pay before your data is permanently deleted.`,
              `Purge date: ${scheduledPurgeAt.toISOString()}`,
              '',
              `Pay now: ${env.PUBLIC_APP_URL}/admin/billing`,
            ].join('\n'),
          },
          `saas-suspend:${t.id}:${scheduledPurgeAt.toISOString().slice(0, 10)}`,
        )
        .catch((err) => this.logger.warn({ err, tenantId: t.id }, 'Suspend email failed'));
    }
    return { suspended: suspended.length, graceDays };
  }

  /** Move suspended past grace start into purge_scheduled (idempotent marker before hard delete). */
  async markPurgeScheduled(now = new Date()) {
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
        )
        .catch(() => undefined);
    }
    return { marked: rows.length };
  }

  /**
   * Hard-delete tenant rows (cascades). Runs as system (RLS bypass).
   * Irreversible — only after scheduledPurgeAt and status purge_scheduled/suspended.
   */
  async purgeDueTenants(now = new Date()) {
    const due = await this.db.asSystem((tx) =>
      tx
        .select({ id: tenants.id, name: tenants.name, slug: tenants.slug })
        .from(tenants)
        .where(
          and(
            inArray(tenants.status, ['purge_scheduled', 'suspended']),
            isNotNull(tenants.scheduledPurgeAt),
            lte(tenants.scheduledPurgeAt, now),
            isNull(tenants.deletedAt),
          ),
        )
        .limit(20),
    );

    const purged: string[] = [];
    for (const t of due) {
      // Revoke sessions before cascade delete.
      const staff = await this.db.asSystem((tx) =>
        tx.execute(sql`select id from staff_users where tenant_id = ${t.id}`),
      );
      for (const row of staff.rows as { id: string }[]) {
        await this.sessions.revokeAllFor('staff', row.id, 'tenant_purged').catch(() => undefined);
      }
      const customers = await this.db.asSystem((tx) =>
        tx.execute(sql`select id from customers where tenant_id = ${t.id} and deleted_at is null`),
      );
      for (const row of customers.rows as { id: string }[]) {
        await this.sessions.revokeAllFor('subscriber', row.id, 'tenant_purged').catch(() => undefined);
      }

      try {
        // Hard-delete: FK cascades remove tenant-scoped rows (RLS bypass via asSystem).
        await this.db.asMaintenance((tx) => tx.delete(tenants).where(eq(tenants.id, t.id)));
      } catch (err) {
        this.logger.error({ err, tenantId: t.id }, 'Hard purge failed — soft-deleting instead');
        await this.db.asSystem((tx) =>
          tx
            .update(tenants)
            .set({ status: 'cancelled', deletedAt: now, suspendedReason: 'Purged after SaaS grace expired (soft)' })
            .where(eq(tenants.id, t.id)),
        );
      }

      purged.push(t.id);
      await this.audit.record({
        action: 'saas.purged',
        targetType: 'tenant',
        targetId: t.id,
        scope: 'platform',
        metadata: { name: t.name, slug: t.slug },
      });
      this.logger.warn({ tenantId: t.id, slug: t.slug }, 'Tenant purged after SaaS grace');
    }
    return { purged: purged.length, ids: purged };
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
  async runLifecycleTick() {
    const now = new Date();
    const deferred = await this.applyDeferredPlanChanges(now);
    const overdue = await this.markOverdueInvoices(now);
    const suspended = await this.suspendOverdueTenants(now);
    const purgeMarked = await this.markPurgeScheduled(now);
    const purged = await this.purgeDueTenants(now);
    const run = await this.invoicing.generateMonthly({ automatic: true, now });
    const invoices = { created: run.created.length, label: run.label };
    return { deferred, overdue, suspended, purgeMarked, purged, invoices, at: now.toISOString() };
  }
}
