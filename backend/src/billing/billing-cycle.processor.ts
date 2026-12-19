import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import {
  customers,
  incidentAffected,
  incidents,
  plans,
  subscriptionChanges,
  subscriptions,
  tenantSettings,
  tenants,
} from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { OffersService } from '../marketing/offers.service';
import { AccessQueueService } from '../network/access-queue.service';
import { QUEUES, QueueService } from '../queues/queue.service';
import { PlatformLifecycleService } from '../platform/platform-lifecycle.service';
import { BillingService } from './billing.service';
import { RenewalRemindersService, nairobiDate, nairobiHuman } from './renewal-reminders.service';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** No automatic disconnections between 21:00 and 07:00 in the ISP's timezone (day/month packages only). */
const QUIET_START_HOUR = 21;
const QUIET_END_HOUR = 7;
/** Pause automatic suspensions when one run would cut off more than 20% of active subscribers. */
const BLAST_RADIUS_RATIO = 0.2;
const BLAST_RADIUS_MIN = 10;

export function isQuietHour(d: Date, timeZone = 'Africa/Nairobi'): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(d));
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}


/**
 * Runs every 15 minutes: per tenant, raise renewal invoices (auto-paid from credit when
 * possible), send 3-day / 1-day expiry reminders via message templates + channel prefs,
 * expire + suspend lapsed accounts, and notify once per conditional offer.
 */
@Injectable()
export class BillingCycleProcessor {
  private readonly logger = new Logger(BillingCycleProcessor.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly messaging: MessagingService,
    private readonly access: AccessQueueService,
    private readonly queue: QueueService,
    private readonly audit: AuditService,
    private readonly offers: OffersService,
    private readonly saasLifecycle: PlatformLifecycleService,
    private readonly reminders: RenewalRemindersService,
  ) {}

  async handle(name: string, data: Record<string, unknown>) {
    if (name === 'tick') return this.tick();
    if (name === 'tenant-cycle') return this.runTenant(String(data.tenantId));
    if (name === 'saas-lifecycle') return this.saasLifecycle.runLifecycleTick();
    return null;
  }

