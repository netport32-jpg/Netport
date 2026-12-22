import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';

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
