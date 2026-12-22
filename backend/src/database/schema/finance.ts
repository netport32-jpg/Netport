import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export type SalesDocumentKind = 'invoice' | 'quote';
export type SalesDocumentStatus = 'draft' | 'sent' | 'paid' | 'void' | 'accepted' | 'declined' | 'converted';

export interface SalesLine {
  description: string;
  quantity: number;
  /** Whole KES per unit. */
  unitPrice: number;
  /** false: exempt / zero-rated line. */
  taxable: boolean;
}

export interface BillTo {
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  kraPin?: string | null;
}

/** Invoices and quotes the ISP writes itself: installation fees, equipment, corporate links. */
export const salesDocuments = pgTable(
  'sales_documents',
  {
    id: pk(),
    tenantId: tenantRef(),
    kind: text('kind').$type<SalesDocumentKind>().notNull(),
    /** INV-0001 / QUO-0001, per ISP per kind. */
    number: text('number').notNull(),
    status: text('status').$type<SalesDocumentStatus>().notNull().default('draft'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    billTo: jsonb('bill_to').$type<BillTo>().notNull(),
    issueDate: date('issue_date').notNull(),
    /** Invoice: pay by. Quote: valid until. */
    dueDate: date('due_date'),
    lines: jsonb('lines').$type<SalesLine[]>().notNull(),
    pricesIncludeTax: boolean('prices_include_tax').notNull().default(true),
    taxRateBp: integer('tax_rate_bp').notNull().default(0),
    subtotal: integer('subtotal').notNull(),
    taxAmount: integer('tax_amount').notNull(),
    total: integer('total').notNull(),
    amountPaid: integer('amount_paid').notNull().default(0),
    notes: text('notes'),
    sourceQuoteId: uuid('source_quote_id').references((): AnyPgColumn => salesDocuments.id, { onDelete: 'set null' }),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    sentAt: ts('sent_at'),
    paidAt: ts('paid_at'),
    voidedAt: ts('voided_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('sales_documents_number_uq').on(t.tenantId, t.kind, t.number),
    index('sales_documents_list_idx').on(t.tenantId, t.kind, t.issueDate.desc()),
    index('sales_documents_customer_idx').on(t.customerId).where(sql`customer_id is not null`),
    index('sales_documents_source_idx').on(t.sourceQuoteId).where(sql`source_quote_id is not null`),
    index('sales_documents_created_by_idx').on(t.createdById).where(sql`created_by_id is not null`),
    check('sales_documents_kind_ck', sql`kind in ('invoice', 'quote')`),
    check('sales_documents_status_ck', sql`status in ('draft', 'sent', 'paid', 'void', 'accepted', 'declined', 'converted')`),
    check('sales_documents_money_ck', sql`subtotal >= 0 and tax_amount >= 0 and total >= 0 and amount_paid >= 0`),
  ],
);

export const EXPENSE_CATEGORIES = ['bandwidth', 'equipment', 'salaries', 'transport', 'rent', 'power', 'licences', 'marketing', 'netport', 'sms', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/** What the ISP spends, entered by staff (NetPort charges are read from platform_payments). */
export const expenses = pgTable(
  'expenses',
  {
    id: pk(),
    tenantId: tenantRef(),
    spentOn: date('spent_on').notNull(),
    category: text('category').$type<ExpenseCategory>().notNull(),
    vendor: text('vendor'),
    description: text('description').notNull(),
    amount: integer('amount').notNull(),
    /** Input VAT inside `amount` (claimable when VAT-registered). */
    taxAmount: integer('tax_amount').notNull().default(0),
    reference: text('reference'),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('expenses_tenant_date_idx').on(t.tenantId, t.spentOn.desc()),
    index('expenses_created_by_idx').on(t.createdById).where(sql`created_by_id is not null`),
    check('expenses_amount_ck', sql`amount > 0 and tax_amount >= 0 and tax_amount <= amount`),
  ],
);
