import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { customers, invoices, payments, plans, ticketCategories, tickets } from '../database/schema';
import { BillingService } from '../billing/billing.service';
import { CustomersService } from '../customers/customers.service';
import { TicketsService } from '../tickets/tickets.service';
import { PaymentsService } from '../payments/payments.service';

export interface V1Page {
  page: number;
  limit: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const page = <T>(data: T[], total: number, q: V1Page) => ({
  data,
  meta: { page: q.page, limit: q.limit, total, has_more: q.page * q.limit < total },
});

type CustomerRow = typeof customers.$inferSelect;
type SubRow = { status: string; started_at: Date | null; expires_at: Date | null; plan_id: string | null; plan_name: string | null; plan_price: number | null } | undefined;

/** Public shapes: snake_case, stable, no internal or secret fields. */
const customerOut = (c: CustomerRow, sub?: SubRow, balance?: number) => ({
  id: c.id,
  account_number: c.accountNumber,
  name: c.fullName,
  phone: c.phone,
  email: c.email,
  status: c.status,
  address: c.address,
  area: c.area,
  location: c.latitude != null && c.longitude != null ? { latitude: c.latitude, longitude: c.longitude } : null,
  ...(sub !== undefined || balance !== undefined
    ? {
        subscription: sub
          ? { status: sub.status, plan_id: sub.plan_id, plan_name: sub.plan_name, price: sub.plan_price, started_at: iso(sub.started_at), expires_at: iso(sub.expires_at) }
          : null,
        balance: balance ?? 0,
      }
    : {}),
  created_at: iso(c.createdAt),
  updated_at: iso(c.updatedAt),
});

/** Reads and writes behind /v1. Every query runs with the API key's ISP as the RLS tenant. */
@Injectable()
export class V1Service {
  constructor(
    private readonly db: DatabaseService,
    private readonly customersSvc: CustomersService,
    private readonly ticketsSvc: TicketsService,
    private readonly billing: BillingService,
    private readonly paymentsSvc: PaymentsService,
  ) {}

