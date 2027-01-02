import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { customers, payments } from './billing';
import { platformPayments, tenants } from './platform';

/** Who may know about tax invoices. Each step is opened by NetPort's owner; `hidden` is the start. */
export const TAX_STAGES = ['hidden', 'practice', 'netport', 'chosen', 'all'] as const;
export type TaxStage = (typeof TAX_STAGES)[number];

export const taxStage = pgTable('tax_stage', {
  id: text('id').primaryKey().default('main'),
  stage: text('stage').$type<TaxStage>().notNull().default('hidden'),
  /** Emergency pause: invoices wait in a queue, payments and internet carry on. */
  paused: boolean('paused').notNull().default(false),
  pauseReason: text('pause_reason'),
  pausedAt: ts('paused_at'),
  /** Most real documents one seller sends a day in its first week, so a wrong tax code cannot spread. */
  firstWeekLimit: integer('first_week_limit').notNull().default(100),
  updatedAt: updatedAt(),
});

/** Every change of the stage, the pause or an ISP's access. The app may only add lines. */
export const taxStageLog = pgTable('tax_stage_log', {
  id: pk(),
  what: text('what').$type<'stage' | 'pause' | 'isp' | 'proof' | 'limit' | 'approval'>().notNull(),
  fromValue: text('from_value'),
  toValue: text('to_value').notNull(),
  reason: text('reason').notNull(),
  /** Checks that were not met when a stage was opened anyway. */
  missing: jsonb('missing').$type<string[]>().notNull().default([]),
  byName: text('by_name').notNull(),
  createdAt: createdAt(),
});

/** What only a person can confirm, such as "the accountant approved the rules". */
export const taxProofs = pgTable('tax_proofs', {
  key: text('key').primaryKey(),
  confirmed: boolean('confirmed').notNull(),
  note: text('note').notNull(),
  byName: text('by_name').notNull(),
  updatedAt: updatedAt(),
});

export type TaxSellerKind = 'netport' | 'practice' | 'isp';
export type TaxMode = 'off' | 'automatic' | 'by_hand';
export type TaxEnvironment = 'practice' | 'test' | 'live';
export type TaxCode = 'A' | 'B' | 'C' | 'D' | 'E';
/** Steps outside NetPort that the seller ticks off. */
export type TaxStep = 'agreement' | 'kra_signup' | 'accountant';

export const taxSellers = pgTable(
  'tax_sellers',
  {
    id: pk(),
    /** Empty for NetPort itself and for the practice seller. */
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<TaxSellerKind>().notNull(),
    /** Chosen by name in stage `chosen`. */
    allowed: boolean('allowed').notNull().default(false),
    mode: text('mode').$type<TaxMode>().notNull().default('off'),
    /** Only payments from this day on (Kenyan time) get a document. */
    startDate: date('start_date'),
    kraPin: text('kra_pin'),
    registeredName: text('registered_name'),
    address: text('address'),
    branch: text('branch'),
    vatRegistered: boolean('vat_registered'),
    /** The provider has no field for excise duty, so NetPort must clear these sellers first. */
    chargesExcise: boolean('charges_excise'),
    exciseCleared: boolean('excise_cleared').notNull().default(false),
    hotspotSales: text('hotspot_sales').$type<'each' | 'leave_out'>(),
    environment: text('environment').$type<'test' | 'live'>(),
    apiKeyEnc: text('api_key_enc'),
    apiKeyLast4: text('api_key_last4'),
    callbackToken: text('callback_token').notNull().default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
    connectedAt: ts('connected_at'),
    connectedName: text('connected_name'),
    connectionProblem: text('connection_problem'),
    connectionProblemAt: ts('connection_problem_at'),
    steps: jsonb('steps').$type<Partial<Record<TaxStep, string>>>().notNull().default({}),
    numberPrefix: text('number_prefix').notNull(),
    nextNumber: integer('next_number').notNull().default(1),
    firstLiveAt: ts('first_live_at'),
    /** NetPort's owner has looked at this seller's first real invoice and let it go. */
    firstApprovedAt: ts('first_approved_at'),
    firstApprovedBy: text('first_approved_by'),
    /** The provider did not answer: nothing of this seller is tried before this time. */
    restUntil: ts('rest_until'),
    failedTries: integer('failed_tries').notNull().default(0),
    toldAt: ts('told_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tax_sellers_isp_uq').on(t.tenantId).where(sql`tenant_id is not null`),
    uniqueIndex('tax_sellers_own_uq').on(t.kind).where(sql`tenant_id is null`),
    uniqueIndex('tax_sellers_callback_uq').on(t.callbackToken),
  ],
);

