import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers } from './billing';
import { staffUsers } from './tenancy';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

// ---------------------------------------------------------------------------
// WhatsApp Cloud API (MASTER_PLAN §19.1): the ISP owns the WABA and the number.
// ---------------------------------------------------------------------------

export type WhatsappStatus = 'connected' | 'error' | 'disconnected';

/**
 * One connected WhatsApp Business number per ISP, linked through Meta Embedded Signup.
 * `phone_number_id` is globally unique: the inbound webhook names it, and that alone
 * routes the message to exactly one tenant (§19.3 point 1).
 */
export type WhatsappProvider = 'meta' | 'dialog360' | 'twilio';

export const whatsappConnections = pgTable(
  'whatsapp_connections',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** meta = Cloud API through Embedded Signup; dialog360 / twilio = the ISP's account there. */
    provider: text('provider').$type<WhatsappProvider>().notNull().default('meta'),
    /** Meta only. */
    wabaId: text('waba_id'),
    phoneNumberId: text('phone_number_id').notNull(),
    businessId: text('business_id'),
    displayPhone: text('display_phone'),
    verifiedName: text('verified_name'),
    /** Business token from the code exchange, AES-GCM with the tenant as AAD. */
    tokenEnc: text('token_enc').notNull(),
    /** Two-step verification PIN we set when registering the number (encrypted). */
    pinEnc: text('pin_enc'),
    /** Per-connection webhook path for 360dialog and Twilio (Meta uses one signed URL). */
    webhookToken: text('webhook_token'),
    /** Non-secret provider settings, e.g. Twilio account SID and sender number. */
    config: jsonb('config').$type<Record<string, string>>().notNull().default({}),
    status: text('status').$type<WhatsappStatus>().notNull().default('connected'),
    lastError: text('last_error'),
    connectedById: uuid('connected_by_id'),
    connectedAt: ts('connected_at').notNull().defaultNow(),
    lastInboundAt: ts('last_inbound_at'),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('whatsapp_connections_phone_uq').on(t.phoneNumberId)],
);

// ---------------------------------------------------------------------------
// Branded Android app (TWA, §9.1 level 2).
// ---------------------------------------------------------------------------

export const tenantAndroidApps = pgTable(
  'tenant_android_apps',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** e.g. `ke.fastnet.app`; set once, Android never lets a published package rename. */
    packageName: text('package_name').notNull(),
    /** SHA-256 signing-certificate fingerprints (AA:BB:…) for Digital Asset Links. */
    certFingerprints: jsonb('cert_fingerprints').$type<string[]>().notNull().default([]),
    /** Bumped on every branding change so CI builds a newer APK. */
    versionCode: integer('version_code').notNull().default(1),
    /** Where the CI pipeline uploaded the latest signed APK (sideload link). */
    apkUrl: text('apk_url'),
    builtAt: ts('built_at'),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('tenant_android_apps_package_uq').on(t.packageName)],
);

// ---------------------------------------------------------------------------
// Support assistant (MASTER_PLAN §9.3, §19.2).
// ---------------------------------------------------------------------------

export type AssistantTier = 'standard' | 'advanced';
export type AssistantKeyMode = 'managed' | 'byo';
/** Whose model answers when the ISP brings its own key. */
export type AiProvider = 'anthropic' | 'openai' | 'gemini' | 'xai' | 'deepseek' | 'mistral' | 'openrouter';

/** Per-ISP assistant configuration. Absent row = assistant off. */
export type WelcomeMenuAction = 'answer' | 'ask' | 'agent';
export interface WelcomeMenuItem {
  title: string;
  /** answer: send `answer` (no AI); ask: hand the title to the assistant; agent: a person takes over. */
  action: WelcomeMenuAction;
  answer?: string;
}
export interface WelcomeMenu {
  enabled: boolean;
  greeting: string;
  items: WelcomeMenuItem[];
}

