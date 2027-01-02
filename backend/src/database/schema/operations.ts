import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers, subscriptions, type CustomerStatus, type SuspensionReason } from './billing';
import { nasDevices, sites } from './network';
import { incidents } from './incidents';
import { tickets } from './support';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

// ---------------------------------------------------------------- compensation (§8.2, §26)

export type CompensationSource = 'incident' | 'manual';
export type CompensationStatus = 'draft' | 'requested' | 'approved' | 'applying' | 'applied' | 'rejected' | 'cancelled';

/** Who gets it. Every filter narrows; an empty filter set means "every active customer". */
export interface CompensationFilters {
  incidentId?: string | null;
  /** Only people with a session in the N minutes before the outage started (§26 "only the active people"). */
  onlineWithinMinutes?: number | null;
  serviceTypes?: ('pppoe' | 'hotspot')[];
  planIds?: string[];
  siteIds?: string[];
  nasIds?: string[];
  /** Include lapsed customers too (default: active only). */
  includeLapsed?: boolean;
  /** Customers on the service at least this many days. */
  minTenureDays?: number | null;
  include?: string[];
  exclude?: string[];
}

/** What they get. "outage" time = the outage length rounded up to the unit. */
export type CompensationGrant =
  | { kind: 'time'; mode: 'fixed'; seconds: number }
  | { kind: 'time'; mode: 'outage'; unit: 'hour' | 'day' }
  | { kind: 'credit'; amount: number };