  async tick() {
    // ISP → NetPort SaaS lifecycle (invoices, suspend, grace, purge) every billing tick.
    const saas = await this.saasLifecycle.runLifecycleTick().catch((err) => {
      this.logger.error({ err }, 'SaaS lifecycle tick failed');
      return { error: String(err) };
    });

    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(and(inArray(tenants.status, ['trial', 'active', 'past_due']), isNull(tenants.deletedAt))),
    );
    const slot = Math.floor(Date.now() / (15 * 60_000));
    for (const t of rows) {
      await this.queue.add(QUEUES.billing, 'tenant-cycle', { tenantId: t.id }, { jobId: `cycle-${t.id}-${slot}` });
    }
    return { tenants: rows.length, saas };
  }

  /** `now` is injectable so time-dependent rules (grace, quiet hours) are testable. */
  async runTenant(tenantId: string, now = new Date()) {
    const summary = { planChanges: 0, invoices: 0, autoRenewed: 0, reminders: 0, expired: 0, offersNotified: 0 };
    const [settings] = await this.db.withTenant(tenantId, (tx) => tx.select().from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)));
    if (!settings) return summary;
    const leadMs = settings.invoiceLeadDays * DAY;
    const graceMs = settings.graceHours * HOUR;

    const paybillCode = await this.reminders.paybillCode(tenantId);

    // 0. Booked plan changes whose period has started (downgrades / same-rate switches).
    const dueChanges = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ id: subscriptionChanges.id })
        .from(subscriptionChanges)
        .where(and(eq(subscriptionChanges.status, 'scheduled'), lte(subscriptionChanges.effectiveAt, now)))
        .limit(2000),
    );
    for (const { id } of dueChanges) {
      if (await this.db.withTenant(tenantId, (tx) => this.billing.applyDueScheduledChange(tx, id, now))) summary.planChanges++;
    }

    // 1. Renewal invoices, settled immediately when the customer has enough credit.
    const due = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.status, 'active'), eq(subscriptions.autoRenew, true), lt(subscriptions.expiresAt, new Date(now.getTime() + leadMs))))
        .limit(2000),
    );
    for (const sub of due) {
      await this.db.withTenant(tenantId, async (tx) => {
        const inv = await this.billing.createRenewalInvoice(tx, sub);
        if (!inv) return;
        summary.invoices++;
        const s = await this.billing.settle(tx, tenantId, sub.customerId);
        if (s.paidInvoiceIds.includes(inv.id)) summary.autoRenewed++;
      });
    }

    // 2. Reminders 3 days and 1 day before expiry (templates + channel prefs).
    const expiring = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({
          sub: subscriptions,
          phone: customers.phone,
          fullName: customers.fullName,
          accountNumber: customers.accountNumber,
          planName: plans.name,
        })
        .from(subscriptions)
        .innerJoin(customers, eq(customers.id, subscriptions.customerId))
        .leftJoin(plans, eq(plans.id, subscriptions.planId))
        .where(and(eq(subscriptions.status, 'active'), gt(subscriptions.expiresAt, now), lt(subscriptions.expiresAt, new Date(now.getTime() + 3 * DAY))))
        .limit(5000),
    );
    for (const target of expiring) {
      const left = target.sub.expiresAt!.getTime() - now.getTime();
      if (await this.reminders.remind(tenantId, target, left <= DAY ? '1d' : '3d', paybillCode)) summary.reminders++;
    }

    // 3. Expire and suspend after the grace period: never en masse, and day/month packages never
    //    overnight. Hourly and hotspot packages always end on time (a quiet night would be free).
    const quiet = isQuietHour(now, settings.timezone);
    const lapsed = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ sub: subscriptions })
        .from(subscriptions)
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(
          and(
            eq(subscriptions.status, 'active'),
            lt(subscriptions.expiresAt, new Date(now.getTime() - graceMs)),
            quiet ? or(inArray(plans.validityUnit, ['minutes', 'hours']), eq(plans.kind, 'hotspot')) : undefined,
            // Never cut off someone caught in an open outage: they can't even reach the pay page (§8.2 step 5).
            sql`not exists (select 1 from ${incidentAffected} ia join ${incidents} i on i.id = ia.incident_id
              where ia.customer_id = ${subscriptions.customerId} and i.pause_suspensions and i.status <> 'resolved')`,
          ),
        )
        .limit(2000)
        .then((rows) => rows.map((r) => r.sub)),
    );
    if (lapsed.length > BLAST_RADIUS_MIN) {
      const [{ n: activeCount }] = await this.db.withTenant(tenantId, (tx) =>
        tx.select({ n: sql<number>`count(*)::int` }).from(subscriptions).where(eq(subscriptions.status, 'active')),
      );
      if (lapsed.length > activeCount * BLAST_RADIUS_RATIO) {
        this.logger.warn({ tenantId, lapsed: lapsed.length, active: activeCount }, 'Suspensions paused: blast radius exceeded');
        await this.audit.record({
          action: 'access.suspensions_paused',
          targetType: 'tenant',
          targetId: tenantId,
          tenantId,
          scope: 'tenant',
          metadata: { lapsed: lapsed.length, active: activeCount, ratio: BLAST_RADIUS_RATIO },
        });
        return this.finish(tenantId, { ...summary, paused: true });
      }
    }
    for (const sub of lapsed) {
      const changed = await this.db.withTenant(tenantId, async (tx) => {
        const [u] = await tx
          .update(subscriptions)
          .set({ status: 'expired' })
          .where(and(eq(subscriptions.id, sub.id), eq(subscriptions.status, 'active'), sql`date_trunc('milliseconds', ${subscriptions.expiresAt}) = ${sub.expiresAt}`))
          .returning({ id: subscriptions.id });
        if (!u) return false;
        await tx.update(customers).set({ status: 'expired' }).where(and(eq(customers.id, sub.customerId), eq(customers.status, 'active')));
        await this.access.queueCustomerAccess(tx, tenantId, sub.customerId, 'suspend', `exp:${sub.id}:${sub.expiresAt!.getTime()}`, { type: 'system' });
        return true;
      });
      if (!changed) continue;
      summary.expired++;
      const [c] = await this.db.withTenant(tenantId, (tx) =>
        tx.select({ phone: customers.phone, fullName: customers.fullName, accountNumber: customers.accountNumber }).from(customers).where(eq(customers.id, sub.customerId)),
      );
      await this.messaging.notifyTemplated({
        tenantId,
        customerId: sub.customerId,
        eventKey: 'service_suspended',
        vars: {
          name: c?.fullName?.split(/\s+/)[0] ?? 'there',
          plan: 'your plan',
          amount: '0',
          account: c?.accountNumber ?? '',
          paybill: paybillCode,
          due_date: nairobiHuman(sub.expiresAt!),
        },
        href: '/app/subscription',
        dedupeKey: `expired:${sub.id}:${nairobiDate(sub.expiresAt!)}`,
        smsTo: c?.phone ?? null,
      });
    }

    summary.offersNotified = await this.offers.notifyEligible(tenantId).catch((err) => {
      this.logger.error({ err, tenantId }, 'Offer notify failed');
      return 0;
    });

    return this.finish(tenantId, summary);
  }

  private finish<T extends { invoices: number; reminders: number; expired: number; planChanges?: number }>(tenantId: string, summary: T): T {
    if (summary.invoices || summary.reminders || summary.expired || summary.planChanges) this.logger.log({ tenantId, ...summary }, 'Billing cycle');
    return summary;
  }
}