/** The KRA tax code of each package, confirmed by the seller. NetPort never decides it. */
export const taxLines = pgTable(
  'tax_lines',
  {
    sellerId: uuid('seller_id').notNull().references(() => taxSellers.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    lineKey: text('line_key').notNull(),
    taxCode: text('tax_code').$type<TaxCode>().notNull(),
    classCode: text('class_code').notNull(),
    confirmedBy: text('confirmed_by').notNull(),
    confirmedAt: ts('confirmed_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.sellerId, t.lineKey] }), index('tax_lines_tenant_id_fk_idx').on(t.tenantId)],
);

export interface PracticeCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export const taxPracticeRuns = pgTable('tax_practice_runs', {
  id: pk(),
  status: text('status').$type<'running' | 'passed' | 'failed'>().notNull().default('running'),
  payments: integer('payments').notNull(),
  results: jsonb('results').$type<PracticeCheck[]>(),
  byName: text('by_name').notNull(),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
});

/** What the made-up KRA of a practice run accepted, counted apart from our own records. */
export const taxPracticeReceipts = pgTable(
  'tax_practice_receipts',
  {
    runId: uuid('run_id').notNull().references(() => taxPracticeRuns.id, { onDelete: 'cascade' }),
    reference: text('reference').notNull(),
    id: text('id').notNull(),
    kind: text('kind').$type<'invoice' | 'credit_note'>().notNull(),
    originalId: text('original_id'),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    taxCents: bigint('tax_cents', { mode: 'number' }).notNull(),
    saleDate: date('sale_date').notNull(),
    readyAt: ts('ready_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.reference] })],
);

export type TaxDocStatus = 'needs_details' | 'waiting' | 'sent' | 'accepted' | 'refused' | 'by_hand';

/**
 * One tax invoice or credit note. `source_key` names the money it is for, so that one payment can
 * never get two. The database refuses to change or delete one that was sent (migration 0068).
 */
export const taxDocuments = pgTable(
  'tax_documents',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    sellerId: uuid('seller_id').notNull().references(() => taxSellers.id, { onDelete: 'cascade' }),
    environment: text('environment').$type<TaxEnvironment>().notNull(),
    kind: text('kind').$type<'invoice' | 'credit_note'>().notNull(),
    number: text('number').notNull(),
    sourceKey: text('source_key').notNull(),
    paymentId: uuid('payment_id').references(() => payments.id),
    platformPaymentId: uuid('platform_payment_id').references(() => platformPayments.id, { onDelete: 'set null' }),
    buyerTenantId: uuid('buyer_tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    runId: uuid('run_id').references(() => taxPracticeRuns.id, { onDelete: 'cascade' }),
    originalId: uuid('original_id').references((): AnyPgColumn => taxDocuments.id),
    reason: text('reason'),
    soldAt: ts('sold_at').notNull(),
    lineKey: text('line_key').notNull(),
    description: text('description').notNull(),
    priceCents: bigint('price_cents', { mode: 'number' }).notNull(),
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    taxCode: text('tax_code').$type<TaxCode>(),
    classCode: text('class_code'),
    taxCents: bigint('tax_cents', { mode: 'number' }),
    payCode: text('pay_code').notNull(),
    buyerName: text('buyer_name'),
    buyerPin: text('buyer_pin'),
    sellerName: text('seller_name'),
    sellerPin: text('seller_pin'),
    sellerAddress: text('seller_address'),
    status: text('status').$type<TaxDocStatus>().notNull().default('waiting'),
    /** What to fix, in plain words. */
    problem: text('problem'),
    tries: integer('tries').notNull().default(0),
    nextTryAt: ts('next_try_at').notNull().defaultNow(),
    claimedUntil: ts('claimed_until'),
    /** It was handed over but no answer came: ask the provider before sending it again. */
    unsure: boolean('unsure').notNull().default(false),
    firstSentAt: ts('first_sent_at'),
    providerId: text('provider_id'),
    byHand: boolean('by_hand').notNull().default(false),
    kraNumber: text('kra_number'),
    kraSerial: text('kra_serial'),
    kraSignature: text('kra_signature'),
    kraInternal: text('kra_internal'),
    kraUrl: text('kra_url'),
    acceptedAt: ts('accepted_at'),
    amountDiffers: boolean('amount_differs').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tax_documents_source_uq').on(t.sellerId, t.sourceKey),
    uniqueIndex('tax_documents_number_uq').on(t.sellerId, t.number),
    index('tax_documents_due_idx').on(t.sellerId, t.nextTryAt).where(sql`status in ('waiting','sent')`),
    index('tax_documents_list_idx').on(t.sellerId, t.environment, t.soldAt),
    index('tax_documents_open_idx').on(t.sellerId, t.status).where(sql`status <> 'accepted'`),
    index('tax_documents_tenant_id_fk_idx').on(t.tenantId),
    index('tax_documents_payment_id_fk_idx').on(t.paymentId).where(sql`payment_id is not null`),
    index('tax_documents_platform_payment_id_fk_idx').on(t.platformPaymentId).where(sql`platform_payment_id is not null`),
    index('tax_documents_buyer_tenant_id_fk_idx').on(t.buyerTenantId, t.soldAt).where(sql`buyer_tenant_id is not null`),
    index('tax_documents_customer_id_fk_idx').on(t.customerId, t.soldAt).where(sql`customer_id is not null`),
    index('tax_documents_run_id_fk_idx').on(t.runId).where(sql`run_id is not null`),
    index('tax_documents_original_id_fk_idx').on(t.originalId).where(sql`original_id is not null`),
  ],
);

/** Each night: what was paid against what KRA has. `differences` are codes with a count. */
export interface TaxDifference {
  key: 'no_invoice' | 'not_accepted' | 'refused' | 'amount' | 'missing_at_provider' | 'unknown_at_provider' | 'no_credit_note';
  count: number;
  numbers: string[];
}
export const taxDayChecks = pgTable(
  'tax_day_checks',
  {
    sellerId: uuid('seller_id').notNull().references(() => taxSellers.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    payments: integer('payments').notNull(),
    invoices: integer('invoices').notNull(),
    creditNotes: integer('credit_notes').notNull(),
    paidCents: bigint('paid_cents', { mode: 'number' }).notNull(),
    invoicedCents: bigint('invoiced_cents', { mode: 'number' }).notNull(),
    creditedCents: bigint('credited_cents', { mode: 'number' }).notNull(),
    withProvider: boolean('with_provider').notNull(),
    differences: jsonb('differences').$type<TaxDifference[]>().notNull().default([]),
    checkedAt: ts('checked_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.sellerId, t.day] }), index('tax_day_checks_tenant_id_fk_idx').on(t.tenantId)],
);
