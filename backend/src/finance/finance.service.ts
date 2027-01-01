import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { conflict, notFound, unprocessable } from '../common/errors';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  customers,
  expenses,
  salesDocuments,
  tenantSettings,
  type BillTo,
  type ExpenseCategory,
  type SalesDocumentKind,
  type SalesDocumentStatus,
  type SalesLine,
} from '../database/schema';
import { documentTotals } from './totals';

type DocRow = typeof salesDocuments.$inferSelect;
type ExpenseRow = typeof expenses.$inferSelect;

export interface DocumentInput {
  kind: SalesDocumentKind;
  customerId?: string | null;
  billTo?: BillTo | null;
  issueDate: string;
  dueDate?: string | null;
  lines: SalesLine[];
  pricesIncludeTax?: boolean;
  /** Override the ISP's rate for this document (e.g. 0 for an exempt client). */
  taxRateBp?: number;
  notes?: string | null;
}

export interface ExpenseInput {
  spentOn: string;
  category: ExpenseCategory;
  vendor?: string | null;
  description: string;
  amount: number;
  taxAmount?: number;
  reference?: string | null;
}

export interface TaxSettings {
  vatEnabled: boolean;
  vatRateBp: number;
  pricesIncludeVat: boolean;
  kraPin: string | null;
  invoiceFooter: string | null;
}

const PREFIX: Record<SalesDocumentKind, string> = { invoice: 'INV', quote: 'QUO' };

/** Which status changes make sense for each kind (paid/void are final). */
const MOVES: Record<SalesDocumentKind, Partial<Record<SalesDocumentStatus, SalesDocumentStatus[]>>> = {
  invoice: { draft: ['sent', 'paid', 'void'], sent: ['paid', 'void'] },
  quote: { draft: ['sent', 'accepted', 'declined', 'void'], sent: ['accepted', 'declined', 'void'], accepted: ['void'], declined: ['sent'] },
};

export function canMoveDocument(kind: SalesDocumentKind, from: SalesDocumentStatus, to: SalesDocumentStatus): boolean {
  return (MOVES[kind][from] ?? []).includes(to);
}

export const docDto = (d: DocRow) => ({
  id: d.id,
  kind: d.kind,
  number: d.number,
  status: d.status,
  customerId: d.customerId,
  billTo: d.billTo,
  issueDate: d.issueDate,
  dueDate: d.dueDate,
  lines: d.lines.map((l) => ({ ...l, amount: Math.round(l.quantity * l.unitPrice) })),
  pricesIncludeTax: d.pricesIncludeTax,
  taxRateBp: d.taxRateBp,
  subtotal: d.subtotal,
  taxAmount: d.taxAmount,
  total: d.total,
  amountPaid: d.amountPaid,
  balance: Math.max(0, d.total - d.amountPaid),
  notes: d.notes,
  sourceQuoteId: d.sourceQuoteId,
  sentAt: d.sentAt?.toISOString() ?? null,
  paidAt: d.paidAt?.toISOString() ?? null,
  voidedAt: d.voidedAt?.toISOString() ?? null,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
});

const expenseDto = (e: ExpenseRow) => ({
  id: e.id,
  spentOn: e.spentOn,
  category: e.category,
  vendor: e.vendor,
  description: e.description,
  amount: e.amount,
  taxAmount: e.taxAmount,
  reference: e.reference,
  createdAt: e.createdAt.toISOString(),
});

/** Finance → Invoices & quotes, Expenses, VAT. RLS keeps every row to its ISP. */
@Injectable()
export class FinanceService {
  constructor(private readonly db: DatabaseService) {}

  // ---------------------------------------------------------------- repeated payments

