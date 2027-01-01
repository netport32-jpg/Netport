import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, lte, not, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import {
  customers,
  incidentAffected,
  incidents,
  invoices,
  plans,
  subscriptionChanges,
  subscriptions,
  tenantSettings,
  tenants,
} from '../database/schema';
import { inQuietHours } from '../common/quiet-hours';
import { MessagingService } from '../messaging/messaging.service';
import { OffersService } from '../marketing/offers.service';
import { AccessQueueService } from '../network/access-queue.service';
import { QUEUES, QueueService } from '../queues/queue.service';
import { PlatformLifecycleService } from '../platform/platform-lifecycle.service';
import { BillingService } from './billing.service';
import { RenewalRemindersService, nairobiDate, nairobiHuman, reminderPrefs } from './renewal-reminders.service';
import { PauseService } from './pause.service';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** No automatic disconnections between 21:00 and 07:00 in the ISP's timezone (day/month packages only). */
const NO_CUT_OFF = { from: 21, to: 7 };
/** Pause automatic suspensions when one run would cut off more than 20% of active subscribers. */
const BLAST_RADIUS_RATIO = 0.2;
const BLAST_RADIUS_MIN = 10;

export function isQuietHour(d: Date, timeZone = 'Africa/Nairobi'): boolean {
  return inQuietHours(d, timeZone, NO_CUT_OFF);
}

/**
 * Runs every 15 minutes: per tenant, raise renewal invoices (auto-paid from credit when
 * possible), send payment reminders on the days the ISP chose (never in its quiet hours),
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
        .where(and(eq(invoices.status, 'open'), inArray(invoices.changeMode, ['upgrade_now', 'restart_now']), lte(subscriptions.expiresAt, now), inArray(subscriptions.status, ['active', 'expired', 'suspended']), eq(plans.isActive, true), isNull(plans.deletedAt)))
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

    // 2. Payment reminders on the days the ISP chose. Nothing is planned ahead: what is due is worked
    //    out from the customers as they are now, so what waited for the quiet hours or an outage to
    //    end, or for a restart, goes only to those it still applies to.
    const prefs = reminderPrefs(settings);
    const hushed = prefs.quiet && inQuietHours(now, settings.timezone, { from: prefs.quietFrom, to: prefs.quietTo });
    if (!hushed) summary.reminders = await this.reminders.sendDue(tenantId, { prefs, timezone: settings.timezone, paybill: paybillCode, now });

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

    // Offers are looked up again on every run: those of the night go out when the quiet hours end.
    if (!hushed) summary.offersNotified = await this.offers.notifyEligible(tenantId).catch((err) => {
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
