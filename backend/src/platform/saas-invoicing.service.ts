import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { conflict } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { payments, plans, platformInvoices, platformPlans, platformUsers, subscriptions, tenants, tenantUsageDaily } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { incomeAmount, isIncome } from '../payments/income';
import { PlatformReceivingService } from './platform-receiving.service';
import { billingPeriods, computePlatformFeeKes, nairobiMidnight, nairobiYear, resolveTenantBilling, toPlatformInvoiceDto, type BillingPeriod } from './saas-billing.rules';

const DAY = 86_400_000;
const DUE_DAYS = 7;
/** Money that reaches the ISP through a payment provider, so NetPort can see it. */
const ONLINE_PROVIDERS = ['mpesa', 'paystack', 'flutterwave', 'paypal', 'pesapal', 'stripe', 'dpo'] as const;
const longDate = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'long', year: 'numeric' });
type InvoiceRow = typeof platformInvoices.$inferSelect;
type TenantRow = typeof tenants.$inferSelect;

export interface MonthlyRun {
  created: ReturnType<typeof toPlatformInvoiceDto>[];
  skipped: { tenantId: string; tenantName: string; reason: string }[];
}

/** Paying several months ahead earns a discount: 12 months costs 10. */
export const PREPAY_OPTIONS = [
  { months: 3, discount: 0.03 },
  { months: 6, discount: 0.07 },
  { months: 12, discount: 2 / 12 },
] as const;
export type PrepayMonths = (typeof PREPAY_OPTIONS)[number]['months'];

export function prepayQuote(baseMonthlyKes: number, months: PrepayMonths) {
  const opt = PREPAY_OPTIONS.find((o) => o.months === months)!;
  const creditKes = Math.round(baseMonthlyKes * months);
  const payKes = Math.round(creditKes * (1 - opt.discount));
  return { months, payKes, creditKes, saveKes: creditKes - payKes };
}

/**
 * NetPort → ISP invoicing. Each ISP is billed on its own date, for the month it has just used;
 * nothing is paid in advance. The automatic run (every few minutes) and the owner's button share
 * one generator. With `invoiceReview` on, bills wait as drafts: the ISP cannot see or pay a draft,
 * and the due date starts when it is approved.
 */
@Injectable()
export class SaasInvoicingService {
  private readonly logger = new Logger(SaasInvoicingService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly receiving: PlatformReceivingService,
    private readonly messaging: MessagingService,
  ) {}

  /** Next invoice number. The counter row is locked until commit, so numbers never repeat. */
  async nextNumber(tx: Tx, now = new Date()): Promise<string> {
    const year = nairobiYear(now);
    const prefix = `NP-${year}-`;
    const res = await tx.execute<{ value: number }>(sql`
      insert into platform_sequences (key, value)
      values (${`invoice:${year}`}, (select coalesce(max(substring(number from ${prefix.length + 1}::int)::int), 0) + 1 from platform_invoices where number ~ ${`^${prefix}[0-9]+$`}))
      on conflict (key) do update set value = platform_sequences.value + 1
      returning value`);
    return `${prefix}${String(res.rows[0].value).padStart(5, '0')}`;
  }

  /**
   * Money an ISP paid in advance that later bills have not used yet: paid "advance" invoices
   * minus what non-void invoices took from them. Derived, so voiding an invoice gives it back.
   */
  async creditKes(tx: Tx, tenantId: string): Promise<number> {
    const res = await tx.execute<{ credit: number | string | null }>(sql`
      select coalesce(sum(coalesce((billing_basis->>'creditKes')::int, amount_kes)) filter (where status = 'paid' and billing_basis->>'kind' = 'advance'), 0)
           - coalesce(sum((billing_basis->>'creditAppliedKes')::int) filter (where status <> 'void' and billing_basis ? 'creditAppliedKes'), 0) as credit
      from platform_invoices where tenant_id = ${tenantId}`);
    return Math.max(0, Number(res.rows[0]?.credit ?? 0));
  }