  /**
   * Repeats that were recorded as successful before NetPort had a status for them, and by how much
   * they made income look larger. Reads only: every balance was and stays right, because a repeat
   * was never credited.
   */
  async paymentDuplicates(q: PageQuery) {
    return this.db.tx(async (tx) => {
      const old = sql`p.tenant_id = app_current_tenant() and p.status = 'success' and p.raw ? 'duplicateOf'`;
      const [sum] = (
        await tx.execute<{ n: number; kes: number; now: number }>(sql`
          select count(*)::int as n, coalesce(sum(coalesce(p.amount_received, p.amount)), 0)::int as kes,
            (select count(*)::int from payments d where d.tenant_id = app_current_tenant() and d.status = 'duplicate') as now
          from payments p where ${old}`)
      ).rows;
      const months = (
        await tx.execute<{ month: string; count: number; overstated: number }>(sql`
          select to_char(coalesce(p.paid_at, p.created_at) at time zone 'Africa/Nairobi', 'YYYY-MM') as month, count(*)::int as count,
            sum(coalesce(p.amount_received, p.amount))::int as overstated
          from payments p where ${old} group by 1 order by 1 desc limit 36`)
      ).rows;
      const rows = (
        await tx.execute<Record<string, unknown>>(sql`
          select p.id, coalesce(p.amount_received, p.amount) as amount, coalesce(p.paid_at, p.created_at) as paid_at, p.raw->>'receipt' as code,
            f.id as first_id, f.paid_at as first_paid_at, c.id as customer_id, c.full_name as customer, c.account_number as account
          from payments p left join payments f on f.id = (p.raw->>'duplicateOf')::uuid left join customers c on c.id = p.customer_id
          where ${old} order by 3 desc limit ${q.limit} offset ${offsetOf(q)}`)
      ).rows;
      return {
        ...paged(
          rows.map((r) => ({
            paymentId: r.id as string,
            firstPaymentId: (r.first_id as string) ?? null,
            code: (r.code as string) ?? null,
            amount: Number(r.amount),
            paidAt: new Date(r.paid_at as string).toISOString(),
            customerId: (r.customer_id as string) ?? null,
            customerName: (r.customer as string) ?? null,
            customerAccountNumber: (r.account as string) ?? null,
          })),
          sum.n,
          q,
        ),
        /** KES counted twice in income reports before this repair. */
        overstated: sum.kes,
        /** Repeats recorded since, which were never counted. */
        recordedSince: sum.now,
        months,
      };
    });
  }

  // ---------------------------------------------------------------- tax settings

  taxSettings(): Promise<TaxSettings> {
    return this.db.tx((tx) => this.loadTax(tx));
  }

  private async loadTax(tx: Tx): Promise<TaxSettings> {
    const [s] = await tx
      .select({
        vatEnabled: tenantSettings.vatEnabled,
        vatRateBp: tenantSettings.vatRateBp,
        pricesIncludeVat: tenantSettings.pricesIncludeVat,
        kraPin: tenantSettings.kraPin,
        invoiceFooter: tenantSettings.invoiceFooter,
      })
      .from(tenantSettings)
      .where(sql`${tenantSettings.tenantId} = app_current_tenant()`);
    return s ?? { vatEnabled: false, vatRateBp: 1600, pricesIncludeVat: true, kraPin: null, invoiceFooter: null };
  }

  updateTaxSettings(tenantId: string, b: Partial<TaxSettings>) {
    return this.db.tx(async (tx) => {
      if (b.vatEnabled && !(b.kraPin ?? (await this.loadTax(tx)).kraPin)) {
        throw unprocessable('KRA_PIN_REQUIRED', 'Add your KRA PIN before turning on VAT: it must appear on VAT invoices');
      }
      await tx.update(tenantSettings).set(b).where(eq(tenantSettings.tenantId, tenantId));
      return this.loadTax(tx);
    });
  }

  // ---------------------------------------------------------------- invoices & quotes

