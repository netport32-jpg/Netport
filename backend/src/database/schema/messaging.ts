import { sql } from 'drizzle-orm';
import { boolean, date, doublePrecision, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import type { HttpSmsSpec } from '../../messaging/gateways/gateway-spec';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

/** ISP prepaid SMS wallet (segments). Distinct from subscriber `customer_credits`. */
export const tenantMessageBalances = pgTable('tenant_message_balances', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  /** Remaining billable SMS segments. */
  balanceSegments: integer('balance_segments').notNull().default(0),
  /** Alert when balance falls to or below this (admin banner + owner email). */
  lowThreshold: integer('low_threshold').notNull().default(100),
  /** Flat KES charged per segment when platform credits the wallet (display / ledger). */
  priceKesPerSegment: doublePrecision('price_kes_per_segment').notNull().default(0.6),
  /** Last time a low-balance alert was emailed (debounce). */
  lowAlertSentAt: ts('low_alert_sent_at'),
  updatedAt: updatedAt(),
});

export type MessageLedgerDirection = 'credit' | 'debit';
export type MessageLedgerReason =
  | 'topup'
  | 'adjustment'
  | 'otp'
  | 'password_reset'
  | 'lifecycle'
  | 'broadcast'
  | 'marketing'
  | 'refund'
  | 'mpesa_topup';

/** Append-only prepaid SMS ledger. Balance on `tenant_message_balances` is authoritative. */
export const tenantMessageLedger = pgTable(
  'tenant_message_ledger',
  {
    id: pk(),
    tenantId: tenantRef(),
    direction: text('direction').$type<MessageLedgerDirection>().notNull(),
    reason: text('reason').$type<MessageLedgerReason>().notNull(),
    segments: integer('segments').notNull(),
    /** KES associated with the entry (top-up payment or segments × price on debit). */
    kesAmount: doublePrecision('kes_amount').notNull().default(0),
    balanceAfter: integer('balance_after').notNull(),
    refType: text('ref_type'),
    refId: uuid('ref_id'),
    note: text('note'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('tenant_message_ledger_tenant_idx').on(t.tenantId, t.createdAt),
    index('tenant_message_ledger_ref_idx').on(t.refType, t.refId),
  ],
);

export type DeliveryChannel = 'sms' | 'email';
export type DeliveryMessageClass =
  | 'otp'
  | 'password_reset'
  | 'lifecycle'
  | 'broadcast'
  | 'marketing'
  | 'staff'
  | 'platform'
  | 'other';
/** `skipped_address`: the address is known not to work. `waiting`: held back by the daily email limit, sent later. */
export type DeliveryStatus = 'queued' | 'sent' | 'failed' | 'skipped_unpaid' | 'skipped_byo' | 'skipped_address' | 'waiting';

/** Every outbound SMS/email attempt (success or failure). */
export const messageDeliveryLogs = pgTable(
  'message_delivery_logs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    channel: text('channel').$type<DeliveryChannel>().notNull(),
    messageClass: text('message_class').$type<DeliveryMessageClass>().notNull().default('other'),
    toMasked: text('to_masked').notNull(),
    segments: integer('segments').notNull().default(0),
    status: text('status').$type<DeliveryStatus>().notNull(),
    provider: text('provider'),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    relatedType: text('related_type'),
    relatedId: uuid('related_id'),
    ledgerId: uuid('ledger_id').references(() => tenantMessageLedger.id, { onDelete: 'set null' }),
    /** The ISP's own gateway that carried it; null = the platform's provider. */
    gatewayId: uuid('gateway_id').references(() => tenantSmsGateways.id, { onDelete: 'set null' }),
    /** One key per logical message: failover attempts share it and it is never sent twice. */
    messageKey: text('message_key'),
    attempt: integer('attempt').notNull().default(1),
    /** What the message cost NetPort (platform providers only), KES. */
    costKes: doublePrecision('cost_kes'),
    /** Delivery report from the provider (delivered / failed / provider's own word). */
    dlrStatus: text('dlr_status'),
    dlrAt: ts('dlr_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('message_delivery_logs_tenant_idx').on(t.tenantId, t.createdAt),
    index('message_delivery_logs_status_idx').on(t.tenantId, t.status),
    // Message ids are unique per provider account: per gateway for BYO, per provider for the platform.
    uniqueIndex('message_delivery_logs_provider_uq')
      .on(t.provider, t.providerMessageId)
      .where(sql`provider_message_id is not null and gateway_id is null`),
    uniqueIndex('message_delivery_logs_gateway_msg_uq')
      .on(t.gatewayId, t.providerMessageId)
      .where(sql`provider_message_id is not null and gateway_id is not null`),
    uniqueIndex('message_delivery_logs_sent_key_uq')
      .on(t.tenantId, t.messageKey)
      .where(sql`message_key is not null and status = 'sent'`),
  ],
);

/** Message routing classes (§18): each gateway says which it carries. */
export type SmsRouteClass = 'otp' | 'transactional' | 'marketing';
export const SMS_ROUTE_CLASSES: readonly SmsRouteClass[] = ['otp', 'transactional', 'marketing'];
export type SenderIdStatus = 'registered' | 'pending' | 'not_registered' | 'unknown';

export interface GatewayHealth {
  ok: boolean;
  at: string;
  latencyMs?: number | null;
  error?: string | null;
  consecutiveFailures: number;
  /** Skipped by the router until then (circuit open after repeated failures). */
  cooldownUntil?: string | null;
}

/** An ISP's own SMS provider (§18): a verified preset or a generic HTTP connector. */
export const tenantSmsGateways = pgTable(
  'tenant_sms_gateways',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    /** Preset key (africastalking, celcom, ...) or 'http' for the generic connector. */
    provider: text('provider').notNull(),
    /** Generic connector only; presets take their request shape from code. */
    spec: jsonb('spec').$type<HttpSmsSpec>(),
    /** Non-secret values ({{config.x}}). */
    config: jsonb('config').$type<Record<string, string>>().notNull().default({}),
    /** Encrypted JSON of secret values ({{secret.x}}); never returned. */
    secretsEnc: text('secrets_enc'),
    secretKeys: text('secret_keys').array().notNull().default(sql`'{}'::text[]`),
    senderId: text('sender_id'),
    senderIdStatus: text('sender_id_status').$type<SenderIdStatus>().notNull().default('unknown'),
    classes: text('classes').array().$type<SmsRouteClass[]>().notNull().default(sql`'{otp,transactional,marketing}'::text[]`),
    /** Lower goes first. */
    priority: integer('priority').notNull().default(100),
    isActive: boolean('is_active').notNull().default(false),
    /** Set by a successful test SMS; any change to how it sends clears it (and deactivates). */
    verifiedAt: ts('verified_at'),
    /** Token in the inbound / delivery-report URLs: hash for lookup, ciphertext to show it again. */
    webhookTokenHash: text('webhook_token_hash').notNull(),
    webhookTokenEnc: text('webhook_token_enc').notNull(),
    lastHealth: jsonb('last_health').$type<GatewayHealth>(),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('tenant_sms_gateways_tenant_idx').on(t.tenantId, t.priority),
    uniqueIndex('tenant_sms_gateways_name_uq').on(t.tenantId, sql`lower(${t.name})`),
    uniqueIndex('tenant_sms_gateways_webhook_uq').on(t.webhookTokenHash),
  ],
);