export const assistantSettings = pgTable('assistant_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  /** Which channels the assistant answers; the other channels go straight to the inbox. */
  answerWhatsapp: boolean('answer_whatsapp').notNull().default(true),
  answerApp: boolean('answer_app').notNull().default(true),
  tier: text('tier').$type<AssistantTier>().notNull().default('standard'),
  keyMode: text('key_mode').$type<AssistantKeyMode>().notNull().default('managed'),
  /** BYO key for `byoProvider` (encrypted); only used when key_mode = 'byo'. */
  byoProvider: text('byo_provider').$type<AiProvider>().notNull().default('anthropic'),
  byoKeyEnc: text('byo_key_enc'),
  byoModel: text('byo_model'),
  /** Name the assistant introduces itself with ("Amani from FastNet"). */
  persona: text('persona').notNull().default(''),
  /** Extra house rules from the ISP (opening hours, areas served…), ≤ 2000 chars. */
  instructions: text('instructions').notNull().default(''),
  /** Credits (1 credit = KES 0.01) the ISP allows per calendar month; null = until the balance runs out. */
  monthlyCapCredits: integer('monthly_cap_credits'),
  /** Credits one conversation may spend before it goes to a person. */
  conversationCapCredits: integer('conversation_cap_credits').notNull().default(2000),
  /** Fixed WhatsApp menu sent on a greeting; items with a written answer are answered without the AI. */
  welcomeMenu: jsonb('welcome_menu').$type<WelcomeMenu>().notNull().default({ enabled: false, greeting: '', items: [] }),
  /** Days to keep transcripts (§9.3 privacy; default 90). */
  retentionDays: integer('retention_days').notNull().default(90),
  updatedAt: updatedAt(),
});

/** Prepaid assistant credits (1 credit = KES 0.01), like SMS credits. */
export const assistantBalances = pgTable('assistant_balances', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  balanceCredits: integer('balance_credits').notNull().default(0),
  lowAlertSentAt: ts('low_alert_sent_at'),
  updatedAt: updatedAt(),
});

export type AssistantLedgerReason = 'usage' | 'topup' | 'adjustment' | 'refund';

