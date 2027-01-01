import { sql } from 'drizzle-orm';
import { date, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { platformUsers, tenants } from './platform';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

/** One row per ISP per Nairobi day (MASTER_PLAN §11.1): invoices, upgrade nudges and tenant health read it. */
export const tenantUsageDaily = pgTable(
  'tenant_usage_daily',
  {
    tenantId: tenantRef(),
    day: date('day').notNull(),
    /** Subscribers with a paid, unexpired package. */
    activeSubscribers: integer('active_subscribers').notNull().default(0),
    activePppoe: integer('active_pppoe').notNull().default(0),
    customers: integer('customers').notNull().default(0),
    collectionsKes: integer('collections_kes').notNull().default(0),
    hotspotRevenueKes: integer('hotspot_revenue_kes').notNull().default(0),
    smsSegments: integer('sms_segments').notNull().default(0),
    whatsappMessages: integer('whatsapp_messages').notNull().default(0),
    /** Managed credits spent plus BYO-key usage at provider cost (1 credit = KES 0.01). */
    aiCredits: integer('ai_credits').notNull().default(0),
    routers: integer('routers').notNull().default(0),
    routersOnline: integer('routers_online').notNull().default(0),
    staff: integer('staff').notNull().default(0),
    sites: integer('sites').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.day] }), index('tenant_usage_daily_day_idx').on(t.day)],
);

export type HealthLevel = 'green' | 'amber' | 'red';
export interface HealthReason {
  key: 'logins' | 'payments' | 'routers' | 'growth' | 'tickets' | 'billing' | 'onboarding';
  level: HealthLevel;
  message: string;
}

/** Latest health score per ISP. NetPort-internal: never returned by an ISP-facing route. */
export const tenantHealth = pgTable('tenant_health', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  level: text('level').$type<HealthLevel>().notNull(),
  score: integer('score').notNull(),
  reasons: jsonb('reasons').$type<HealthReason[]>().notNull().default([]),
  signals: jsonb('signals').$type<Record<string, number | string | null>>().notNull().default({}),
  levelSince: ts('level_since').notNull().defaultNow(),
  /** Set when the platform owner was told about the current red spell. */
  alertedAt: ts('alerted_at'),
  computedAt: ts('computed_at').notNull().defaultNow(),
});

export type SupportAccessLevel = 'view' | 'fix';
export type SupportAccessStatus = 'requested' | 'active' | 'declined' | 'ended';
export type SupportAccessKind = 'granted' | 'incident';

/**
 * Time-boxed access for NetPort support to an ISP console (§7.3). The ISP owner grants it;
 * `incident` grants are the logged exception and the ISP is told at once. Expiry is checked on
 * every request, so an expired grant stops working without a job.
 */
export const supportAccessGrants = pgTable(
  'support_access_grants',
  {
    id: pk(),
    tenantId: tenantRef(),
    kind: text('kind').$type<SupportAccessKind>().notNull().default('granted'),
    status: text('status').$type<SupportAccessStatus>().notNull(),
    level: text('level').$type<SupportAccessLevel>().notNull().default('view'),
    reason: text('reason').notNull(),
    /** Null when the ISP opened access without being asked (any NetPort owner may use it). */
    requestedById: uuid('requested_by_id').references(() => platformUsers.id, { onDelete: 'set null' }),
    decidedByStaffId: uuid('decided_by_staff_id'),
    decidedByName: text('decided_by_name'),
    startsAt: ts('starts_at'),
    expiresAt: ts('expires_at'),
    endedAt: ts('ended_at'),
    endedBy: text('ended_by'),
    firstUsedAt: ts('first_used_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('support_access_tenant_idx').on(t.tenantId, t.createdAt), index('support_access_open_idx').on(t.status, t.expiresAt)],
);

/** Gap-free, race-free counters (invoice numbers survive tenant purges). */
export const platformSequences = pgTable('platform_sequences', {
  key: text('key').primaryKey(),
  value: integer('value').notNull(),
});

export type StatusSeverity = 'maintenance' | 'minor' | 'major';
export type StatusComponent = 'app' | 'payments' | 'routers' | 'messages';

/** Notices on NetPort's own public status page. */
export const platformStatusPosts = pgTable(
  'platform_status_posts',
  {
    id: pk(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    severity: text('severity').$type<StatusSeverity>().notNull(),
    components: text('components').array().$type<StatusComponent[]>().notNull().default(sql`'{}'::text[]`),
    startsAt: ts('starts_at').notNull().defaultNow(),
    resolvedAt: ts('resolved_at'),
    /** What was done, shown once it is over. */
    resolution: text('resolution'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('platform_status_posts_time_idx').on(t.startsAt)],
);

/** Last time a person opened "What's new" (drives the bell's unread dot). */
export const whatsNewSeen = pgTable(
  'whats_new_seen',
  {
    principalType: text('principal_type').$type<'staff' | 'platform_owner'>().notNull(),
    principalId: uuid('principal_id').notNull(),
    seenAt: ts('seen_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.principalType, t.principalId] })],
);

export type PlatformFeedbackKind = 'idea' | 'problem' | 'praise';
export type PlatformFeedbackStatus = 'new' | 'planned' | 'in_progress' | 'done' | 'declined';

/** Ideas, problems and praise an ISP sends to NetPort, with NetPort's answer. */
export const platformFeedback = pgTable(
  'platform_feedback',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    staffId: uuid('staff_id'),
    staffName: text('staff_name').notNull(),
    kind: text('kind').$type<PlatformFeedbackKind>().notNull(),
    /** Which part of NetPort it is about (customers, payments, network, …). */
    area: text('area').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** The console page they were on when they wrote it. */
    page: text('page'),
    status: text('status').$type<PlatformFeedbackStatus>().notNull().default('new'),
    reply: text('reply'),
    repliedAt: ts('replied_at'),
    repliedByName: text('replied_by_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('platform_feedback_tenant_idx').on(t.tenantId, t.createdAt), index('platform_feedback_status_idx').on(t.status, t.createdAt)],
);

export type ClosingStatus = 'waiting' | 'cancelled' | 'closed' | 'reopened';

/** An ISP owner asked to close the account (platform/isp-closing.service.ts). At most one is open. */
export const ispClosingRequests = pgTable(
  'isp_closing_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    status: text('status').$type<ClosingStatus>().notNull().default('waiting'),
    reason: text('reason'),
    requestedById: uuid('requested_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    requestedByName: text('requested_by_name').notNull(),
    /** The end of the current billing month, or of the free trial. */
    closesAt: ts('closes_at').notNull(),
    /** The Terms promise the data can be downloaded until at least this day. */
    exportUntil: ts('export_until').notNull(),
    endedAt: ts('ended_at'),
    endedByName: text('ended_by_name'),
    endedNote: text('ended_note'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('isp_closing_requests_one_uq').on(t.tenantId).where(sql`status in ('waiting','closed')`),
    index('isp_closing_requests_requested_by_id_fk_idx').on(t.requestedById),
    index('isp_closing_requests_due_idx').on(t.closesAt).where(sql`status = 'waiting'`),
  ],
);