  /** The receipt for a first month paid in advance when an ISP starts a plan. Part of the payment's transaction. */
  async recordAdvance(tx: Tx, input: {
    tenantId: string;
    amountKes: number;
    planTier: string;
    planName: string;
    method: InvoiceRow['method'];
    reference: string;
    paidAt: Date;
    /** Paying several months ahead: the credit is more than was paid (the discount). */
    prepay?: { months: number; creditKes: number };
  }): Promise<InvoiceRow> {
    const [inv] = await tx
      .insert(platformInvoices)
      .values({
        tenantId: input.tenantId,
        number: await this.nextNumber(tx, input.paidAt),
        amountKes: input.amountKes,
        billingBasis: input.prepay
          ? { kind: 'advance', planTier: input.planTier, months: input.prepay.months, creditKes: input.prepay.creditKes }
          : { kind: 'advance', planTier: input.planTier },
        status: 'paid',
        issuedAt: input.paidAt,
        dueAt: input.paidAt,
        paidAt: input.paidAt,
        method: input.method,
        reference: input.reference,
        notes: input.prepay
          ? `${input.prepay.months} months of ${input.planName} paid ahead: KES ${input.prepay.creditKes.toLocaleString('en-KE')} of credit for KES ${input.amountKes.toLocaleString('en-KE')}. It is taken off your monthly NetPort bills.`
          : `First month of ${input.planName} paid in advance. It is taken off your next NetPort bills.`,
      })
      .returning();
    return inv;
  }

  /**
   * A month's fee for paying ahead: the average of the last three monthly bills, or this month's
   * fee so far for an ISP that has none yet.
   */
  async prepayBaseKes(tx: Tx, t: TenantRow): Promise<number> {
    const res = await tx.execute<{ avg: number | string | null; n: number | string }>(sql`
      select avg(coalesce((billing_basis->>'grossKes')::int, amount_kes)) as avg, count(*) as n from (
        select billing_basis, amount_kes from platform_invoices
        where tenant_id = ${t.id} and status <> 'void' and billing_basis ? 'periodLabel'
        order by period_start desc limit 3) last3`);
    const avg = Number(res.rows[0]?.avg ?? 0);
    if (Number(res.rows[0]?.n ?? 0) > 0 && avg > 0) return Math.round(avg);
    const [plan] = await tx.select().from(platformPlans).where(eq(platformPlans.id, t.planTier));
    const used = await this.basis(tx, t.id, billingPeriods(t).current.start, new Date());
    return computePlatformFeeKes({ ...resolveTenantBilling(t, plan), ...used, share: 1 });
  }

  /** What the fee is computed from, for one ISP over [from, to). */
  async basis(tx: Tx, tenantId: string, from: Date, to: Date) {
    const [active] = await tx
      .select({
        n: sql<number>`count(distinct ${subscriptions.customerId})::int`,
        home: sql<number>`(count(distinct ${subscriptions.customerId}) filter (where ${plans.kind} is distinct from 'hotspot'))::int`,
      })
      .from(subscriptions)
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(
        and(
          eq(subscriptions.tenantId, tenantId),
          sql`${subscriptions.startedAt} is not null`,
          sql`${subscriptions.startedAt} < ${to}`,
          sql`coalesce(${subscriptions.expiresAt}, ${to}) > ${from}`,
        ),
      );
    const [coll] = await tx
      .select({
        total: sql<number>`coalesce(sum(${incomeAmount('payments')}), 0)::int`,
        // Hotspot sales NetPort can see: money from the payment provider for a hotspot customer.
        // Cash typed in by staff, vouchers and reseller top-ups are left out.
        hotspot: sql<number>`coalesce(sum(${incomeAmount('payments')}) filter (where ${plans.kind} = 'hotspot' and ${inArray(payments.provider, [...ONLINE_PROVIDERS])}), 0)::int`,
      })
      .from(payments)
      .leftJoin(subscriptions, and(eq(subscriptions.tenantId, payments.tenantId), eq(subscriptions.customerId, payments.customerId)))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(and(eq(payments.tenantId, tenantId), isIncome('payments'), gte(payments.paidAt, from), lt(payments.paidAt, to)));
    return { activeSubscribers: active?.n ?? 0, homeSubscribers: active?.home ?? 0, collectionsKes: coll?.total ?? 0, hotspotKes: coll?.hotspot ?? 0 };
  }

