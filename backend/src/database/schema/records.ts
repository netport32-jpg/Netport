import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts } from './_common';
import { tenants } from './platform';
import { customers } from './billing';

export const RECORD_RULE_KEYS = ['closed_tickets', 'message_records', 'activity_log'] as const;
export type RecordRuleKey = (typeof RECORD_RULE_KEYS)[number];

/** NetPort's switches for removing old records. No row = off. */
export const recordRules = pgTable(
  'record_rules',
  {
    key: text('key').$type<RecordRuleKey>().primaryKey(),
    enabled: boolean('enabled').notNull().default(false),
    changedByName: text('changed_by_name').notNull(),
    changedAt: ts('changed_at').notNull().defaultNow(),
  },
  () => [check('record_rules_key_ck', sql`key in ('closed_tickets','message_records','activity_log')`)],
);

/** Stops every kind of erasing while it is open. Without a customer it covers the whole ISP (set by NetPort). */
export const legalHolds = pgTable(
  'legal_holds',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    placedByName: text('placed_by_name').notNull(),
    createdAt: createdAt(),
    releasedAt: ts('released_at'),
    releasedByName: text('released_by_name'),
    releaseNote: text('release_note'),
  },
  (t) => [
    uniqueIndex('legal_holds_customer_uq').on(t.customerId).where(sql`released_at is null and customer_id is not null`),
    uniqueIndex('legal_holds_isp_uq').on(t.tenantId).where(sql`released_at is null and customer_id is null`),
    index('legal_holds_tenant_idx').on(t.tenantId),
    index('legal_holds_customer_id_fk_idx').on(t.customerId),
  ],
);

export const POLICY_DOCUMENTS = ['terms', 'privacy', 'refunds', 'processing'] as const;
export type PolicyDocument = (typeof POLICY_DOCUMENTS)[number];

/** Emails to every ISP owner before new NetPort wording applies. */
export const policyNotices = pgTable(
  'policy_notices',
  {
    id: pk(),
    document: text('document').$type<PolicyDocument>().notNull(),
    appliesOn: date('applies_on').notNull(),
    summary: text('summary').notNull(),
    sentTo: integer('sent_to').notNull().default(0),
    sentByName: text('sent_by_name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('policy_notices_once_uq').on(t.document, t.appliesOn), check('policy_notices_document_ck', sql`document in ('terms','privacy','refunds','processing')`)],
);

/** NetPort's emergency switches over all ISPs. No row = running normally. */
export const platformSwitches = pgTable(
  'platform_switches',
  {
    key: text('key').$type<'ai'>().primaryKey(),
    off: boolean('off').notNull().default(false),
    reason: text('reason').notNull(),
    changedByName: text('changed_by_name').notNull(),
    changedAt: ts('changed_at').notNull().defaultNow(),
  },
  () => [check('platform_switches_key_ck', sql`key in ('ai')`)],
);
