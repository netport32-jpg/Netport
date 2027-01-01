import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import { nasDevices, serviceAccounts, sites } from './network';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

/** site: every router at a site is down; nas: some routers; uplink: a WAN link; node: sessions dropped behind a live router. */
export type IncidentScope = 'site' | 'nas' | 'uplink' | 'node' | 'manual';
export type IncidentStatus = 'suspected' | 'confirmed' | 'mitigating' | 'resolved';
export type IncidentSeverity = 'minor' | 'major' | 'critical';
/** What opened it. Each automatic signal keeps at most one open incident per site/router. */
export type IncidentSignal = 'heartbeat_lost' | 'wan_down' | 'session_drop' | 'manual';
export const OPEN_INCIDENT_STATUSES: readonly IncidentStatus[] = ['suspected', 'confirmed', 'mitigating'];

export interface IncidentMetrics {
  /** session_drop: sessions online before the drop. */
  baseline?: number;
  /** wan_down: which links are down. */
  links?: string[];
}

/** An outage, detected or declared (§8.2): suspected → confirmed → mitigating → resolved. */
export const incidents = pgTable(
  'incidents',
  {
    id: pk(),
    tenantId: tenantRef(),
    /** INC-<number>, per ISP. */
    number: integer('number').notNull(),
    scope: text('scope').$type<IncidentScope>().notNull(),
    signal: text('signal').$type<IncidentSignal>().notNull(),
    /** Groups automatic signals: the site id, or the router id when it has no site. */
    correlationKey: text('correlation_key'),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    nasIds: uuid('nas_ids').array().notNull().default(sql`'{}'::uuid[]`),
    title: text('title').notNull(),
    status: text('status').$type<IncidentStatus>().notNull().default('suspected'),
    severity: text('severity').$type<IncidentSeverity>().notNull().default('minor'),
    /** Subscribers are cut off (false for a backup-link failover: staff-only). */
    customerImpact: boolean('customer_impact').notNull().default(true),
    affectedCount: integer('affected_count').notNull().default(0),
    /** What subscribers see on the banner and in messages. */
    publicMessage: text('public_message'),
    eta: ts('eta'),
    rootCause: text('root_cause'),
    /** Staff mark power cuts, vandalism, weather: excluded from outage credits (§26). */
    forceMajeure: boolean('force_majeure').notNull().default(false),
    /** Snapshot of the tenant setting when opened. */
    pauseSuspensions: boolean('pause_suspensions').notNull().default(true),
    metrics: jsonb('metrics').$type<IncidentMetrics>().notNull().default({}),
    startedAt: ts('started_at').notNull().defaultNow(),
    confirmedAt: ts('confirmed_at'),
    resolvedAt: ts('resolved_at'),
    lastSignalAt: ts('last_signal_at'),
    /** When the signal first looked healthy again (auto-resolve after it stays that way). */
    clearSince: ts('clear_since'),
    pagedAt: ts('paged_at'),
    notifiedAt: ts('notified_at'),
    /** The expected fix time customers were last told: only another one is worth a new message. */
    notifiedEta: ts('notified_eta'),
    resolvedNotifiedAt: ts('resolved_notified_at'),
    /** 'system' or a staff id. */
    resolvedBy: text('resolved_by'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('incidents_tenant_number_uq').on(t.tenantId, t.number),
    index('incidents_tenant_status_idx').on(t.tenantId, t.status, t.startedAt),
    // Concurrent correlator runs can never open two incidents for the same thing.
    uniqueIndex('incidents_open_key_uq')
      .on(t.tenantId, t.signal, t.correlationKey)
      .where(sql`status <> 'resolved' and correlation_key is not null`),
    index('incidents_nas_gin').using('gin', t.nasIds),
  ],
);

/** Who is cut off: drives banners, targeted messages, paused suspensions and (S8) outage credits. */
export const incidentAffected = pgTable(
  'incident_affected',
  {
    incidentId: uuid('incident_id')
      .notNull()
      .references(() => incidents.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    serviceAccountId: uuid('service_account_id').references(() => serviceAccounts.id, { onDelete: 'set null' }),
    nasId: uuid('nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    addedAt: ts('added_at').notNull().defaultNow(),
    /** Knows about the outage: messaged for this incident, or already for another one at the same time. */
    toldAt: ts('told_at'),
    toldSms: boolean('told_sms').notNull().default(false),
    /** Heard that it is over. */
    restoredAt: ts('restored_at'),
  },
  (t) => [
    index('incident_affected_nas_id_fk_idx').on(t.nasId),
    index('incident_affected_service_account_id_fk_idx').on(t.serviceAccountId),
    index('incident_affected_customer_id_fk_idx').on(t.customerId),primaryKey({ columns: [t.incidentId, t.customerId] }), index('incident_affected_customer_idx').on(t.tenantId, t.customerId)],
);

export type IncidentEventType =
  | 'detected'
  | 'confirmed'
  | 'status_changed'
  | 'update'
  | 'eta_set'
  | 'scope_changed'
  | 'paged'
  | 'notified'
  | 'tickets_linked'
  | 'resolved'
  | 'reopened';

export const incidentEvents = pgTable(
  'incident_events',
  {
    id: pk(),
    tenantId: tenantRef(),
    incidentId: uuid('incident_id')
      .notNull()
      .references(() => incidents.id, { onDelete: 'cascade' }),
    type: text('type').$type<IncidentEventType>().notNull(),
    actorType: text('actor_type').$type<'staff' | 'system'>().notNull(),
    actorId: uuid('actor_id'),
    body: text('body'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('incident_events_incident_idx').on(t.incidentId, t.createdAt)],
);