/** One decision: a filter, a grant, a message, an approval, then a queued apply (§26). */
export const compensationRuns = pgTable(
  'compensation_runs',
  {
    id: pk(),
    tenantId: tenantRef(),
    number: integer('number').notNull(),
    source: text('source').$type<CompensationSource>().notNull(),
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    filters: jsonb('filters').$type<CompensationFilters>().notNull().default({}),
    grant: jsonb('grant').$type<CompensationGrant>().notNull(),
    /** Customer-facing message; null = the standard one. */
    message: text('message'),
    notifyInApp: boolean('notify_in_app').notNull().default(true),
    notifySms: boolean('notify_sms').notNull().default(false),
    status: text('status').$type<CompensationStatus>().notNull().default('draft'),
    customerCount: integer('customer_count').notNull().default(0),
    /** KES equivalent of everything granted: what the approval threshold is compared to. */
    totalValue: integer('total_value').notNull().default(0),
    appliedCount: integer('applied_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    note: text('note'),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    requestedById: uuid('requested_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    requestedAt: ts('requested_at'),
    decidedById: uuid('decided_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    appliedAt: ts('applied_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('compensation_runs_incident_id_fk_idx').on(t.incidentId),
    uniqueIndex('compensation_runs_number_uq').on(t.tenantId, t.number),
    index('compensation_runs_status_idx').on(t.tenantId, t.status, t.createdAt),
    // The automatic outage-credit proposal is made once per incident, however often it resolves.
    uniqueIndex('compensation_runs_incident_auto_uq').on(t.incidentId).where(sql`source = 'incident'`),
    check('compensation_runs_total_nonneg', sql`${t.totalValue} >= 0`),
  ],
);

export type CompensationGrantStatus = 'pending' | 'applied' | 'skipped';

/** One customer in one run. Frozen when the run is requested, applied one by one by a queued job. */
export const compensationGrants = pgTable(
  'compensation_grants',
  {
    id: pk(),
    tenantId: tenantRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => compensationRuns.id, { onDelete: 'cascade' }),
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'set null' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    subscriptionId: uuid('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
    kind: text('kind').$type<'time' | 'credit'>().notNull(),
    seconds: integer('seconds').notNull().default(0),
    amount: integer('amount').notNull().default(0),
    /** KES equivalent (time is valued at the customer's package daily rate). */
    value: integer('value').notNull().default(0),
    status: text('status').$type<CompensationGrantStatus>().notNull().default('pending'),
    skipReason: text('skip_reason'),
    extensionId: uuid('extension_id'),
    creditId: uuid('credit_id'),
    appliedAt: ts('applied_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('compensation_grants_subscription_id_fk_idx').on(t.subscriptionId),
    index('compensation_grants_customer_id_fk_idx').on(t.customerId),
    index('compensation_grants_incident_id_fk_idx').on(t.incidentId),
    uniqueIndex('compensation_grants_run_customer_uq').on(t.runId, t.customerId),
    // One compensation per customer per incident, whichever run gives it (§26).
    uniqueIndex('compensation_grants_incident_customer_uq')
      .on(t.incidentId, t.customerId)
      .where(sql`incident_id is not null and status <> 'skipped'`),
    index('compensation_grants_customer_idx').on(t.tenantId, t.customerId, t.createdAt),
    index('compensation_grants_pending_idx').on(t.runId).where(sql`status = 'pending'`),
  ],
);

// ---------------------------------------------------------------- technician jobs (§8.3)

export type JobType = 'install' | 'repair' | 'survey' | 'incident' | 'relocation' | 'maintenance' | 'collection';
export type JobStatus = 'open' | 'scheduled' | 'en_route' | 'on_site' | 'done' | 'cancelled';
export type JobPriority = 'normal' | 'high' | 'urgent';
export const OPEN_JOB_STATUSES: readonly JobStatus[] = ['open', 'scheduled', 'en_route', 'on_site'];

export interface JobChecklistItem {
  id: string;
  label: string;
  done: boolean;
  doneAt?: string | null;
}
export interface JobMaterial {
  item: string;
  qty: number;
  unit?: string | null;
}
export interface JobPhoto {
  key: string;
  url: string;
  caption?: string | null;
  at: string;
}
export interface GeoPoint {
  lat: number;
  lng: number;
  accuracyM?: number | null;
  at?: string;
}

export const jobs = pgTable(
  'jobs',
  {
    id: pk(),
    tenantId: tenantRef(),
    number: integer('number').notNull(),
    type: text('type').$type<JobType>().notNull(),
    status: text('status').$type<JobStatus>().notNull().default('open'),
    priority: text('priority').$type<JobPriority>().notNull().default('normal'),
    title: text('title').notNull(),
    description: text('description'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    siteId: uuid('site_id').references(() => sites.id, { onDelete: 'set null' }),
    nasId: uuid('nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'set null' }),
    ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
    assigneeId: uuid('assignee_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    address: text('address'),
    scheduledStart: ts('scheduled_start'),
    scheduledEnd: ts('scheduled_end'),
    /** SLA: when the job should be done by. */
    dueAt: ts('due_at'),
    checklist: jsonb('checklist').$type<JobChecklistItem[]>().notNull().default([]),
    materials: jsonb('materials').$type<JobMaterial[]>().notNull().default([]),
    photos: jsonb('photos').$type<JobPhoto[]>().notNull().default([]),
    checkIn: jsonb('check_in').$type<GeoPoint>(),
    enRouteAt: ts('en_route_at'),
    arrivedAt: ts('arrived_at'),
    completedAt: ts('completed_at'),
    cancelledAt: ts('cancelled_at'),
    completionNotes: text('completion_notes'),
    /** Customer sign-off: a 6-digit code sent to them (hashed, 5 tries, 30 min) or a tap in the app. */
    confirmCodeHash: text('confirm_code_hash'),
    confirmCodeExpiresAt: ts('confirm_code_expires_at'),
    confirmAttempts: integer('confirm_attempts').notNull().default(0),
    customerConfirmedAt: ts('customer_confirmed_at'),
    confirmedVia: text('confirmed_via').$type<'code' | 'app'>(),
    /** The last visit that did not happen, and how many did not. */
    missedAt: ts('missed_at'),
    missedReason: text('missed_reason'),
    missedCount: integer('missed_count').notNull().default(0),
    /** Another time the customer asked for; it changes nothing until staff say yes. */
    askedStart: ts('asked_start'),
    askedEnd: ts('asked_end'),
    askedNote: text('asked_note'),
    askedAt: ts('asked_at'),
    askedStatus: text('asked_status').$type<'waiting' | 'accepted' | 'declined'>(),
    askedReply: text('asked_reply'),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('jobs_ticket_id_fk_idx').on(t.ticketId),
    index('jobs_incident_id_fk_idx').on(t.incidentId),
    index('jobs_nas_id_fk_idx').on(t.nasId),
    index('jobs_customer_id_fk_idx').on(t.customerId),
    uniqueIndex('jobs_number_uq').on(t.tenantId, t.number),
    index('jobs_status_idx').on(t.tenantId, t.status, t.scheduledStart),
    index('jobs_assignee_idx').on(t.tenantId, t.assigneeId, t.status),
    index('jobs_customer_idx').on(t.tenantId, t.customerId).where(sql`customer_id is not null`),
    index('jobs_asked_idx').on(t.tenantId).where(sql`asked_status = 'waiting'`),
    index('jobs_start_idx').on(t.tenantId, t.scheduledStart).where(sql`scheduled_start is not null`),
    // An outage gets one field task, however many times it is confirmed.
    uniqueIndex('jobs_incident_task_uq').on(t.incidentId).where(sql`type = 'incident' and status <> 'cancelled'`),
  ],
);

export type JobEventType = 'created' | 'assigned' | 'scheduled' | 'status' | 'checklist' | 'materials' | 'photo' | 'note' | 'code_sent' | 'confirmed' | 'check_in' | 'missed' | 'time_asked' | 'time_answered';

export const jobEvents = pgTable(
  'job_events',
  {
    id: pk(),
    tenantId: tenantRef(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    type: text('type').$type<JobEventType>().notNull(),
    actorType: text('actor_type').$type<'staff' | 'customer' | 'system'>().notNull(),
    actorId: uuid('actor_id'),
    body: text('body'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('job_events_job_idx').on(t.jobId, t.createdAt)],
);

// ---------------------------------------------------------------- router updates (§29.1)

export type RouterOsChannel = 'long-term' | 'stable' | 'testing';
export const ROUTEROS_CHANNELS: readonly RouterOsChannel[] = ['long-term', 'stable', 'testing'];

/** MikroTik's published releases (platform-wide, public data: no tenant, no RLS). */
export const routerosReleases = pgTable(
  'routeros_releases',
  {
    id: pk(),
    channel: text('channel').$type<RouterOsChannel>().notNull(),
    version: text('version').notNull(),
    releasedAt: ts('released_at'),
    /** The changelog mentions a security fix or a CVE. */
    security: boolean('security').notNull().default(false),
    cves: text('cves').array().notNull().default(sql`'{}'::text[]`),
    changelog: text('changelog'),
    /** Still the newest in its channel at the last check. */
    latest: boolean('latest').notNull().default(false),
    fetchedAt: ts('fetched_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('routeros_releases_channel_version_uq').on(t.channel, t.version)],
);

/** One row for the whole platform: the safe RouterOS versions set by NetPort's staff (no row = the list in the code). */
export const routerosSafeVersions = pgTable('routeros_safe_versions', {
  id: integer('id').primaryKey().default(1),
  versions: jsonb('versions').$type<unknown>().notNull(),
  note: text('note'),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [check('routeros_safe_versions_one_row', sql`${t.id} = 1`)]);

export type RouterUpdateRunStatus = 'scheduled' | 'running' | 'halted' | 'done' | 'cancelled';
export type RouterUpdateItemStatus = 'pending' | 'installing' | 'rebooting' | 'firmware' | 'done' | 'failed' | 'skipped';
export const ACTIVE_UPDATE_ITEM: readonly RouterUpdateItemStatus[] = ['installing', 'rebooting', 'firmware'];

/** A rollout: canary first, then batches, halting on the first failure (§29.1). */
export const routerUpdateRuns = pgTable(
  'router_update_runs',
  {
    id: pk(),
    tenantId: tenantRef(),
    number: integer('number').notNull(),
    channel: text('channel').$type<RouterOsChannel>().notNull(),
    targetVersion: text('target_version').notNull(),
    status: text('status').$type<RouterUpdateRunStatus>().notNull().default('scheduled'),
    /** Local time window (tenant timezone) when routers may restart; null = right away. */
    windowStart: text('window_start'),
    windowEnd: text('window_end'),
    batchSize: integer('batch_size').notNull().default(3),
    upgradeFirmware: boolean('upgrade_firmware').notNull().default(true),
    haltReason: text('halt_reason'),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('router_update_runs_number_uq').on(t.tenantId, t.number), index('router_update_runs_status_idx').on(t.tenantId, t.status)],
);

export const routerUpdateItems = pgTable(
  'router_update_items',
  {
    id: pk(),
    tenantId: tenantRef(),
    runId: uuid('run_id')
      .notNull()
      .references(() => routerUpdateRuns.id, { onDelete: 'cascade' }),
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id, { onDelete: 'cascade' }),
    /** 0 = canary. */
    position: integer('position').notNull(),
    status: text('status').$type<RouterUpdateItemStatus>().notNull().default('pending'),
    fromVersion: text('from_version'),
    toVersion: text('to_version'),
    firmwareFrom: text('firmware_from'),
    firmwareTo: text('firmware_to'),
    step: text('step'),
    error: text('error'),
    startedAt: ts('started_at'),
    deadlineAt: ts('deadline_at'),
    finishedAt: ts('finished_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('router_update_items_nas_id_fk_idx').on(t.nasId),
    uniqueIndex('router_update_items_run_nas_uq').on(t.runId, t.nasId),
    index('router_update_items_run_idx').on(t.runId, t.position),
    // A router is in at most one unfinished rollout.
    uniqueIndex('router_update_items_active_nas_uq').on(t.nasId).where(sql`status in ('pending','installing','rebooting','firmware')`),
  ],
);

// ---------------------------------------------------------------- changing many customers at once

export type BulkAction = 'plan' | 'area' | 'expiry' | 'suspend' | 'reactivate' | 'message';
export type BulkStatus = 'requested' | 'approved' | 'applying' | 'done' | 'rejected' | 'cancelled' | 'undoing' | 'undone';
export type BulkItemStatus = 'pending' | 'done' | 'skipped' | 'failed' | 'undone' | 'kept';
export type BulkParams =
  | { action: 'plan'; planId: string; planName?: string; when: 'now' | 'next_renewal' }
  | { action: 'area'; area: string }
  | { action: 'expiry'; mode: 'add'; days: number }
  | { action: 'expiry'; mode: 'until'; until: string }
  | { action: 'suspend'; why: SuspensionReason }
  | { action: 'reactivate' }
  | { action: 'message'; title: string; body: string; inApp: boolean; sms: boolean };
export interface BulkWho {
  ids?: string[];
  filter?: { search?: string; status?: CustomerStatus; planId?: string; area?: string; expiry?: 'ended' | 'week' | 'later' };
  /** Left out by hand from a filter. */
  exclude?: string[];
}
/** What one customer was, and became: only the parts the action touches. */
export interface BulkValues {
  planId?: string | null;
  plan?: string | null;
  area?: string | null;
  expiresAt?: string | null;
  status?: CustomerStatus;
  subStatus?: string | null;
  suspensionReason?: SuspensionReason | null;
  suspensionNote?: string | null;
  suspendedAt?: string | null;
  /** The booked package change or the extension this made, for the undo. */
  changeId?: string;
  extensionId?: string;
}

/** One change to up to 500 customers: previewed, confirmed, approved by a second person when it must, then applied one by one. */
export const bulkChanges = pgTable(
  'bulk_changes',
  {
    id: pk(),
    tenantId: tenantRef(),
    number: integer('number').notNull(),
    action: text('action').$type<BulkAction>().notNull(),
    params: jsonb('params').$type<BulkParams>().notNull(),
    who: jsonb('who').$type<BulkWho>().notNull(),
    /** Made by the page when the preview opens: pressing Confirm twice finds the first one. */
    requestKey: text('request_key').notNull(),
    reason: text('reason').notNull(),
    status: text('status').$type<BulkStatus>().notNull(),
    changeCount: integer('change_count').notNull().default(0),
    /** Shillings' worth of service given away. */
    moneyKes: integer('money_kes').notNull().default(0),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    createdByName: text('created_by_name').notNull(),
    decidedById: uuid('decided_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    decidedByName: text('decided_by_name'),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    /** An approval nobody gave by then lapses. */
    expiresAt: ts('expires_at').notNull(),
    /** Moves while it works; a change that stood still is picked up again (server restart). */
    progressAt: ts('progress_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
    undoById: uuid('undo_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    undoByName: text('undo_by_name'),
    undoneAt: ts('undone_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('bulk_changes_number_uq').on(t.tenantId, t.number),
    uniqueIndex('bulk_changes_request_key_uq').on(t.tenantId, t.requestKey),
    index('bulk_changes_created_idx').on(t.tenantId, t.createdAt),
    index('bulk_changes_working_idx').on(t.progressAt).where(sql`status in ('approved','applying','undoing')`),
    index('bulk_changes_created_by_id_fk_idx').on(t.createdById),
    index('bulk_changes_decided_by_id_fk_idx').on(t.decidedById),
    index('bulk_changes_undo_by_id_fk_idx').on(t.undoById),
    check('bulk_changes_action_ck', sql`action in ('plan','area','expiry','suspend','reactivate','message')`),
    check('bulk_changes_status_ck', sql`status in ('requested','approved','applying','done','rejected','cancelled','undoing','undone')`),
  ],
);

export const bulkChangeItems = pgTable(
  'bulk_change_items',
  {
    id: pk(),
    tenantId: tenantRef(),
    bulkId: uuid('bulk_id')
      .notNull()
      .references(() => bulkChanges.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    before: jsonb('before').$type<BulkValues>().notNull(),
    after: jsonb('after').$type<BulkValues>(),
    moneyKes: integer('money_kes').notNull().default(0),
    status: text('status').$type<BulkItemStatus>().notNull(),
    /** Why this customer was left out, failed or kept the change. */
    note: text('note'),
    doneAt: ts('done_at'),
  },
  (t) => [
    uniqueIndex('bulk_change_items_customer_uq').on(t.bulkId, t.customerId),
    index('bulk_change_items_customer_id_fk_idx').on(t.customerId),
    index('bulk_change_items_tenant_idx').on(t.tenantId, t.bulkId),
    check('bulk_change_items_status_ck', sql`status in ('pending','done','skipped','failed','undone','kept')`),
  ],
);
