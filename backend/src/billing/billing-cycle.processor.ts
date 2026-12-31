import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNull, lt, lte, not, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import {
  customers,
  incidentAffected,
  incidents,
  invoices,
  notifications,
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
import { PauseService } from './pause.service';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** No automatic disconnections between 21:00 and 07:00 in the ISP's timezone (day/month packages only). */
const QUIET_START_HOUR = 21;
const QUIET_END_HOUR = 7;
/** Pause automatic suspensions when one run would cut off more than 20% of active subscribers. */
const BLAST_RADIUS_RATIO = 0.2;
const BLAST_RADIUS_MIN = 10;
/** Rows read at a time. Every list below is read to its end: an ISP can have any number of customers. */
const PAGE = 1_000;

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
    private readonly pauses: PauseService,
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
    const summary = { planChanges: 0, invoices: 0, autoRenewed: 0, reminders: 0, expired: 0, offersNotified: 0, pausesEnded: 0, upgradesRepriced: 0 };
    const [settings] = await this.db.withTenant(tenantId, (tx) => tx.select().from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)));
    if (!settings) return summary;
    const leadMs = settings.invoiceLeadDays * DAY;
    const graceMs = settings.graceHours * HOUR;

    const paybillCode = await this.reminders.paybillCode(tenantId);

    // Pauses whose end date has come: days added back, internet restored.
    summary.pausesEnded = await this.pauses.resumeDue(tenantId, now);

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

    // Upgrades not paid before the period ended: from now on the customer is asked for the whole price.
    const lapsedUpgrades = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ inv: invoices })
        .from(invoices)
        .innerJoin(subscriptions, eq(subscriptions.id, invoices.subscriptionId))
        .innerJoin(plans, eq(plans.id, invoices.planId))
        .where(and(eq(invoices.status, 'open'), eq(invoices.changeMode, 'upgrade_now'), lte(subscriptions.expiresAt, now), inArray(subscriptions.status, ['active', 'expired', 'suspended']), eq(plans.isActive, true), isNull(plans.deletedAt)))
        .limit(2000),
    );
    for (const { inv } of lapsedUpgrades) {
      const done = await this.db.withTenant(tenantId, async (tx) => {
        await tx.execute(sql`select id from ${customers} where ${customers.id} = ${inv.customerId} for no key update`);
        const [open] = await tx.select().from(invoices).where(and(eq(invoices.id, inv.id), eq(invoices.status, 'open')));
        return open ? this.billing.repriceLapsedUpgrade(tx, open, now) : null;
      });
      if (done) summary.upgradesRepriced++;
    }

    // 1. Renewal invoices, settled immediately when the customer has enough credit.
    const due = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(subscriptions)
        .where(
          and(
            eq(subscriptions.status, 'active'),
            eq(subscriptions.autoRenew, true),
            lt(subscriptions.expiresAt, new Date(now.getTime() + leadMs)),
            // Already invoiced: leave them out here, or they fill the list and later ones are never reached.
            sql`not exists (select 1 from ${invoices} i where i.customer_id = ${subscriptions.customerId} and i.subscription_id = ${subscriptions.id} and i.status = 'open')`,
          ),
        )
        .orderBy(asc(subscriptions.expiresAt))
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
    //    Read page by page, leaving out those already told, so it stays cheap every 15 minutes.
    for (let after = '00000000-0000-0000-0000-000000000000'; ; ) {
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
          .where(
            and(
              eq(subscriptions.status, 'active'),
              gt(subscriptions.id, after),
              gt(subscriptions.expiresAt, now),
              lt(subscriptions.expiresAt, new Date(now.getTime() + 3 * DAY)),
              // Same key as RenewalRemindersService.remind.
              sql`not exists (select 1 from ${notifications} n where n.tenant_id = ${tenantId} and n.dedupe_key = 'expiry:' || ${subscriptions.id} || ':'
                || to_char(${subscriptions.expiresAt} at time zone 'Africa/Nairobi', 'YYYY-MM-DD') || ':'
                || case when ${subscriptions.expiresAt} <= ${new Date(now.getTime() + DAY)} then '1d' else '3d' end)`,
            ),
          )
          .orderBy(asc(subscriptions.id))
          .limit(PAGE),
      );
      for (const target of expiring) {
        const left = target.sub.expiresAt!.getTime() - now.getTime();
        if (await this.reminders.remind(tenantId, target, left <= DAY ? '1d' : '3d', paybillCode)) summary.reminders++;
      }
      if (expiring.length < PAGE) break;
      after = expiring[expiring.length - 1].sub.id;
    }

    // 3. Expire and suspend after the grace period: never en masse, and day/month packages never
    //    overnight. Hourly and hotspot packages always end on time (a quiet night would be free).
    const quiet = isQuietHour(now, settings.timezone);
    const short = or(inArray(plans.validityUnit, ['minutes', 'hours']), eq(plans.kind, 'hotspot'))!;
    const isLapsed = and(
      eq(subscriptions.status, 'active'),
      lt(subscriptions.expiresAt, new Date(now.getTime() - graceMs)),
      // Never cut off someone caught in an open outage: they can't even reach the pay page (§8.2 step 5).
      sql`not exists (select 1 from ${incidentAffected} ia join ${incidents} i on i.id = ia.incident_id
        where ia.customer_id = ${subscriptions.customerId} and i.pause_suspensions and i.status <> 'resolved')`,
    );
    // Hour and hotspot packages end by the hundred on a normal day: only day/month ones are guarded.
    // Count all of them, not the page we are about to read: a big ISP with a payment outage must trip this.
    const guarded = quiet
      ? 0
      : (
          await this.db.withTenant(tenantId, (tx) =>
            tx
              .select({ n: sql<number>`count(*)::int` })
              .from(subscriptions)
              .innerJoin(plans, eq(plans.id, subscriptions.planId))
              .where(and(isLapsed, not(short))),
          )
        )[0].n;
    let paused = false;
    if (guarded > BLAST_RADIUS_MIN) {
      const [{ n: activeCount }] = await this.db.withTenant(tenantId, (tx) =>
        tx.select({ n: sql<number>`count(*)::int` }).from(subscriptions).where(eq(subscriptions.status, 'active')),
      );
      if (guarded > activeCount * BLAST_RADIUS_RATIO) {
        paused = true;
        this.logger.warn({ tenantId, lapsed: guarded, active: activeCount }, 'Suspensions paused: blast radius exceeded');
        await this.audit.record({
          action: 'access.suspensions_paused',
          targetType: 'tenant',
          targetId: tenantId,
          tenantId,
          scope: 'tenant',
          metadata: { lapsed: guarded, active: activeCount, ratio: BLAST_RADIUS_RATIO },
        });
        await this.warnOwner(tenantId, guarded, activeCount, now);
      }
    }
    const lapsed = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ sub: subscriptions })
        .from(subscriptions)
        .innerJoin(plans, eq(plans.id, subscriptions.planId))
        .where(and(isLapsed, quiet || paused ? short : undefined))
        .orderBy(asc(subscriptions.expiresAt))
        .limit(2000),
    );
    for (const { sub } of lapsed) {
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

    return this.finish(tenantId, paused ? { ...summary, paused } : summary);
  }

  /** Once a day while it lasts: otherwise nobody knows customers are online without paying. */
  private async warnOwner(tenantId: string, lapsed: number, active: number, now: Date) {
    const [t] = await this.db.withTenant(tenantId, (tx) => tx.select({ email: tenants.ownerEmail, name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)));
    if (!t) return;
    await this.messaging
      .queueEmail(
        {
          to: t.email,
          subject: `${t.name}: ${lapsed} disconnections are on hold`,
          text:
            `${lapsed} of your ${active} active customers are past their paid time, which is more than one in five. ` +
            `That usually means payments are not coming through, so NetPort has not disconnected them.\n\n` +
            `Please check Payments for M-Pesa problems. If these customers really have not paid, suspend them from the Customers page or contact NetPort support.`,
        },
        `suspensions-paused-${tenantId}-${nairobiDate(now)}`,
        { tenantId, messageClass: 'other' },
      )
      .catch((err: Error) => this.logger.warn({ tenantId, err: err.message }, 'Could not warn the ISP about paused suspensions'));
  }

  private finish<T extends { invoices: number; reminders: number; expired: number; planChanges?: number }>(tenantId: string, summary: T): T {
    if (summary.invoices || summary.reminders || summary.expired || summary.planChanges) this.logger.log({ tenantId, ...summary }, 'Billing cycle');
    return summary;
  }
}
