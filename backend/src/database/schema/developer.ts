import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

/** Per-ISP API keys. Only a keyed hash of the key is stored; the key is shown once. */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    /** First characters of the key ("np_live_ab12cd34"): how a key is found and recognised. */
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: text('scopes').array().notNull(),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    lastUsedAt: ts('last_used_at'),
    lastUsedIp: text('last_used_ip'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('api_keys_prefix_uq').on(t.prefix),
    index('api_keys_tenant_idx').on(t.tenantId, t.createdAt.desc()),
    index('api_keys_created_by_idx').on(t.createdById).where(sql`created_by_id is not null`),
    check('api_keys_scopes_ck', sql`cardinality(scopes) > 0`),
  ],
);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: pk(),
    tenantId: tenantRef(),
    url: text('url').notNull(),
    description: text('description'),
    events: text('events').array().notNull(),
    /** Signing secret, encrypted with the tenant's key. */
    secretEnc: text('secret_enc').notNull(),
    active: boolean('active').notNull().default(true),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    disabledReason: text('disabled_reason'),
    lastSuccessAt: ts('last_success_at'),
    lastFailureAt: ts('last_failure_at'),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('webhook_endpoints_tenant_idx').on(t.tenantId).where(sql`active`),
    index('webhook_endpoints_created_by_idx').on(t.createdById).where(sql`created_by_id is not null`),
    check('webhook_endpoints_events_ck', sql`cardinality(events) > 0`),
  ],
);

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed';

/** Outbox: written in the same transaction as the change it reports, sent by a background loop. */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: pk(),
    tenantId: tenantRef(),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    /** Same for every endpoint receiving this event: receivers use it to drop duplicates. */
    eventId: uuid('event_id').notNull(),
    event: text('event').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<WebhookDeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
    lastStatusCode: integer('last_status_code'),
    lastError: text('last_error'),
    deliveredAt: ts('delivered_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('webhook_deliveries_due_idx').on(t.nextAttemptAt).where(sql`status = 'pending'`),
    index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.createdAt.desc()),
    index('webhook_deliveries_tenant_idx').on(t.tenantId, t.createdAt.desc()),
    check('webhook_deliveries_status_ck', sql`status in ('pending', 'delivered', 'failed')`),
  ],
);
