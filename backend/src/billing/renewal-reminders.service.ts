import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, sql, type SQL } from 'drizzle-orm';
import { inQuietHours, quietHoursEnd } from '../common/quiet-hours';
import { DatabaseService } from '../database/database.service';
import {
  customers,
  DEFAULT_NOTIFICATION_PREFS,
  DEFAULT_REMINDER_PREFS,
  incidentAffected,
  incidents,
  messageTemplates,
  notifications,
  plans,
  subscriptions,
  tenantCollectionAccounts,
  tenantSettings,
  type ReminderPrefs,
} from '../database/schema';
import { estimateSmsSegments } from '../messaging/sms-segments';
import { MessagingService } from '../messaging/messaging.service';
import { TemplatesService, type TemplateVars } from '../messaging/templates.service';
import { BillingService } from './billing.service';

/** Every reminder there is, by days left: 0 is the same day, below zero is after the end. */
const REMINDERS = [
  { days: 7, window: '7d', event: 'renewal_reminder_7d' },
  { days: 5, window: '5d', event: 'renewal_reminder_5d' },
  { days: 3, window: '3d', event: 'renewal_reminder_3d' },
  { days: 2, window: '2d', event: 'renewal_reminder_2d' },
  { days: 1, window: '1d', event: 'renewal_reminder_1d' },
  { days: 0, window: '0d', event: 'expiry_today' },
  { days: -1, window: 'after1d', event: 'expiry_1d_ago' },
  { days: -3, window: 'after3d', event: 'expiry_3d_ago' },
] as const;
export type ReminderWindow = (typeof REMINDERS)[number]['window'];
export const REMINDER_DAYS_BEFORE = [7, 5, 3, 2, 1, 0] as const;
export const REMINDER_DAYS_AFTER = [1, 3] as const;

const DAY = 24 * 3_600_000;
/** Two reminders about the same end are at least this far apart, also just after the ISP changed the days. */
const APART_HOURS = 12;
/** A reminder after the end is still sent this many days late (an outage, a stopped server), not later. */
const LATE_DAYS = 2;
/** Rows read at a time. The list is read to its end: an ISP can have any number of customers. */
const PAGE = 1_000;
/** How many of the planned reminders are checked for money still to pay before the rest is estimated. */
const PLAN_SAMPLE = 100;

export const reminderPrefs = (s?: { reminderPrefs: Partial<ReminderPrefs> | null } | null): ReminderPrefs => ({ ...DEFAULT_REMINDER_PREFS, ...(s?.reminderPrefs ?? {}) });

/** Until the ISP changes the days, only customers with an open bill are reminded, as it always was. */
const unchanged = (p: ReminderPrefs) => p.after.length === 0 && p.before.length === 2 && p.before.includes(3) && p.before.includes(1);

/** Somebody without internet through no fault of theirs is not asked for money. */
const inOutage = sql`exists (select 1 from ${incidentAffected} ia join ${incidents} i on i.id = ia.incident_id
  where ia.customer_id = ${subscriptions.customerId} and i.customer_impact and i.status <> 'resolved')`;
/** Deleted customers, and those only staff can switch on again: paying would change nothing for them. */
const remindable = and(isNull(customers.deletedAt), sql`not (${customers.status} = 'suspended' and coalesce(${customers.suspensionReason}, '') in ('abuse', 'other'))`)!;

export interface ReminderTarget {
  sub: typeof subscriptions.$inferSelect;
  phone: string;
  fullName: string;
  accountNumber: string;
  planName: string | null;
}

export const nairobiDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(d);
export const nairobiHuman = (d: Date) =>
  new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);

/**
 * Renewal reminders: the automatic ones from the billing cycle, on the days the ISP chose, and the "remind
 * everyone expiring today" button on the Today screen send the same templated message.
 */