  listCustomers(q: V1Page & { search?: string; status?: string; updated_since?: string }) {
    return this.db.tx(async (tx) => {
      const term = q.search?.trim();
      const where = and(
        isNull(customers.deletedAt),
        q.status ? eq(customers.status, q.status as CustomerRow['status']) : undefined,
        q.updated_since ? gte(customers.updatedAt, new Date(q.updated_since)) : undefined,
        term ? or(ilike(customers.fullName, like(term)), ilike(customers.accountNumber, like(term)), ilike(customers.phone, like(term)), ilike(customers.email, like(term))) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(customers).where(where);
      const rows = await tx
        .select()
        .from(customers)
        .where(where)
        .orderBy(desc(customers.updatedAt), asc(customers.id))
        .limit(q.limit)
        .offset((q.page - 1) * q.limit);
      return page(rows.map((c) => customerOut(c)), total, q);
    });
  }

  getCustomer(idOrAccount: string) {
    return this.db.tx(async (tx) => {
      const c = await this.findCustomer(tx, idOrAccount);
      const [sub] = (
        await tx.execute(sql`
          select s.status, s.started_at, s.expires_at, p.id as plan_id, p.name as plan_name, p.price as plan_price
          from subscriptions s left join plans p on p.id = s.plan_id
          where s.customer_id = ${c.id}
          order by (s.status = 'active') desc, s.created_at desc
          limit 1`)
      ).rows as SubRow[];
      return customerOut(c, sub ?? undefined, await this.billing.balance(tx, c.id));
    });
  }

  async updateCustomer(idOrAccount: string, patch: { email?: string | null; address?: string | null; area?: string | null; name?: string }) {
    const id = await this.db.tx(async (tx) => (await this.findCustomer(tx, idOrAccount)).id);
    await this.customersSvc.update(id, {
      ...(patch.name !== undefined ? { fullName: patch.name } : {}),
      ...(patch.email !== undefined ? { email: patch.email } : {}),
      ...(patch.address !== undefined ? { address: patch.address } : {}),
      ...(patch.area !== undefined ? { area: patch.area } : {}),
    });
    return this.getCustomer(id);
  }

  /** Same rules as the console: plan limits, unique phone and email, set-password SMS to the customer. */
  async createCustomer(tenantId: string, b: { name: string; phone: string; email?: string | null; address?: string | null; area?: string | null; plan_id?: string; notes?: string | null }) {
    const made = await this.customersSvc.create(
      { tenantId },
      { fullName: b.name, phone: b.phone, email: b.email ?? null, address: b.address ?? null, area: b.area ?? null, notes: b.notes ?? null, ...(b.plan_id ? { planId: b.plan_id } : {}) },
    );
    const out = await this.getCustomer(made.id);
    return { ...out, invoice: made.invoice ? { id: made.invoice.id, number: made.invoice.number, amount: made.invoice.amount, status: made.invoice.status } : null };
  }

  async recordPayment(
    tenantId: string,
    key: { id: string; name: string },
    b: { customer_id: string; amount: number; method: 'mpesa' | 'bank' | 'cash'; reference?: string; note?: string; paid_at?: string },
    credit: boolean,
    idempotencyKey?: string,
  ) {
    const customerId = await this.db.tx(async (tx) => (await this.findCustomer(tx, b.customer_id)).id);
    const p = await this.paymentsSvc.recordFromApi(
      tenantId,
      key,
      { customerId, amount: b.amount, provider: b.method === 'cash' ? 'manual' : b.method, reference: b.reference, note: b.note, paidAt: b.paid_at, idempotencyKey },
      credit,
    );
    return {
      id: p.id,
      customer_id: p.customerId,
      amount: p.amount,
      status: p.status,
      method: b.method,
      receipt: p.providerRef ?? null,
      credited: p.status === 'success',
      needs_approval: p.status === 'pending_approval',
      replayed: 'replayed' in p ? !!p.replayed : false,
      paid_at: p.completedAt ?? null,
      created_at: p.createdAt,
    };
  }

  listPlans() {
    return this.db.tx(async (tx) => {
      const rows = await tx.select().from(plans).where(and(eq(plans.isActive, true), isNull(plans.deletedAt))).orderBy(asc(plans.price));
      return {
        data: rows.map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          price: p.price,
          download_mbps: p.speedMbps,
          upload_mbps: p.uploadMbps,
          validity: { unit: p.validityUnit, value: p.validityValue },
          data_cap_mb: p.dataCapMb,
          description: p.description,
        })),
      };
    });
  }

  listPayments(q: V1Page & { status?: string; customer_id?: string; from?: string; to?: string }) {
    return this.db.tx(async (tx) => {
      const where = and(
        q.status ? eq(payments.status, q.status as (typeof payments.$inferSelect)['status']) : undefined,
        q.customer_id ? eq(payments.customerId, q.customer_id) : undefined,
        q.from ? gte(payments.createdAt, new Date(q.from)) : undefined,
        q.to ? lt(payments.createdAt, new Date(q.to)) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(payments).where(where);
      const rows = await tx.select().from(payments).where(where).orderBy(desc(payments.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
      return page(
        rows.map((p) => ({
          id: p.id,
          customer_id: p.customerId,
          invoice_id: p.invoiceId,
          amount: p.amount,
          amount_received: p.amountReceived,
          currency: p.currency,
          status: p.status,
          provider: p.provider,
          method: p.method,
          receipt: p.providerReceipt,
          claimed_receipt: p.claimedReference,
          duplicate_of: p.duplicateOfId,
          phone: p.phone,
          payer_name: p.payerName,
          paid_at: iso(p.paidAt),
          created_at: iso(p.createdAt),
        })),
        total,
        q,
      );
    });
  }

  listInvoices(q: V1Page & { status?: string; customer_id?: string }) {
    return this.db.tx(async (tx) => {
      const where = and(
        q.status ? eq(invoices.status, q.status as (typeof invoices.$inferSelect)['status']) : undefined,
        q.customer_id ? eq(invoices.customerId, q.customer_id) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(invoices).where(where);
      const rows = await tx.select().from(invoices).where(where).orderBy(desc(invoices.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
      return page(
        rows.map((i) => ({
          id: i.id,
          number: i.number,
          customer_id: i.customerId,
          plan_id: i.planId,
          kind: i.kind,
          subtotal: i.subtotal,
          discount: i.discount,
          amount: i.amount,
          tax_amount: i.taxAmount,
          tax_rate_bp: i.taxRateBp,
          status: i.status,
          description: i.description,
          due_at: iso(i.dueAt),
          paid_at: iso(i.paidAt),
          created_at: iso(i.createdAt),
        })),
        total,
        q,
      );
    });
  }

  listTickets(q: V1Page & { status?: string; customer_id?: string }) {
    return this.db.tx(async (tx) => {
      const where = and(
        q.status ? eq(tickets.status, q.status as (typeof tickets.$inferSelect)['status']) : undefined,
        q.customer_id ? eq(tickets.customerId, q.customer_id) : undefined,
      );
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(tickets).where(where);
      const rows = await tx
        .select({ t: tickets, category: ticketCategories.slug })
        .from(tickets)
        .leftJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
        .where(where)
        .orderBy(desc(tickets.createdAt))
        .limit(q.limit)
        .offset((q.page - 1) * q.limit);
      return page(rows.map(({ t, category }) => ticketOut(t, category)), total, q);
    });
  }

  async createTicket(apiKeyName: string, b: { customer_id: string; subject: string; description: string; category?: string }) {
    const c = await this.db.tx((tx) => this.findCustomer(tx, b.customer_id));
    const tenantId = c.tenantId;
    const made = await this.ticketsSvc.createFromAssistant(
      tenantId,
      c.id,
      { categorySlug: b.category ?? 'general', subject: b.subject, description: b.description },
      `Opened through the API (key "${apiKeyName}")`,
    );
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .select({ t: tickets, category: ticketCategories.slug })
        .from(tickets)
        .leftJoin(ticketCategories, eq(ticketCategories.id, tickets.categoryId))
        .where(eq(tickets.id, made.id));
      return ticketOut(row.t, row.category);
    });
  }

  private async findCustomer(tx: Parameters<Parameters<DatabaseService['tx']>[0]>[0], idOrAccount: string): Promise<CustomerRow> {
    const by: SQL = UUID_RE.test(idOrAccount) ? eq(customers.id, idOrAccount) : eq(customers.accountNumber, idOrAccount);
    const [c] = await tx.select().from(customers).where(and(by, isNull(customers.deletedAt)));
    if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
    return c;
  }
}

const ticketOut = (t: typeof tickets.$inferSelect, category: string | null) => ({
  id: t.id,
  customer_id: t.customerId,
  category,
  subject: t.subject,
  description: t.description,
  status: t.status,
  priority: t.priority,
  sla_due_at: iso(t.slaDueAt),
  resolved_at: iso(t.resolvedAt),
  created_at: iso(t.createdAt),
  updated_at: iso(t.updatedAt),
});

