import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { conflict } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { payments, plans, platformInvoices, platformPlans, platformUsers, subscriptions, tenants, tenantUsageDaily } from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import { PlatformReceivingService } from './platform-receiving.service';
import { computePlatformFeeKes, currentNairobiMonthStart, nairobiYear, previousNairobiMonth, resolveTenantBilling, toPlatformInvoiceDto } from './saas-billing.rules';

const DAY = 86_400_000;
const DUE_DAYS = 7;
type InvoiceRow = typeof platformInvoices.$inferSelect;
type TenantRow = typeof tenants.$inferSelect;

export interface MonthlyRun {
  label: string;
  created: ReturnType<typeof toPlatformInvoiceDto>[];
  skipped: { tenantId: string; tenantName: string; reason: string }[];
  periodStart: string;
  periodEnd: string;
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
 * NetPort → ISP invoicing. One generator for the automatic month-end run and the manual button.
 * While `invoiceReview` is on (the default) month-end invoices wait as drafts: the ISP cannot
 * see or pay a draft, and the due date starts when it is approved.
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

  /** The receipt for a first month paid in advance when an ISP starts a plan. */
  async recordAdvance(input: {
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
    return this.db.asSystem(async (tx) => {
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
    });
  }

  /**
   * A month's fee for paying ahead: the average of the last three monthly bills, or this month's
   * fee at today's numbers for an ISP that has none yet.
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
    const used = await this.basis(tx, t.id, currentNairobiMonthStart(), new Date());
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
        total: sql<number>`coalesce(sum(coalesce(${payments.amountReceived}, ${payments.amount})), 0)::int`,
        // Hotspot sales NetPort can see: money from the payment provider for a hotspot customer.
        // Cash typed in by staff, vouchers and reseller top-ups are left out.
        hotspot: sql<number>`coalesce(sum(coalesce(${payments.amountReceived}, ${payments.amount})) filter (where ${plans.kind} = 'hotspot' and ${payments.provider} in ('mpesa', 'paystack')), 0)::int`,
      })
      .from(payments)
      .leftJoin(subscriptions, and(eq(subscriptions.tenantId, payments.tenantId), eq(subscriptions.customerId, payments.customerId)))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(and(eq(payments.tenantId, tenantId), eq(payments.status, 'success'), gte(payments.paidAt, from), lt(payments.paidAt, to)));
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
   * One invoice per billable ISP for the previous Nairobi month. Safe to run at any time and from
   * several workers at once. The automatic run never recreates an invoice someone voided; the
   * manual button does.
   */
  async generateMonthly(opts: { automatic: boolean; now?: Date }): Promise<MonthlyRun> {
    const now = opts.now ?? new Date();
    const { periodStart, periodEnd, label } = previousNairobiMonth(now);
    const review = (await this.receiving.ensureRow()).invoiceReview;
    const run: MonthlyRun = { label, created: [], skipped: [], periodStart: periodStart.toISOString(), periodEnd: periodEnd.toISOString() };
    const billable = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(tenants)
        .where(and(inArray(tenants.status, ['active', 'past_due', 'trial']), isNull(tenants.deletedAt)))
        .orderBy(asc(tenants.createdAt)),
    );
    const toSend: { inv: InvoiceRow; tenant: TenantRow }[] = [];
    for (const t of billable) {
      const out = await this.db.asSystem((tx) => this.invoiceMonth(tx, t, { now, periodStart, periodEnd, label, review, automatic: opts.automatic }));
      if (typeof out === 'string') {
        run.skipped.push({ tenantId: t.id, tenantName: t.name, reason: out });
        continue;
      }
      run.created.push(toPlatformInvoiceDto(out, t.name));
      if (out.status === 'open') toSend.push({ inv: out, tenant: t });
    }
    for (const s of toSend) await this.emailInvoice(s.inv, s.tenant);
    const drafts = run.created.filter((i) => i.status === 'draft').length;
    if (drafts && opts.automatic) await this.tellOwners(label, drafts);
    return run;
  }