@Injectable()
export class RenewalRemindersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly messaging: MessagingService,
    private readonly templates: TemplatesService,
  ) {}

  async paybillCode(tenantId: string): Promise<string> {
    const [paybill] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ shortcode: tenantCollectionAccounts.shortcode })
        .from(tenantCollectionAccounts)
        .where(and(eq(tenantCollectionAccounts.tenantId, tenantId), eq(tenantCollectionAccounts.isActive, true)))
        .orderBy(desc(tenantCollectionAccounts.isDefault))
        .limit(1),
    );
    return paybill?.shortcode ?? '';
  }

  eventFor(window: ReminderWindow) {
    return REMINDERS.find((r) => r.window === window)!.event;
  }

  vars(t: ReminderTarget, amountDue: number, paybill: string): TemplateVars {
    return {
      name: t.fullName.split(/\s+/)[0] ?? t.fullName,
      plan: t.planName ?? 'your plan',
      amount: amountDue.toLocaleString('en-KE'),
      account: t.accountNumber,
      paybill,
      due_date: nairobiHuman(t.sub.expiresAt!),
    };
  }

  /** Sends one reminder unless nothing is owed or this one (dedupe key) went already. */
  async remind(tenantId: string, t: ReminderTarget, window: ReminderWindow, paybill: string, dedupeKey?: string, o: { onlyBilled?: boolean; now?: Date } = {}): Promise<boolean> {
    const due = await this.db.withTenant(tenantId, async (tx) => {
      // The list may be minutes old: they may have paid, paused or been caught in an outage since.
      const [same] = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .innerJoin(customers, eq(customers.id, subscriptions.customerId))
        .where(and(eq(subscriptions.id, t.sub.id), eq(subscriptions.status, t.sub.status), sql`date_trunc('milliseconds', ${subscriptions.expiresAt}) = ${t.sub.expiresAt}`, remindable, sql`not ${inOutage}`));
      if (!same) return 0;
      if (o.onlyBilled !== false) return (await this.billing.amountDue(tx, t.sub.customerId)).due;
      return (await this.billing.leftToPay(tx, t.sub.customerId, o.now))?.amount ?? 0;
    });
    if (due === 0) return false;
    return this.messaging.notifyTemplated({
      tenantId,
      customerId: t.sub.customerId,
      eventKey: this.eventFor(window),
      vars: this.vars(t, due, paybill),
      href: '/app/subscription',
      dedupeKey: dedupeKey ?? `expiry:${t.sub.id}:${nairobiDate(t.sub.expiresAt!)}:${window}`,
      smsTo: t.phone,
    });
  }

  /**
   * Which reminder is due at `at` (a moment, or a column of moments), as days left; null for none.
   * A reminder is due from its day until the next chosen one, so one that had to wait still goes
   * out. Sent ones are left out by the key of `remind`, whatever days are chosen now.
   */
  private dueAt(tenantId: string, p: ReminderPrefs, timezone: string, at: SQL) {
    const end = subscriptions.expiresAt;
    const began = sql`coalesce(${subscriptions.lastRenewedAt}, ${subscriptions.startedAt}, '-infinity'::timestamptz)`;
    const day = (t: SQL) => sql`(${t} at time zone ${timezone})::date`;
    const ahead = sql`${subscriptions.status} = 'active' and ${end} > ${at}`;
    // A day or a week bought just now is not followed by "it ends soon" (3 and 1 stay as they always were).
    const longEnough = (d: number) => (d === 3 || d === 1 ? sql`true` : sql`${began} < ${end} - make_interval(days => ${d}::int, hours => ${APART_HOURS}::int)`);
    const cases = [
      ...(p.before.includes(0) ? [sql`when ${ahead} and ${day(at)} = ${day(sql`${end}`)} and ${day(began)} < ${day(sql`${end}`)} then 0`] : []),
      ...p.before
        .filter((d) => d > 0)
        .sort((a, b) => a - b)
        .map((d) => sql`when ${ahead} and ${end} <= ${at} + make_interval(days => ${d}::int) and ${longEnough(d)} then ${d}::int`),
      // Not for an hour of Wi-Fi: only packages of days or months are expected to go on.
      ...[...p.after]
        .sort((a, b) => b - a)
        .map(
          (d) => sql`when ${subscriptions.status} in ('active', 'expired') and ${end} <= ${at} - make_interval(days => ${d}::int) and ${end} > ${at} - make_interval(days => ${d + LATE_DAYS}::int)
            and ${plans.validityUnit} in ('days', 'months') and ${plans.kind} <> 'hotspot' then ${-d}::int`,
        ),
    ];
    const due = cases.length ? sql<number | null>`(case ${sql.join(cases, sql` `)} end)` : sql<number | null>`null::int`;
    // Once per period, never an earlier kind after a later one, never two close together.
    const keys = sql.join(REMINDERS.map((r) => sql`(${r.window}::text, ${r.days}::int)`), sql`, `);
    const sent = sql`exists (select 1 from (values ${keys}) k(kind, days) join ${notifications} n
      on n.tenant_id = ${tenantId} and n.dedupe_key = 'expiry:' || ${subscriptions.id} || ':' || to_char(${end} at time zone 'Africa/Nairobi', 'YYYY-MM-DD') || ':' || k.kind
      where k.days <= ${due} or n.created_at > ${at} - make_interval(hours => ${APART_HOURS}::int))`;
    return { due, where: and(sql`${due} is not null`, sql`not ${sent}`, sql`not ${inOutage}`, remindable)! };
  }

  /** Bounds the search by date, so the index on the end of the package is used. */
  private endsBetween(p: ReminderPrefs, from: Date, to: Date) {
    const late = p.after.length ? Math.max(...p.after) + LATE_DAYS : 0;
    const early = Math.max(0, ...p.before, 1);
    return sql`${subscriptions.expiresAt} between ${new Date(from.getTime() - late * DAY)} and ${new Date(to.getTime() + early * DAY)}`;
  }

  /** Sends what is due now. Safe to run twice at once: each reminder is written down before it is sent. */
  async sendDue(tenantId: string, o: { prefs: ReminderPrefs; timezone: string; paybill: string; now: Date }): Promise<number> {
    const { due, where } = this.dueAt(tenantId, o.prefs, o.timezone, sql`${o.now}::timestamptz`);
    const onlyBilled = unchanged(o.prefs);
    let sent = 0;
    for (let after = '00000000-0000-0000-0000-000000000000'; ; ) {
      const rows = await this.db.withTenant(tenantId, (tx) =>
        tx
          .select({ sub: subscriptions, phone: customers.phone, fullName: customers.fullName, accountNumber: customers.accountNumber, planName: plans.name, due })
          .from(subscriptions)
          .innerJoin(customers, eq(customers.id, subscriptions.customerId))
          .leftJoin(plans, eq(plans.id, subscriptions.planId))
          .where(and(gt(subscriptions.id, after), this.endsBetween(o.prefs, o.now, o.now), where))
          .orderBy(asc(subscriptions.id))
          .limit(PAGE),
      );
      for (const t of rows) {
        const { window } = REMINDERS.find((r) => r.days === t.due)!;
        if (await this.remind(tenantId, t, window, o.paybill, undefined, { onlyBilled, now: o.now })) sent++;
      }
      if (rows.length < PAGE) return sent;
      after = rows[rows.length - 1].sub.id;
    }
  }

  async settings(tenantId: string) {
    const [s] = await this.db.withTenant(tenantId, (tx) =>
      tx.select({ reminderPrefs: tenantSettings.reminderPrefs, timezone: tenantSettings.timezone, channels: tenantSettings.notificationPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)),
    );
    return { prefs: reminderPrefs(s), timezone: s?.timezone ?? 'Africa/Nairobi', channels: s?.channels ?? DEFAULT_NOTIFICATION_PREFS };
  }

  async setSettings(tenantId: string, p: ReminderPrefs): Promise<ReminderPrefs> {
    const prefs = { ...p, before: [...new Set(p.before)].sort((a, b) => b - a), after: [...new Set(p.after)].sort((a, b) => a - b) };
    await this.db.withTenant(tenantId, (tx) => tx.update(tenantSettings).set({ reminderPrefs: prefs }).where(eq(tenantSettings.tenantId, tenantId)));
    return prefs;
  }

  /**
   * About how many reminders go out in the next 24 hours and what their SMS cost. The same rule as
   * `sendDue`, asked for every hour that is not quiet. Somebody may still pay, so it is never exact.
   */
  async planned(tenantId: string, now = new Date()) {
    const { prefs, timezone, channels } = await this.settings(tenantId);
    const quiet = { from: prefs.quietFrom, to: prefs.quietTo };
    const hours = Array.from({ length: 25 }, (_, h) => new Date(now.getTime() + h * 3_600_000)).filter((h) => !prefs.quiet || !inQuietHours(h, timezone, quiet));
    const quietUntil = prefs.quiet ? (quietHoursEnd(now, timezone, quiet)?.toISOString() ?? null) : null;
    const bySms = channels.enableSmsRenewals;
    const none = { reminders: 0, bySms, costKes: 0 as number | null, quietUntil };
    if (!hours.length || (!bySms && !channels.enableInApp)) return none;

    const { due, where } = this.dueAt(tenantId, prefs, timezone, sql`h.at`);
    const list = sql`unnest(${`{${hours.map((h) => `"${h.toISOString()}"`).join(',')}}`}::timestamptz[]) as h(at)`;
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .selectDistinct({ id: subscriptions.id, customerId: subscriptions.customerId, autoRenew: subscriptions.autoRenew, due })
        .from(subscriptions)
        .innerJoin(customers, eq(customers.id, subscriptions.customerId))
        .leftJoin(plans, eq(plans.id, subscriptions.planId))
        .innerJoin(list, sql`true`)
        .where(and(this.endsBetween(prefs, now, hours[hours.length - 1]), where))
        .orderBy(asc(subscriptions.id)),
    );
    if (!rows.length) return none;

    // Whether something is left to pay is known only per customer: check some, spread over the list.
    const step = Math.max(1, rows.length / PLAN_SAMPLE);
    const sample = Array.from({ length: Math.min(rows.length, PLAN_SAMPLE) }, (_, i) => rows[Math.floor(i * step)]);
    const owing = await this.db.withTenant(tenantId, async (tx) => {
      const out: typeof sample = [];
      for (const r of sample) {
        // Their next bill may not be made yet; without automatic renewal there will be none.
        const left = unchanged(prefs) && !r.autoRenew ? (await this.billing.amountDue(tx, r.customerId)).due : ((await this.billing.leftToPay(tx, r.customerId, now))?.amount ?? 0);
        if (left > 0) out.push(r);
      }
      return out;
    });
    const scale = rows.length / sample.length;
    const reminders = Math.round(owing.length * scale);
    if (!bySms || !reminders) return { ...none, reminders };

    const paybill = await this.paybillCode(tenantId);
    let costKes: number | null = 0;
    for (const { days, window } of REMINDERS) {
      const of = owing.filter((r) => r.due === days);
      if (!of.length || costKes === null) continue;
      const [t] = await this.db.withTenant(tenantId, (tx) =>
        tx
          .select({ sub: subscriptions, phone: customers.phone, fullName: customers.fullName, accountNumber: customers.accountNumber, planName: plans.name })
          .from(subscriptions)
          .innerJoin(customers, eq(customers.id, subscriptions.customerId))
          .leftJoin(plans, eq(plans.id, subscriptions.planId))
          .where(eq(subscriptions.id, of[0].id)),
      );
      const parts = estimateSmsSegments(await this.sampleSms(tenantId, t, window, paybill)).segments;
      const c = await this.messaging.smsCost(tenantId, 'lifecycle', parts, Math.round(of.length * scale));
      costKes = c.costKes === null ? null : costKes + c.costKes;
    }
    return { reminders, bySms, costKes, quietUntil };
  }

  /** The SMS text one of these customers would get, for a cost estimate before sending. */
  async sampleSms(tenantId: string, t: ReminderTarget, window: ReminderWindow, paybill: string): Promise<string> {
    const event = this.eventFor(window);
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ channel: messageTemplates.channel, body: messageTemplates.body })
        .from(messageTemplates)
        .where(and(eq(messageTemplates.tenantId, tenantId), eq(messageTemplates.eventKey, event), eq(messageTemplates.active, true))),
    );
    const { due } = await this.db.withTenant(tenantId, (tx) => this.billing.amountDue(tx, t.sub.customerId));
    return this.templates.resolveBodies(event, this.vars(t, due || 1500, paybill), rows).smsBody;
  }
}
