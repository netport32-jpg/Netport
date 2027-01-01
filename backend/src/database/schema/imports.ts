import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers, payments } from './billing';
import { tenantCollectionAccounts } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

// ---------------------------------------------------------------- custom fields (MASTER_PLAN §25.2)

export type CustomFieldEntity = 'customer' | 'service' | 'site';
export type CustomFieldType = 'text' | 'number' | 'date' | 'select' | 'boolean';

/** Tenant-defined fields; values live in `custom_fields` jsonb on the entity, keyed by `key`. */
export const customFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    id: pk(),
    tenantId: tenantRef(),
    entity: text('entity').$type<CustomFieldEntity>().notNull(),
    /** Stable machine key (snake_case); the label can change, the key cannot. */
    key: text('key').notNull(),
    label: text('label').notNull(),
    type: text('type').$type<CustomFieldType>().notNull(),
    options: text('options').array().notNull().default(sql`'{}'::text[]`),
    required: boolean('required').notNull().default(false),
    /** Shown as a column / filter in lists. */
    showInList: boolean('show_in_list').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    archivedAt: ts('archived_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('custom_fields_tenant_key_uq').on(t.tenantId, t.entity, t.key)],
);

// ---------------------------------------------------------------- mapping importer (§25.1)

export type ImportTarget = 'customers' | 'payments';

/** A saved column mapping (e.g. "Splynx export", "Old Excel sheet"). */
export const importMappings = pgTable(
  'import_mappings',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    target: text('target').$type<ImportTarget>().notNull(),
    mapping: jsonb('mapping').$type<Record<string, unknown>>().notNull(),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('import_mappings_name_uq').on(t.tenantId, sql`lower(${t.name})`)],
);

export type ImportRunStatus = 'completed' | 'failed' | 'undone';

export interface ImportRowError {
  row: number;
  field: string | null;
  message: string;
}