export const assistantLedger = pgTable(
  'assistant_ledger',
  {
    id: pk(),
    tenantId: tenantRef(),
    reason: text('reason').$type<AssistantLedgerReason>().notNull(),
    /** Positive = added, negative = spent. */
    credits: integer('credits').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    conversationId: uuid('conversation_id'),
    model: text('model'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    /** What the provider charged us, in micro-USD (platform margin reporting). */
    costMicroUsd: integer('cost_micro_usd').notNull().default(0),
    note: text('note'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_ledger_tenant_time_idx').on(t.tenantId, t.createdAt),
    index('assistant_ledger_conversation_idx').on(t.conversationId).where(sql`conversation_id is not null`),
  ],
);

export type AssistantChannel = 'whatsapp' | 'app';
/** agent: the assistant answers; waiting: handed off, nobody took it; human: a staff member has it; closed. */
export type ConversationStatus = 'agent' | 'waiting' | 'human' | 'closed';
export type ConversationOutcome = 'resolved_by_agent' | 'resolved_by_staff' | 'abandoned';

export const assistantConversations = pgTable(
  'assistant_conversations',
  {
    id: pk(),
    tenantId: tenantRef(),
    channel: text('channel').$type<AssistantChannel>().notNull(),
    /** E.164 without '+', for WhatsApp; null for in-app chats. */
    waPhone: text('wa_phone'),
    waName: text('wa_name'),
    /** Verified subscriber (identity before data, §19.3 point 4). */
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    identifiedBy: text('identified_by').$type<'phone' | 'otp' | 'session'>(),
    status: text('status').$type<ConversationStatus>().notNull().default('agent'),
    outcome: text('outcome').$type<ConversationOutcome>(),
    assigneeId: uuid('assignee_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    handoffReason: text('handoff_reason'),
    handoffAt: ts('handoff_at'),
    /** Model the conversation started on; a tier change applies to new conversations. */
    model: text('model'),
    creditsUsed: integer('credits_used').notNull().default(0),
    /** Consecutive failed identity attempts; 2 means hand off (§9.3). */
    failedAttempts: integer('failed_attempts').notNull().default(0),
    /** One-time code for identity when the WhatsApp number is not on file. */
    otpCustomerId: uuid('otp_customer_id'),
    otpHash: text('otp_hash'),
    otpExpiresAt: ts('otp_expires_at'),
    otpAttempts: integer('otp_attempts').notNull().default(0),
    /** Worker lease: one reply loop per conversation at a time. */
    leaseUntil: ts('lease_until'),
    /** Last customer message seq the agent has answered (or handed off). */
    answeredSeq: integer('answered_seq').notNull().default(0),
    lastSeq: integer('last_seq').notNull().default(0),
    /** Last inbound WhatsApp message: the 24 h customer-service window opens here. */
    lastCustomerAt: ts('last_customer_at'),
    lastMessageAt: ts('last_message_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_conversations_customer_id_fk_idx').on(t.customerId),
    index('assistant_conversations_inbox_idx').on(t.tenantId, t.status, t.lastMessageAt),
    index('assistant_conversations_customer_idx').on(t.tenantId, t.customerId).where(sql`customer_id is not null`),
    /** One open WhatsApp thread per number per ISP. */
    uniqueIndex('assistant_conversations_wa_open_uq').on(t.tenantId, t.waPhone).where(sql`channel = 'whatsapp' and status <> 'closed'`),
    /** One open in-app thread per subscriber. */
    uniqueIndex('assistant_conversations_app_open_uq').on(t.tenantId, t.customerId).where(sql`channel = 'app' and status <> 'closed'`),
    index('assistant_conversations_closed_idx').on(t.tenantId, t.closedAt).where(sql`closed_at is not null`),
  ],
);

export type AssistantAuthor = 'customer' | 'agent' | 'staff' | 'event';

/** The transcript people read (customer, assistant, staff and status lines). */
export const assistantMessages = pgTable(
  'assistant_messages',
  {
    id: pk(),
    tenantId: tenantRef(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => assistantConversations.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    author: text('author').$type<AssistantAuthor>().notNull(),
    staffId: uuid('staff_id'),
    body: text('body').notNull(),
    /** Tool calls behind an agent reply, for the inbox (inputs and short outcomes, PII masked). */
    actions: jsonb('actions').$type<{ tool: string; ok: boolean; summary: string }[]>(),
    /** WhatsApp message id (wamid), for delivery receipts and dedupe of inbound webhooks. */
    externalId: text('external_id'),
    deliveryStatus: text('delivery_status'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('assistant_messages_seq_uq').on(t.conversationId, t.seq),
    uniqueIndex('assistant_messages_external_uq').on(t.tenantId, t.externalId).where(sql`external_id is not null`),
  ],
);

/**
 * The model-facing history, append-only (thinking blocks are bound to the exact prefix
 * that produced them, so earlier turns are never edited or reordered).
 */
export const assistantTurns = pgTable(
  'assistant_turns',
  {
    id: pk(),
    tenantId: tenantRef(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => assistantConversations.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    content: jsonb('content').$type<unknown[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('assistant_turns_seq_uq').on(t.conversationId, t.seq),
    check('assistant_turns_role_ck', sql`${t.role} in ('user','assistant')`),
  ],
);

// ---------------------------------------------------------------- knowledge base (what the assistant knows)

export type KnowledgeKind = 'text' | 'file' | 'url';
export type KnowledgeStatus = 'ready' | 'failed';

/** Something the ISP taught the assistant: pasted text, an uploaded document or a web page. */
export const assistantKnowledgeSources = pgTable(
  'assistant_knowledge_sources',
  {
    id: pk(),
    tenantId: tenantRef(),
    kind: text('kind').$type<KnowledgeKind>().notNull(),
    title: text('title').notNull(),
    url: text('url'),
    status: text('status').$type<KnowledgeStatus>().notNull().default('ready'),
    error: text('error'),
    chars: integer('chars').notNull().default(0),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    refreshedAt: ts('refreshed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('assistant_knowledge_sources_tenant_idx').on(t.tenantId)],
);

/** Searchable pieces of a source (Postgres full-text search). */
export const assistantKnowledgeChunks = pgTable(
  'assistant_knowledge_chunks',
  {
    id: pk(),
    tenantId: tenantRef(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => assistantKnowledgeSources.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    content: text('content').notNull(),
  },
  (t) => [
    uniqueIndex('assistant_knowledge_chunks_seq_uq').on(t.sourceId, t.seq),
    index('assistant_knowledge_chunks_fts').using('gin', sql`to_tsvector('english', ${t.content})`),
    index('assistant_knowledge_chunks_tenant_idx').on(t.tenantId),
  ],
);

export type WhatsappTemplateStatus = 'draft' | 'pending' | 'approved' | 'rejected' | 'paused';
export type WhatsappTemplateLanguage = 'en' | 'sw';

/** Meta-approved message templates: how notices reach a customer on WhatsApp outside a chat. */
export const whatsappTemplates = pgTable(
  'whatsapp_templates',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** The notice it carries (message_templates event key). */
    eventKey: text('event_key').notNull(),
    /** Name registered with Meta: lowercase letters, digits and underscores. */
    name: text('name').notNull(),
    language: text('language').$type<WhatsappTemplateLanguage>().notNull(),
    category: text('category').$type<'UTILITY' | 'MARKETING'>().notNull().default('UTILITY'),
    /** Body with {{1}}, {{2}} … placeholders, in the order of `params`. */
    body: text('body').notNull(),
    /** Which notice variable fills each placeholder (name, plan, amount, account, paybill, due_date, isp). */
    params: text('params').array().notNull().default(sql`'{}'::text[]`),
    status: text('status').$type<WhatsappTemplateStatus>().notNull().default('draft'),
    /** Meta template id, or the Twilio Content SID. */
    providerRef: text('provider_ref'),
    rejectionReason: text('rejection_reason'),
    submittedAt: ts('submitted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('whatsapp_templates_tenant_event_lang_uq').on(t.tenantId, t.eventKey, t.language)],
);