  listDocuments(q: PageQuery & { kind: SalesDocumentKind; status?: SalesDocumentStatus; search?: string }) {
    return this.db.tx(async (tx) => {
      const term = q.search?.trim();
      const where = and(
        eq(salesDocuments.kind, q.kind),
        q.status ? eq(salesDocuments.status, q.status) : undefined,
        term ? or(ilike(salesDocuments.number, `%${term}%`), sql`${salesDocuments.billTo} ->> 'name' ilike ${`%${term}%`}`) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(salesDocuments).where(where);
      const rows = await tx
        .select()
        .from(salesDocuments)
        .where(where)
        .orderBy(desc(salesDocuments.issueDate), desc(salesDocuments.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      const [sum] = await tx
        .select({
          outstanding: sql<number>`coalesce(sum(total - amount_paid) filter (where status = 'sent'), 0)::int`,
          paid: sql<number>`coalesce(sum(total) filter (where status = 'paid'), 0)::int`,
          drafts: sql<number>`count(*) filter (where status = 'draft')::int`,
        })
        .from(salesDocuments)
        .where(eq(salesDocuments.kind, q.kind));
      return { ...paged(rows.map(docDto), total, q), summary: sum };
    });
  }

  getDocument(id: string) {
    return this.db.tx(async (tx) => {
      const d = await this.loadDoc(tx, id);
      const tax = await this.loadTax(tx);
      return { ...docDto(d), seller: { kraPin: tax.kraPin, footer: tax.invoiceFooter } };
    });
  }

  createDocument(s: StaffPrincipal, b: DocumentInput) {
    return this.db.tx(async (tx) => {
      const tax = await this.loadTax(tx);
      const billTo = await this.resolveBillTo(tx, b.customerId ?? null, b.billTo ?? null);
      const rate = b.taxRateBp ?? (tax.vatEnabled ? tax.vatRateBp : 0);
      const inclusive = b.pricesIncludeTax ?? tax.pricesIncludeVat;
      const t = documentTotals(b.lines, rate, inclusive);
      const number = await this.nextNumber(tx, s.tenantId, b.kind);
      const [row] = await tx
        .insert(salesDocuments)
        .values({
          tenantId: s.tenantId,
          kind: b.kind,
          number,
          customerId: b.customerId ?? null,
          billTo,
          issueDate: b.issueDate,
          dueDate: b.dueDate ?? null,
          lines: b.lines,
          pricesIncludeTax: inclusive,
          taxRateBp: rate,
          subtotal: t.subtotal,
          taxAmount: t.taxAmount,
          total: t.total,
          notes: b.notes ?? null,
          createdById: s.id,
        })
        .returning();
      return docDto(row);
    });
  }

  updateDocument(id: string, b: Partial<Omit<DocumentInput, 'kind'>>) {
    return this.db.tx(async (tx) => {
      const d = await this.loadDoc(tx, id, true);
      if (d.status !== 'draft' && d.status !== 'sent') throw conflict('DOCUMENT_LOCKED', `A ${d.status} ${d.kind} can't be changed`);
      const lines = b.lines ?? d.lines;
      const rate = b.taxRateBp ?? d.taxRateBp;
      const inclusive = b.pricesIncludeTax ?? d.pricesIncludeTax;
      const t = documentTotals(lines, rate, inclusive);
      const billTo = b.customerId !== undefined || b.billTo ? await this.resolveBillTo(tx, b.customerId ?? d.customerId, b.billTo ?? d.billTo) : d.billTo;
      const [row] = await tx
        .update(salesDocuments)
        .set({
          ...(b.customerId !== undefined ? { customerId: b.customerId } : {}),
          billTo,
          ...(b.issueDate ? { issueDate: b.issueDate } : {}),
          ...(b.dueDate !== undefined ? { dueDate: b.dueDate } : {}),
          ...(b.notes !== undefined ? { notes: b.notes } : {}),
          lines,
          taxRateBp: rate,
          pricesIncludeTax: inclusive,
          subtotal: t.subtotal,
          taxAmount: t.taxAmount,
          total: t.total,
        })
        .where(eq(salesDocuments.id, id))
        .returning();
      return docDto(row);
    });
  }

  setStatus(id: string, to: SalesDocumentStatus) {
    return this.db.tx(async (tx) => {
      const d = await this.loadDoc(tx, id, true);
      if (d.status === to) return docDto(d);
      if (!canMoveDocument(d.kind, d.status, to)) throw conflict('DOCUMENT_BAD_MOVE', `A ${d.status} ${d.kind} can't be marked ${to}`);
      const now = new Date();
      const [row] = await tx
        .update(salesDocuments)
        .set({
          status: to,
          ...(to === 'sent' && !d.sentAt ? { sentAt: now } : {}),
          ...(to === 'paid' ? { paidAt: now, amountPaid: d.total } : {}),
          ...(to === 'void' ? { voidedAt: now } : {}),
        })
        .where(eq(salesDocuments.id, id))
        .returning();
      return docDto(row);
    });
  }

  /** An accepted (or sent) quote becomes an invoice with the same lines; the quote is marked converted. */
  convertQuote(s: StaffPrincipal, id: string) {
    return this.db.tx(async (tx) => {
      const q = await this.loadDoc(tx, id, true);
      if (q.kind !== 'quote') throw conflict('NOT_A_QUOTE', 'Only quotes can be turned into invoices');
      if (!['draft', 'sent', 'accepted'].includes(q.status)) throw conflict('DOCUMENT_BAD_MOVE', `A ${q.status} quote can't be turned into an invoice`);
      const number = await this.nextNumber(tx, s.tenantId, 'invoice');
      const today = new Date().toISOString().slice(0, 10);
      const [inv] = await tx
        .insert(salesDocuments)
        .values({
          tenantId: s.tenantId,
          kind: 'invoice',
          number,
          customerId: q.customerId,
          billTo: q.billTo,
          issueDate: today,
          dueDate: null,
          lines: q.lines,
          pricesIncludeTax: q.pricesIncludeTax,
          taxRateBp: q.taxRateBp,
          subtotal: q.subtotal,
          taxAmount: q.taxAmount,
          total: q.total,
          notes: q.notes,
          sourceQuoteId: q.id,
          createdById: s.id,
        })
        .returning();
      await tx.update(salesDocuments).set({ status: 'converted' }).where(eq(salesDocuments.id, q.id));
      return docDto(inv);
    });
  }

  deleteDraft(id: string) {
    return this.db.tx(async (tx) => {
      const d = await this.loadDoc(tx, id, true);
      if (d.status !== 'draft') throw conflict('DOCUMENT_NOT_DRAFT', 'Only drafts can be deleted; void it instead so the number stays accounted for');
      await tx.delete(salesDocuments).where(eq(salesDocuments.id, id));
      return { ok: true };
    });
  }

  private async loadDoc(tx: Tx, id: string, lock = false): Promise<DocRow> {
    const base = tx.select().from(salesDocuments).where(eq(salesDocuments.id, id));
    const [d] = lock ? await base.for('update') : await base;
    if (!d) throw notFound('Document', 'DOCUMENT_NOT_FOUND');
    return d;
  }

  private async resolveBillTo(tx: Tx, customerId: string | null, given: BillTo | null): Promise<BillTo> {
    if (customerId) {
      const [c] = await tx
        .select({ name: customers.fullName, email: customers.email, phone: customers.phone, address: customers.address })
        .from(customers)
        .where(eq(customers.id, customerId));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      return { name: given?.name || c.name, email: given?.email ?? c.email, phone: given?.phone ?? c.phone, address: given?.address ?? c.address, kraPin: given?.kraPin ?? null };
    }
    if (!given?.name?.trim()) throw unprocessable('BILL_TO_REQUIRED', 'Choose a customer or type who the document is for');
    return given;
  }

  /** INV-0001, QUO-0001: per ISP, per kind, never reused (voided numbers stay). */
  private async nextNumber(tx: Tx, tenantId: string, kind: SalesDocumentKind): Promise<string> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`sales-doc-${kind}:${tenantId}`}))`);
    const [r] = (
      await tx.execute(sql`
        select coalesce(max(substring(number from '[0-9]+$')::int), 0) + 1 as n
        from sales_documents where tenant_id = ${tenantId} and kind = ${kind}
      `)
    ).rows as { n: number }[];
    return `${PREFIX[kind]}-${String(Number(r?.n ?? 1)).padStart(4, '0')}`;
  }

  // ---------------------------------------------------------------- expenses

  /**
   * Everything the ISP paid out in the window: what it paid NetPort (plan, SMS credits) read from
   * platform payments, plus the expenses staff recorded. Dates are YYYY-MM-DD in the ISP's zone.
   */
  expenseReport(q: { from: string; to: string }) {
    return this.db.tx(async (tx) => {
      const tz = await this.tz(tx);
      const fromTs = sql`(${q.from}::date::timestamp at time zone ${tz})`;
      const toTs = sql`((${q.to}::date + 1)::timestamp at time zone ${tz})`;
      const netport = (
        await tx.execute(sql`
          select id, kind, provider, amount_kes as amount, coalesce(provider_receipt, '') as reference,
            to_char(coalesce(paid_at, created_at) at time zone ${tz}, 'YYYY-MM-DD') as day
          from platform_payments
          where tenant_id = app_current_tenant() and status = 'success' and coalesce(paid_at, created_at) >= ${fromTs} and coalesce(paid_at, created_at) < ${toTs}
          order by coalesce(paid_at, created_at) desc
          limit 1000
        `)
      ).rows as { id: string; kind: string; provider: string; amount: number; reference: string; day: string }[];
      const own = await tx
        .select()
        .from(expenses)
        .where(and(sql`${expenses.spentOn} >= ${q.from}::date`, sql`${expenses.spentOn} <= ${q.to}::date`))
        .orderBy(desc(expenses.spentOn), desc(expenses.createdAt))
        .limit(2000);

      const rows = [
        ...netport.map((p) => ({
          id: `np-${p.id}`,
          source: 'netport' as const,
          spentOn: p.day,
          category: (p.kind === 'sms_credits' ? 'sms' : 'netport'),
          vendor: 'NetPort',
          description: p.kind === 'sms_credits' ? 'Message top-up' : p.kind === 'ai_credits' ? 'Assistant (AI) credits' : p.kind === 'plan_start' ? 'NetPort plan (first payment)' : p.kind === 'prepay' ? 'NetPort plan, paid ahead' : 'NetPort plan invoice',
          amount: Number(p.amount),
          taxAmount: 0,
          reference: p.reference || null,
          editable: false,
        })),
        ...own.map((e) => ({ ...expenseDto(e), source: 'own' as const, editable: true })),
      ].sort((a, b) => (a.spentOn < b.spentOn ? 1 : a.spentOn > b.spentOn ? -1 : 0));

      const byCategory: Record<string, number> = {};
      for (const r of rows) byCategory[r.category] = (byCategory[r.category] ?? 0) + r.amount;
      return {
        range: q,
        rows,
        totals: {
          all: rows.reduce((n, r) => n + r.amount, 0),
          netport: rows.filter((r) => r.source === 'netport').reduce((n, r) => n + r.amount, 0),
          own: rows.filter((r) => r.source === 'own').reduce((n, r) => n + r.amount, 0),
          inputVat: rows.reduce((n, r) => n + r.taxAmount, 0),
          byCategory,
        },
      };
    });
  }

  createExpense(s: StaffPrincipal, b: ExpenseInput) {
    if ((b.taxAmount ?? 0) > b.amount) throw unprocessable('EXPENSE_TAX_TOO_HIGH', 'VAT cannot be more than the amount');
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .insert(expenses)
        .values({ tenantId: s.tenantId, ...b, vendor: b.vendor ?? null, reference: b.reference ?? null, taxAmount: b.taxAmount ?? 0, createdById: s.id })
        .returning();
      return expenseDto(row);
    });
  }

  updateExpense(id: string, b: Partial<ExpenseInput>) {
    return this.db.tx(async (tx) => {
      const [cur] = await tx.select().from(expenses).where(eq(expenses.id, id)).for('update');
      if (!cur) throw notFound('Expense', 'EXPENSE_NOT_FOUND');
      if ((b.taxAmount ?? cur.taxAmount) > (b.amount ?? cur.amount)) throw unprocessable('EXPENSE_TAX_TOO_HIGH', 'VAT cannot be more than the amount');
      const [row] = await tx.update(expenses).set(b).where(eq(expenses.id, id)).returning();
      return expenseDto(row);
    });
  }

  deleteExpense(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx.delete(expenses).where(eq(expenses.id, id)).returning({ id: expenses.id });
      if (!row) throw notFound('Expense', 'EXPENSE_NOT_FOUND');
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- VAT summary

  /**
   * Output VAT (paid subscriber invoices + the ISP's own invoices issued) against input VAT (expenses)
   * for a period: the two numbers a VAT return needs. Not a filing; the accountant checks it.
   */
  vatSummary(q: { from: string; to: string }) {
    return this.db.tx(async (tx) => {
      const tz = await this.tz(tx);
      const fromTs = sql`(${q.from}::date::timestamp at time zone ${tz})`;
      const toTs = sql`((${q.to}::date + 1)::timestamp at time zone ${tz})`;
      const one = async (s: SQL) => ((await tx.execute(s)).rows[0] ?? {}) as Record<string, number>;
      const subs = await one(sql`
        select coalesce(sum(amount), 0)::int as gross, coalesce(sum(tax_amount), 0)::int as vat, count(*)::int as n
        from invoices where tenant_id = app_current_tenant() and status = 'paid' and paid_at >= ${fromTs} and paid_at < ${toTs}`);
      const own = await one(sql`
        select coalesce(sum(total), 0)::int as gross, coalesce(sum(tax_amount), 0)::int as vat, count(*)::int as n
        from sales_documents where tenant_id = app_current_tenant() and kind = 'invoice' and status in ('sent', 'paid') and issue_date between ${q.from}::date and ${q.to}::date`);
      const inp = await one(sql`
        select coalesce(sum(amount), 0)::int as gross, coalesce(sum(tax_amount), 0)::int as vat, count(*)::int as n
        from expenses where tenant_id = app_current_tenant() and spent_on between ${q.from}::date and ${q.to}::date`);
      const outputVat = Number(subs.vat ?? 0) + Number(own.vat ?? 0);
      const inputVat = Number(inp.vat ?? 0);
      return {
        range: q,
        settings: await this.loadTax(tx),
        sales: {
          subscriberInvoices: { count: Number(subs.n ?? 0), gross: Number(subs.gross ?? 0), vat: Number(subs.vat ?? 0) },
          ownInvoices: { count: Number(own.n ?? 0), gross: Number(own.gross ?? 0), vat: Number(own.vat ?? 0) },
        },
        purchases: { count: Number(inp.n ?? 0), gross: Number(inp.gross ?? 0), vat: inputVat },
        outputVat,
        inputVat,
        netVatDue: outputVat - inputVat,
      };
    });
  }

  private async tz(tx: Tx): Promise<string> {
    const [s] = await tx.select({ tz: tenantSettings.timezone }).from(tenantSettings).where(sql`${tenantSettings.tenantId} = app_current_tenant()`);
    return s?.tz || 'Africa/Nairobi';
  }
}