  /** Daily snapshots over the month: shown to whoever reviews the draft. */
  private async metered(tx: Tx, tenantId: string, from: Date, to: Date) {
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(d);
    const [u] = await tx
      .select({
        days: sql<number>`count(*)::int`,
        peakActive: sql<number>`coalesce(max(${tenantUsageDaily.activeSubscribers}), 0)::int`,
        smsSegments: sql<number>`coalesce(sum(${tenantUsageDaily.smsSegments}), 0)::int`,
        whatsappMessages: sql<number>`coalesce(sum(${tenantUsageDaily.whatsappMessages}), 0)::int`,
        aiCredits: sql<number>`coalesce(sum(${tenantUsageDaily.aiCredits}), 0)::int`,
        routers: sql<number>`coalesce(max(${tenantUsageDaily.routers}), 0)::int`,
      })
      .from(tenantUsageDaily)
      .where(and(eq(tenantUsageDaily.tenantId, tenantId), gte(tenantUsageDaily.day, day(from)), lt(tenantUsageDaily.day, day(to))));
    return u.days > 0 ? u : undefined;
  }

  /**
   * Bills every ISP whose month has ended. Safe to run at any time and from several workers at
   * once. A month is counted once, right after it ends: counting it again later would include
   * customers who left before it and have since come back. Only the owner's button counts again,
   * to replace a voided bill.
   */
  async generateMonthly(opts: { automatic: boolean; now?: Date }): Promise<MonthlyRun> {
    const now = opts.now ?? new Date();
    const review = (await this.receiving.ensureRow()).invoiceReview;
    const run: MonthlyRun = { created: [], skipped: [] };
    const billable = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(tenants)
        .where(and(inArray(tenants.status, ['active', 'past_due', 'trial']), isNull(tenants.deletedAt)))
        .orderBy(asc(tenants.createdAt)),
    );
    const toSend: { inv: InvoiceRow; tenant: TenantRow }[] = [];
    for (const t of billable) {
      const period = billingPeriods(t, now).completed;
      let out: InvoiceRow | string;
      if (t.demoSince) out = 'Demo ISP: never billed';
      else if (!period) out = `First bill on ${longDate(billingPeriods(t, now).current.end)}`;
      else if (opts.automatic && t.billedThrough && t.billedThrough >= period.end) out = `Already counted for ${period.name}`;
      else {
        try {
          out = await this.db.asSystem((tx) => this.invoiceMonth(tx, t, period, { now, review, automatic: opts.automatic }));
        } catch (err) {
          // One ISP's problem must not stop everyone else's bills; the next run tries it again.
          this.logger.error({ err, tenantId: t.id }, 'Could not make this ISP\'s bill');
          out = 'Could not make the bill; it will be tried again';
        }
      }
      if (typeof out === 'string') {
        run.skipped.push({ tenantId: t.id, tenantName: t.name, reason: out });
        continue;
      }
      run.created.push(toPlatformInvoiceDto(out, t.name));
      if (out.status === 'open') toSend.push({ inv: out, tenant: t });
    }
    for (const s of toSend) await this.emailInvoice(s.inv, s.tenant);
    const drafts = run.created.filter((i) => i.status === 'draft').length;
    if (drafts && opts.automatic) await this.tellOwners(run.created[0].id, drafts);
    return run;
  }

  /** Returns the invoice, or why there is none. */
  private async invoiceMonth(
    tx: Tx,
    t: TenantRow,
    period: BillingPeriod,
    o: { now: Date; review: boolean; automatic: boolean },
  ): Promise<InvoiceRow | string> {
    // Two workers (or a click during the automatic run) must not invoice the same ISP twice.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`saas-invoice:${t.id}`}))`);
    const [fresh] = await tx.select({ billedThrough: tenants.billedThrough, demoSince: tenants.demoSince, demoUntil: tenants.demoUntil }).from(tenants).where(eq(tenants.id, t.id));
    if (o.automatic && fresh?.billedThrough && fresh.billedThrough >= period.end) return `Already counted for ${period.name}`;
    if (fresh?.demoSince) return 'Demo ISP: never billed';
    await tx.update(tenants).set({ billedThrough: sql`greatest(${tenants.billedThrough}, ${period.end})` }).where(eq(tenants.id, t.id));
    const others = await tx
      .select()
      .from(platformInvoices)
      .where(
        and(
          eq(platformInvoices.tenantId, t.id),
          sql`${platformInvoices.periodStart} < ${period.end}`,
          sql`${platformInvoices.periodEnd} > ${period.start}`,
          o.automatic ? undefined : ne(platformInvoices.status, 'void'),
        ),
      );
    const monthly = others.filter((i) => (i.billingBasis as { periodLabel?: string } | null)?.periodLabel);
    if (monthly.some((i) => (i.billingBasis as { periodLabel?: string }).periodLabel === period.label)) return `Already billed for ${period.name}`;

    const [plan] = await tx.select().from(platformPlans).where(eq(platformPlans.id, t.planTier));
    const billing = resolveTenantBilling(t, plan);
    // Trial time is free, and time an earlier monthly bill covered (before the ISP's date moved) isn't charged twice.
    const from = new Date(Math.max(period.start.getTime(), t.createdAt.getTime(), t.trialEndsAt?.getTime() ?? 0, fresh?.demoUntil?.getTime() ?? 0, ...monthly.filter((i) => i.status !== 'void').map((i) => i.periodEnd!.getTime())));
    if (from >= period.end) return `Already billed for ${period.name}`;
    const b = await this.basis(tx, t.id, from, period.end);
    if (billing.model !== 'flat_monthly' && b.activeSubscribers === 0 && b.collectionsKes === 0) return 'No active customers and no sales';
    // The day the trial ends counts as a whole day.
    const share = (period.end.getTime() - nairobiMidnight(from).getTime()) / (period.end.getTime() - period.start.getTime());
    const grossKes = computePlatformFeeKes({ ...billing, ...b, share });
    if (grossKes <= 0) return 'Nothing to bill';
    // Money paid in advance (starting a plan) comes off first; the advisory lock above keeps two runs from using it twice.
    const creditAppliedKes = Math.min(await this.creditKes(tx, t.id), grossKes);
    const amountKes = grossKes - creditAppliedKes;

    // Another invoice already covers part of this month: a person decides, whatever the setting.
    const overlap = others.filter((i) => i.status !== 'void' && !(i.billingBasis as { periodLabel?: string } | null)?.periodLabel).map((i) => i.number);
    // Covered in full by the advance: nothing to review or pay.
    const covered = amountKes === 0;
    const draft = !covered && (o.review || overlap.length > 0);
    const [inv] = await tx
      .insert(platformInvoices)
      .values({
        tenantId: t.id,
        number: await this.nextNumber(tx, o.now),
        amountKes,
        billingModel: billing.model,
        billingBasis: {
          model: billing.model,
          rateKes: billing.rateKes,
          percentBps: billing.percentBps,
          minimumKes: billing.minimumKes || undefined,
          volume: billing.volume ?? undefined,
          ...b,
          periodLabel: period.label,
          periodName: period.name,
          billedFrom: share < 1 ? from.toISOString() : undefined,
          overlaps: overlap.length ? overlap : undefined,
          usage: await this.metered(tx, t.id, period.start, period.end),
          ...(creditAppliedKes > 0 ? { grossKes, creditAppliedKes } : {}),
        },
        status: covered ? 'paid' : draft ? 'draft' : 'open',
        ...(covered ? { paidAt: o.now, method: 'manual' as const, reference: 'ADVANCE' } : {}),
        periodStart: period.start,
        periodEnd: period.end,
        issuedAt: o.now,
        dueAt: new Date(o.now.getTime() + DUE_DAYS * DAY),
        notes: creditAppliedKes > 0 ? `NetPort, ${period.name}. KES ${creditAppliedKes.toLocaleString('en-KE')} paid in advance was taken off.` : `NetPort, ${period.name}`,
      })
      .returning();
    return inv;
  }

  /** Approves drafts: the ISP sees the invoice, gets the email, and has the full time to pay. */
  async approve(ids: string[]) {
    const now = new Date();
    const rows = await this.db.asSystem(async (tx) => {
      const updated = await tx
        .update(platformInvoices)
        .set({ status: 'open', reminderStage: 0, issuedAt: now, dueAt: new Date(now.getTime() + DUE_DAYS * DAY) })
        .where(and(inArray(platformInvoices.id, ids), eq(platformInvoices.status, 'draft')))
        .returning();
      const owners = updated.length ? await tx.select().from(tenants).where(inArray(tenants.id, updated.map((i) => i.tenantId))) : [];
      return updated.map((inv) => ({ inv, tenant: owners.find((t) => t.id === inv.tenantId)! }));
    });
    if (!rows.length) throw conflict('INVOICE_NOT_DRAFT', 'Nothing to approve: these invoices were already sent or voided');
    for (const r of rows) await this.emailInvoice(r.inv, r.tenant);
    return rows.map((r) => toPlatformInvoiceDto(r.inv, r.tenant.name));
  }

  /** Change the amount of a draft before it goes out. */
  async adjustDraft(id: string, amountKes: number, notes?: string) {
    return this.db.asSystem(async (tx) => {
      const [inv] = await tx
        .update(platformInvoices)
        .set({ amountKes, ...(notes === undefined ? {} : { notes }) })
        .where(and(eq(platformInvoices.id, id), eq(platformInvoices.status, 'draft')))
        .returning();
      if (!inv) throw conflict('INVOICE_NOT_DRAFT', 'Only a draft can be changed');
      const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, inv.tenantId));
      return toPlatformInvoiceDto(inv, t.name);
    });
  }

  /** How the amount was worked out, in the words the ISP knows. */
  private explain(inv: InvoiceRow): string[] {
    const b = (inv.billingBasis ?? {}) as { model?: string; rateKes?: number; percentBps?: number; minimumKes?: number; homeSubscribers?: number; hotspotKes?: number; creditAppliedKes?: number };
    const n = (v = 0) => v.toLocaleString('en-KE');
    if (b.model !== 'active_plus_hotspot') return [];
    const out: string[] = [];
    if (b.homeSubscribers) out.push(`PPPoE: ${n(b.homeSubscribers)} active customer${b.homeSubscribers === 1 ? '' : 's'} x KES ${n(b.rateKes)} = KES ${n(b.homeSubscribers * (b.rateKes ?? 0))}`);
    if (b.hotspotKes) out.push(`Hotspot: ${(b.percentBps ?? 0) / 100}% of KES ${n(b.hotspotKes)} = KES ${n(Math.round((b.hotspotKes * (b.percentBps ?? 0)) / 10_000))}`);
    if (b.minimumKes) out.push(`The least a month costs is KES ${n(b.minimumKes)}`);
    if (b.creditAppliedKes) out.push(`Taken off, paid in advance: KES ${n(b.creditAppliedKes)}`);
    return out;
  }

  private async emailInvoice(inv: InvoiceRow, t: TenantRow) {
    const name = (inv.billingBasis as { periodName?: string } | null)?.periodName;
    const { suspendAfterDays } = await this.receiving.ensureRow();
    await this.messaging
      .queueEmail(
        {
          to: t.ownerEmail,
          subject: `Your NetPort bill${name ? ` for ${name}` : ''}: KES ${inv.amountKes.toLocaleString('en-KE')}`,
          text: [
            `Hello ${t.ownerName},`,
            '',
            `Your NetPort bill ${inv.number}${name ? ` for ${name}` : ''} is KES ${inv.amountKes.toLocaleString('en-KE')}. Please pay by ${longDate(inv.dueAt)}.`,
            ...(this.explain(inv).length ? ['', ...this.explain(inv)] : []),
            '',
            `Pay by M-Pesa, card or bank: ${env.PUBLIC_APP_URL}/admin/billing`,
            '',
            `If it is still unpaid ${suspendAfterDays} days after that date, the workspace is paused until it is paid.`,
          ].join('\n'),
        },
        `saas-invoice:${inv.id}`,
        { urgent: true },
      )
      .catch((err: Error) => this.logger.warn({ invoiceId: inv.id, err: err.message }, 'Invoice email failed'));
  }

  /**
   * Reminder emails: 2 days before the due date, on the day, and once it is late. The stage is
   * saved with the invoice, so a reminder goes out once however often this runs.
   */
  async remindUnpaid(now = new Date()) {
    const { suspendAfterDays } = await this.receiving.ensureRow();
    const today = nairobiMidnight(now).getTime();
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ inv: platformInvoices, t: tenants })
        .from(platformInvoices)
        .innerJoin(tenants, eq(tenants.id, platformInvoices.tenantId))
        .where(and(inArray(platformInvoices.status, ['open', 'overdue']), lt(platformInvoices.reminderStage, 3), lt(platformInvoices.dueAt, new Date(today + 3 * DAY)), isNull(tenants.deletedAt))),
    );
    let sent = 0;
    for (const { inv, t } of rows) {
      const days = Math.round((nairobiMidnight(inv.dueAt).getTime() - today) / DAY);
      const stage = days < 0 ? 3 : days === 0 ? 2 : 1;
      if (stage <= inv.reminderStage) continue;
      const claimed = await this.db.asSystem((tx) =>
        tx
          .update(platformInvoices)
          .set({ reminderStage: stage })
          .where(and(eq(platformInvoices.id, inv.id), lt(platformInvoices.reminderStage, stage), inArray(platformInvoices.status, ['open', 'overdue'])))
          .returning({ id: platformInvoices.id }),
      );
      // Already suspended: that email said everything.
      if (!claimed.length || t.status === 'suspended' || t.status === 'purge_scheduled') continue;
      const kes = `KES ${inv.amountKes.toLocaleString('en-KE')}`;
      const pauseOn = longDate(new Date(inv.dueAt.getTime() + suspendAfterDays * DAY));
      await this.messaging
        .queueEmail(
          {
            to: t.ownerEmail,
            subject: stage === 1 ? `Reminder: your NetPort bill of ${kes} is due ${longDate(inv.dueAt)}` : stage === 2 ? `Your NetPort bill of ${kes} is due today` : `Your NetPort bill of ${kes} is late`,
            text: [
              `Hello ${t.ownerName},`,
              '',
              `Bill ${inv.number} for ${kes} ${stage === 3 ? 'was' : 'is'} due on ${longDate(inv.dueAt)}.`,
              stage === 3 ? `Please pay before ${pauseOn} to keep ${t.name} running. After that the workspace is paused until it is paid.` : 'If you have already paid, thank you: you can ignore this.',
              '',
              `Pay by M-Pesa, card or bank: ${env.PUBLIC_APP_URL}/admin/billing`,
            ].join('\n'),
          },
          `saas-remind:${inv.id}:${stage}`,
          { urgent: true },
        )
        .then(() => sent++)
        .catch((err: Error) => this.logger.warn({ invoiceId: inv.id, err: err.message }, 'Bill reminder failed'));
    }
    return { sent };
  }

  private async tellOwners(key: string, drafts: number) {
    const owners = await this.db.asSystem((tx) => tx.select({ id: platformUsers.id, email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.status, 'active')));
    for (const o of owners) {
      await this.messaging
        .queueEmail(
          {
            to: o.email,
            subject: `${drafts} ISP bill${drafts === 1 ? '' : 's'} to review`,
            text: `New ISP bills are ready. ISPs see nothing until you approve them.\n\nReview: ${env.PUBLIC_APP_URL}/platform/billing`,
          },
          `saas-drafts:${key}:${o.id}`,
        )
        .catch((err: Error) => this.logger.warn({ err: err.message }, 'Draft notice failed'));
    }
  }
}