  /** Returns the invoice, or why there is none. */
  private async invoiceMonth(
    tx: Tx,
    t: TenantRow,
    o: { now: Date; periodStart: Date; periodEnd: Date; label: string; review: boolean; automatic: boolean },
  ): Promise<InvoiceRow | string> {
    if (t.createdAt >= o.periodEnd) return `Joined after ${o.label}`;
    if (t.status === 'trial' && (!t.trialEndsAt || t.trialEndsAt > o.now)) return 'On free trial';
    if (t.trialEndsAt && t.trialEndsAt >= o.periodEnd) return `On free trial during ${o.label}`;
    // Two workers (or a click during the automatic run) must not invoice the same ISP twice.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`saas-invoice:${t.id}`}))`);
    const others = await tx
      .select()
      .from(platformInvoices)
      .where(
        and(
          eq(platformInvoices.tenantId, t.id),
          sql`${platformInvoices.periodStart} < ${o.periodEnd}`,
          sql`${platformInvoices.periodEnd} > ${o.periodStart}`,
          o.automatic ? undefined : ne(platformInvoices.status, 'void'),
        ),
      );
    if (others.some((i) => (i.billingBasis as { periodLabel?: string } | null)?.periodLabel === o.label)) return `Already invoiced for ${o.label}`;

    const [plan] = await tx.select().from(platformPlans).where(eq(platformPlans.id, t.planTier));
    const billing = resolveTenantBilling(t, plan);
    // A trial that ended mid-month (or an ISP that joined mid-month) pays only from that day.
    const from = new Date(Math.max(o.periodStart.getTime(), t.createdAt.getTime(), t.trialEndsAt?.getTime() ?? 0));
    const b = await this.basis(tx, t.id, from, o.periodEnd);
    const share = (o.periodEnd.getTime() - from.getTime()) / (o.periodEnd.getTime() - o.periodStart.getTime());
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
          periodLabel: o.label,
          billedFrom: from > o.periodStart ? from.toISOString() : undefined,
          overlaps: overlap.length ? overlap : undefined,
          usage: await this.metered(tx, t.id, o.periodStart, o.periodEnd),
          ...(creditAppliedKes > 0 ? { grossKes, creditAppliedKes } : {}),
        },
        status: covered ? 'paid' : draft ? 'draft' : 'open',
        ...(covered ? { paidAt: o.now, method: 'manual' as const, reference: 'ADVANCE' } : {}),
        periodStart: o.periodStart,
        periodEnd: o.periodEnd,
        issuedAt: o.now,
        dueAt: new Date(o.now.getTime() + DUE_DAYS * DAY),
        notes: creditAppliedKes > 0 ? `SaaS fee for ${o.label}. KES ${creditAppliedKes.toLocaleString('en-KE')} paid in advance was taken off.` : `SaaS fee for ${o.label}`,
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
        .set({ status: 'open', issuedAt: now, dueAt: new Date(now.getTime() + DUE_DAYS * DAY) })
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

  private async emailInvoice(inv: InvoiceRow, t: TenantRow) {
    const label = (inv.billingBasis as { periodLabel?: string } | null)?.periodLabel;
    const due = inv.dueAt.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'long', year: 'numeric' });
    await this.messaging
      .queueEmail(
        {
          to: t.ownerEmail,
          subject: `NetPort invoice ${inv.number}${label ? ` for ${label}` : ''}`,
          text: `Hello ${t.ownerName},\n\nYour NetPort invoice ${inv.number}${label ? ` for ${label}` : ''} is KES ${inv.amountKes.toLocaleString('en-KE')}, due ${due}.\n\nPay: ${env.PUBLIC_APP_URL}/admin/billing`,
        },
        `saas-invoice:${inv.id}`,
      )
      .catch((err: Error) => this.logger.warn({ invoiceId: inv.id, err: err.message }, 'Invoice email failed'));
  }

  private async tellOwners(label: string, drafts: number) {
    const owners = await this.db.asSystem((tx) => tx.select({ id: platformUsers.id, email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.status, 'active')));
    for (const o of owners) {
      await this.messaging
        .queueEmail(
          {
            to: o.email,
            subject: `${drafts} invoice${drafts === 1 ? '' : 's'} for ${label} to review`,
            text: `The ${label} invoices are ready. ISPs see nothing until you approve them.\n\nReview: ${env.PUBLIC_APP_URL}/platform/billing`,
          },
          `saas-drafts:${label}:${o.id}`,
        )
        .catch((err: Error) => this.logger.warn({ err: err.message }, 'Draft notice failed'));
    }
  }
}