export type InboundSmsAction = 'opt_out' | 'opt_in' | 'balance' | 'help' | 'unknown_sender' | 'ignored';

/** Replies from subscribers (STOP, START, BAL, HELP) received through a gateway's inbound webhook. */
export const smsInboundMessages = pgTable(
  'sms_inbound_messages',
  {
    id: pk(),
    tenantId: tenantRef(),
    gatewayId: uuid('gateway_id').references(() => tenantSmsGateways.id, { onDelete: 'set null' }),
    fromPhone: text('from_phone').notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    keyword: text('keyword'),
    /** First 160 characters only. */
    text: text('text').notNull(),
    action: text('action').$type<InboundSmsAction>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('sms_inbound_messages_customer_id_fk_idx').on(t.customerId),index('sms_inbound_tenant_idx').on(t.tenantId, t.createdAt)],
);

export type ConsentSource = 'signup' | 'app' | 'portal' | 'staff' | 'import' | 'sms_stop' | 'sms_start';

/** Every marketing-consent change, kept as proof (KICA Consumer Protection Regulations 2026, §7.4). */
export const marketingConsentEvents = pgTable(
  'marketing_consent_events',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    granted: boolean('granted').notNull(),
    source: text('source').$type<ConsentSource>().notNull(),
    actorType: text('actor_type').$type<'staff' | 'customer' | 'system'>().notNull(),
    actorId: uuid('actor_id'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    index('marketing_consent_events_customer_id_fk_idx').on(t.customerId),index('marketing_consent_events_customer_idx').on(t.tenantId, t.customerId, t.createdAt)],
);

/**
 * NetPort's own SMS providers for the messages we resell (Texin, TalkSasa, ...). Tried in
 * priority order with failover; the environment provider (Africa's Talking) is the last resort.
 * `cost_kes_per_segment` is what the provider charges us, so every message records its margin.
 */
export const platformSmsGateways = pgTable('platform_sms_gateways', {
  id: pk(),
  provider: text('provider').notNull(),
  name: text('name').notNull(),
  priority: integer('priority').notNull().default(100),
  enabled: boolean('enabled').notNull().default(true),
  costKesPerSegment: doublePrecision('cost_kes_per_segment').notNull().default(0),
  senderId: text('sender_id'),
  config: jsonb('config').$type<Record<string, string>>().notNull().default({}),
  /** JSON of secret values, AES-GCM with the fixed context "platform". */
  secretsEnc: text('secrets_enc'),
  secretsHint: text('secrets_hint'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  cooldownUntil: ts('cooldown_until'),
  lastOkAt: ts('last_ok_at'),
  lastError: text('last_error'),
  lastErrorAt: ts('last_error_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type EmailBlockReason = 'bounced' | 'complained' | 'refused';

/**
 * Addresses that bounced or reported our mail as spam: nothing is sent to them. One list per ISP;
 * rows without a tenant come from NetPort's own mail, or a report that names no ISP, and count for all.
 */
export const emailSuppressions = pgTable(
  'email_suppressions',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    /** Keyed hash of the address in small letters; the address itself is not kept. */
    addressHash: text('address_hash').notNull(),
    reason: text('reason').$type<EmailBlockReason>().notNull(),
    eventAt: ts('event_at').notNull(),
    /** Allowed again by the platform owner; only a newer report blocks it again. */
    clearedAt: ts('cleared_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('email_suppressions_address_uq').on(t.addressHash, sql`coalesce(${t.tenantId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
    index('email_suppressions_tenant_id_fk_idx').on(t.tenantId),
  ],
);

/** Emails sent per UTC day by the whole platform, counted while EMAIL_DAILY_LIMIT or EMAIL_MONTHLY_LIMIT is set. */
export const emailDailyCounts = pgTable('email_daily_counts', {
  day: date('day').primaryKey(),
  sent: integer('sent').notNull().default(0),
  dayWarnedAt: ts('day_warned_at'),
  monthWarnedAt: ts('month_warned_at'),
});