export const importRuns = pgTable(
  'import_runs',
  {
    id: pk(),
    tenantId: tenantRef(),
    target: text('target').$type<ImportTarget>().notNull(),
    fileName: text('file_name'),
    sourceSystem: text('source_system'),
    mapping: jsonb('mapping').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<ImportRunStatus>().notNull(),
    totalRows: integer('total_rows').notNull().default(0),
    createdCount: integer('created_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    errorCount: integer('error_count').notNull().default(0),
    errors: jsonb('errors').$type<ImportRowError[]>().notNull().default(sql`'[]'::jsonb`),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    completedAt: ts('completed_at'),
    undoneAt: ts('undone_at'),
  },
  (t) => [index('import_runs_tenant_idx').on(t.tenantId, t.createdAt)],
);

export type ImportItemEntity = 'customer' | 'service_account' | 'credit' | 'legacy_payment';

/** What a run created, so it can be undone (only rows nothing else has touched since). */
export const importRunItems = pgTable(
  'import_run_items',
  {
    tenantId: tenantRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => importRuns.id, { onDelete: 'cascade' }),
    entity: text('entity').$type<ImportItemEntity>().notNull(),
    entityId: uuid('entity_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.entity, t.entityId] })],
);

/** Payment history from the old system: read-only, for statements; never re-processed. */
export const legacyPayments = pgTable(
  'legacy_payments',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    paidAt: ts('paid_at').notNull(),
    method: text('method'),
    reference: text('reference'),
    note: text('note'),
    externalRef: text('external_ref'),
    sourceSystem: text('source_system'),
    importRunId: uuid('import_run_id').references(() => importRuns.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('legacy_payments_import_run_id_fk_idx').on(t.importRunId),
    index('legacy_payments_customer_id_fk_idx').on(t.customerId),
    index('legacy_payments_customer_idx').on(t.tenantId, t.customerId, t.paidAt),
    uniqueIndex('legacy_payments_ref_uq').on(t.tenantId, t.sourceSystem, t.externalRef).where(sql`external_ref is not null`),
  ],
);

// ---------------------------------------------------------------- statement uploads

/** `stopped`: the server restarted half-way. Importing the file again finishes it. */
export type StatementImportStatus = 'running' | 'completed' | 'stopped';
export type StatementUndoStatus = 'requested' | 'running' | 'done';

/** One uploaded M-Pesa or bank statement. */
export const statementImports = pgTable(
  'statement_imports',
  {
    id: pk(),
    tenantId: tenantRef(),
    provider: text('provider').$type<'mpesa' | 'bank'>().notNull(),
    /** The Paybill or Till the statement is for, when it is known. */
    collectionAccountId: uuid('collection_account_id').references(() => tenantCollectionAccounts.id, { onDelete: 'set null' }),
    fileName: text('file_name'),
    /** SHA-256 of the rows, so a file and the same text pasted count as one. */
    fileHash: text('file_hash').notNull(),
    /** One per preview: pressing Confirm twice is one import. */
    requestKey: uuid('request_key'),
    status: text('status').$type<StatementImportStatus>().notNull().default('running'),
    periodFrom: ts('period_from'),
    periodTo: ts('period_to'),
    lineCount: integer('line_count').notNull().default(0),
    /** Money out, fees and failed lines: counted, not kept. */
    ignoredCount: integer('ignored_count').notNull().default(0),
    importedById: uuid('imported_by_id'),
    completedAt: ts('completed_at'),
    undoStatus: text('undo_status').$type<StatementUndoStatus>(),
    undoReason: text('undo_reason'),
    undoRequestedById: uuid('undo_requested_by_id'),
    undoRequestedAt: ts('undo_requested_at'),
    undoDecidedById: uuid('undo_decided_by_id'),
    undoSelfApproved: boolean('undo_self_approved').notNull().default(false),
    undoneAt: ts('undone_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('statement_imports_request_uq').on(t.tenantId, t.requestKey).where(sql`request_key is not null`),
    uniqueIndex('statement_imports_running_uq').on(t.tenantId, t.fileHash).where(sql`status = 'running'`),
    index('statement_imports_tenant_idx').on(t.tenantId, t.createdAt),
    index('statement_imports_hash_idx').on(t.tenantId, t.fileHash),
    index('statement_imports_collection_account_id_fk_idx').on(t.collectionAccountId),
  ],
);

/**
 * credited: on a customer's account now. claim: the same, by confirming what a customer had reported.
 * recorded: NetPort already had it. held: may be a repeat, staff decide. unmatched: no customer yet.
 * small: under one shilling, kept but nothing to credit.
 */
export type StatementOutcome = 'credited' | 'claim' | 'recorded' | 'held' | 'unmatched' | 'small' | 'error';

/** What one line of a statement did. Saved together with the money it moved. */
export const statementImportLines = pgTable(
  'statement_import_lines',
  {
    id: pk(),
    tenantId: tenantRef(),
    importId: uuid('import_id')
      .notNull()
      .references(() => statementImports.id, { onDelete: 'cascade' }),
    line: integer('line').notNull(),
    code: text('code'),
    amountCents: bigint('amount_cents', { mode: 'number' }),
    paidAt: ts('paid_at'),
    accountRef: text('account_ref'),
    outcome: text('outcome').$type<StatementOutcome>().notNull(),
    message: text('message'),
    paymentId: uuid('payment_id').references(() => payments.id),
    /** This import made the payment row. */
    createdPayment: boolean('created_payment').notNull().default(false),
    /** This import put the money on the customer's account. */
    creditedPayment: boolean('credited_payment').notNull().default(false),
    undoResult: text('undo_result').$type<'reversed' | 'withdrawn' | 'kept'>(),
    undoMessage: text('undo_message'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('statement_import_lines_line_uq').on(t.importId, t.line),
    index('statement_import_lines_code_idx').on(t.importId, t.code),
    index('statement_import_lines_tenant_id_fk_idx').on(t.tenantId),
    index('statement_import_lines_payment_id_fk_idx').on(t.paymentId),
  ],
);

/** Asking M-Pesa for payments NetPort never heard about, per collection account. No row means off. */
export const missedPaymentChecks = pgTable(
  'missed_payment_checks',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => tenantCollectionAccounts.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    enabled: boolean('enabled').notNull().default(false),
    /** The Safaricom line in the Paybill's records; Safaricom asks for it once. */
    nominatedNumber: text('nominated_number'),
    registeredAt: ts('registered_at'),
    lastCheckedAt: ts('last_checked_at'),
    /** M-Pesa was asked about everything up to this moment. */
    coveredUntil: ts('covered_until'),
    lastError: text('last_error'),
    lastRecoveredAt: ts('last_recovered_at'),
    recoveredCount: integer('recovered_count').notNull().default(0),
    /** A time M-Pesa no longer answers for (older than 48 hours): it needs a statement. */
    gapFrom: ts('gap_from'),
    gapTo: ts('gap_to'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('missed_payment_checks_tenant_id_fk_idx').on(t.tenantId), index('missed_payment_checks_due_idx').on(t.lastCheckedAt).where(sql`enabled`)],
);
