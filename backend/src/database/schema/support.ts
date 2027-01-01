import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import { staffUsers } from './tenancy';
import { incidents } from './incidents';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

export interface TicketTemplateField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'tel';
  required: boolean;
  placeholder?: string;
  options?: string[];
  helpText?: string;
}

export const ticketCategories = pgTable(
  'ticket_categories',
  {
    id: pk(),
    tenantId: tenantRef(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon').notNull().default('MessageCircle'),
    defaultPriority: text('default_priority').$type<TicketPriority>().notNull().default('normal'),
    slaHours: integer('sla_hours').notNull().default(24),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('ticket_categories_tenant_slug_uq').on(t.tenantId, t.slug)],
);

export const ticketTemplates = pgTable(
  'ticket_templates',
  {
    id: pk(),
    tenantId: tenantRef(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => ticketCategories.id, { onDelete: 'cascade' }),
    subjectTemplate: text('subject_template').notNull(),
    instructions: text('instructions'),
    fields: jsonb('fields').$type<TicketTemplateField[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ticket_templates_category_uq').on(t.categoryId)],
);

export const tickets = pgTable(
  'tickets',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => ticketCategories.id),
    templateId: uuid('template_id').references(() => ticketTemplates.id),
    templateData: jsonb('template_data').$type<Record<string, string>>().notNull().default({}),
    subject: text('subject').notNull(),
    description: text('description').notNull(),
    status: text('status').$type<TicketStatus>().notNull().default('open'),
    priority: text('priority').$type<TicketPriority>().notNull().default('normal'),
    area: text('area'),
    assignedToId: uuid('assigned_to_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    slaDueAt: ts('sla_due_at'),
    resolvedAt: ts('resolved_at'),
    escalatedAt: ts('escalated_at'),
    /** The customer opened or replied and no one on the team has acted yet (menu and list badges). */
    needsStaffAt: ts('needs_staff_at'),
    /** Raised during an outage that already covers this customer: closes with it. */
    incidentId: uuid('incident_id').references(() => incidents.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('tickets_incident_id_fk_idx').on(t.incidentId),
    index('tickets_customer_id_fk_idx').on(t.customerId),
    index('tickets_incident_idx').on(t.tenantId, t.incidentId).where(sql`incident_id is not null`),
    index('tickets_tenant_status_idx').on(t.tenantId, t.status, t.createdAt),
    index('tickets_customer_idx').on(t.tenantId, t.customerId),
    index('tickets_category_idx').on(t.tenantId, t.categoryId),
  ],
);

export const ticketEvents = pgTable(
  'ticket_events',
  {
    id: pk(),
    tenantId: tenantRef(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => tickets.id, { onDelete: 'cascade' }),
    actorType: text('actor_type').$type<'staff' | 'customer' | 'system'>().notNull(),
    actorId: uuid('actor_id'),
    type: text('type').$type<'created' | 'status_changed' | 'assigned' | 'comment' | 'priority_changed'>().notNull(),
    body: text('body'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('ticket_events_ticket_idx').on(t.ticketId, t.createdAt)],
);

/** Private staff notes. Kept apart from ticketEvents, which customers read, so no customer page can show one. */
export const ticketNotes = pgTable(
  'ticket_notes',
  {
    id: pk(),
    tenantId: tenantRef(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => tickets.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('ticket_notes_ticket_idx').on(t.ticketId, t.createdAt),
    index('ticket_notes_tenant_idx').on(t.tenantId),
    index('ticket_notes_author_id_fk_idx').on(t.authorId),
  ],
);

export type NotificationType = 'expiry' | 'payment' | 'outage' | 'promo' | 'system';

export const notifications = pgTable(
  'notifications',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    type: text('type').$type<NotificationType>().notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    href: text('href'),
    broadcastId: uuid('broadcast_id'),
    /** Prevents duplicate system notifications, e.g. "expiry:<subId>:<date>". */
    dedupeKey: text('dedupe_key'),
    /** False: sent by SMS or WhatsApp only. The row stops a repeat; the customer does not see it. */
    inApp: boolean('in_app').notNull().default(true),
    readAt: ts('read_at'),
    /** Sent to the customer's phone (Web Push); null = not yet. */
    pushedAt: ts('pushed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_customer_idx').on(t.customerId, t.createdAt),
    uniqueIndex('notifications_dedupe_uq').on(t.tenantId, t.dedupeKey),
  ],
);

export type BroadcastSmsStatus = 'not_requested' | 'queued' | 'failed';

/** An offer needs marketing consent and counts towards one a day; a service notice reaches everyone. */
export type BroadcastKind = 'offer' | 'notice';

export const broadcasts = pgTable(
  'broadcasts',
  {
    id: pk(),
    tenantId: tenantRef(),
    type: text('type').$type<NotificationType>().notNull(),
    /** Null = sent before this choice existed: type 'promo' was an offer, the rest were notices. */
    kind: text('kind').$type<BroadcastKind>(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    segment: text('segment').$type<'all' | 'active' | 'expiring' | 'suspended'>().notNull(),
    channels: jsonb('channels').$type<('in_app' | 'sms')[]>().notNull().default(['in_app']),
    recipientCount: integer('recipient_count').notNull().default(0),
    /** Honest SMS outcome: failed when no sender ID is configured for the tenant/platform. */
    smsStatus: text('sms_status').$type<BroadcastSmsStatus>().notNull().default('not_requested'),
    smsError: text('sms_error'),
    /** Optional message_templates.id used as the body source. */
    templateId: uuid('template_id'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [index('broadcasts_tenant_idx').on(t.tenantId, t.createdAt)],
);

/** Lifecycle / ops event keys seeded per tenant (see default-message-templates.ts). */
export type MessageEventKey =
  | 'payment_success'
  | 'payment_failed'
  | 'renewal_reminder_7d'
  | 'renewal_reminder_5d'
  | 'renewal_reminder_3d'
  | 'renewal_reminder_2d'
  | 'renewal_reminder_1d'
  | 'expiry_today'
  | 'expiry_1d_ago'
  | 'expiry_3d_ago'
  | 'service_suspended'
  | 'service_restored'
  | 'outage'
  | 'ticket_update'
  /** Custom templates for broadcasts (many per tenant; not unique on event+channel). */
  | 'broadcast';

export type MessageChannel = 'sms' | 'in_app';

export const messageTemplates = pgTable(
  'message_templates',
  {
    id: pk(),
    tenantId: tenantRef(),
    eventKey: text('event_key').$type<MessageEventKey>().notNull(),
    channel: text('channel').$type<MessageChannel>().notNull(),
    /** Display name for custom / broadcast templates. */
    name: text('name'),
    body: text('body').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Partial unique: system events one row per channel; many `broadcast` customs allowed.
    uniqueIndex('message_templates_tenant_event_channel_uq')
      .on(t.tenantId, t.eventKey, t.channel)
      .where(sql`event_key <> 'broadcast'`),
    index('message_templates_tenant_idx').on(t.tenantId),
  ],
);

/** A browser or installed app that may receive phone notifications for a customer. */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    lastSuccessAt: ts('last_success_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('push_subscriptions_endpoint_uq').on(t.endpoint), index('push_subscriptions_customer_idx').on(t.customerId)],
);
