import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import type { EntitlementOverrides, FeatureKey } from '../../entitlements/entitlements';

/**
 * ISP workspace lifecycle (SaaS billing):
 * trial → active → past_due → suspended → purge_scheduled → erased.
 * Deleted by the owner: cancelled with deletedAt, restorable until scheduledPurgeAt, then erased.
 * Pay during past_due/suspended/purge_scheduled restores active and clears purge.
 */
export type TenantStatus = 'trial' | 'active' | 'past_due' | 'suspended' | 'purge_scheduled' | 'cancelled';
export type TenantPlanTier = 'starter' | 'growth' | 'scale' | 'enterprise';
/** How NetPort bills the ISP (SaaS fee). Never skims subscriber M-Pesa. */
export type PlatformBillingModel = 'active_plus_hotspot' | 'flat_monthly' | 'per_active_subscriber' | 'percent_of_collections';

export interface DemoRequest {
  reason: string;
  smsNumbers: string[];
  byId: string;
  byName: string;
  at: string;
}

export const tenants = pgTable(
  'tenants',
  {
    id: pk(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    status: text('status').$type<TenantStatus>().notNull().default('trial'),
    planTier: text('plan_tier').$type<TenantPlanTier>().notNull().default('starter'),
    /** Downgrade target applied at billingPeriodEnd (upgrade applies immediately). */
    pendingPlanTier: text('pending_plan_tier').$type<TenantPlanTier>(),
    /** End of current paid-through period (extended on SaaS invoice payment). */
    billingPeriodEnd: ts('billing_period_end'),
    country: text('country').notNull().default('KE'),
    ownerName: text('owner_name').notNull(),
    ownerEmail: text('owner_email').notNull(),
    ownerPhone: text('owner_phone').notNull(),
    /** When set, overrides the catalogue plan's billing model for this ISP. */
    billingModelOverride: text('billing_model_override').$type<PlatformBillingModel>(),
    /** Flat KES / month or KES per active subscriber when override is set. */
    billingRateKesOverride: integer('billing_rate_kes_override'),
    /** Basis points of successful subscriber collections (100 bps = 1%). */
    billingPercentBpsOverride: integer('billing_percent_bps_override'),
    /** Per-ISP exceptions to the plan's limits and features (null = follow the plan). */
    entitlementOverrides: jsonb('entitlement_overrides').$type<EntitlementOverrides>(),
    trialEndsAt: ts('trial_ends_at'),
    /** NetPort usage up to here has been counted (billed, or nothing to bill). Never counted again automatically. */
    billedThrough: ts('billed_through'),
    emailVerifiedAt: ts('email_verified_at'),
    suspendedReason: text('suspended_reason'),
    /** When SaaS suspension started (locks admin except billing). */
    suspendedAt: ts('suspended_at'),
    /** Hard purge runs after this instant (set at suspension = now + graceDays). */
    scheduledPurgeAt: ts('scheduled_purge_at'),
    notes: text('notes'),
    /** The custom price (billing override) ends on this date and the plan's standard price applies again. */
    billingOverrideUntil: ts('billing_override_until'),
    /** Name of a private plan agreed with this ISP ("Safelink Enterprise"); shown to the ISP. */
    customPlanName: text('custom_plan_name'),
    /** The deal in plain words, shown on the ISP's billing page so both sides see the same terms. */
    customTerms: text('custom_terms'),
    /** The owner asked to close the account: it becomes read-only on this date (isp_closing_requests). */
    closingAt: ts('closing_at'),
    /** Closed at the owner's request: read-only. Removing the data is a separate decision. */
    closedAt: ts('closed_at'),
    deletedAt: ts('deleted_at'),
    /** Everything about this ISP is gone; the row only names it on NetPort's own invoices, kept for tax. */
    erasedAt: ts('erased_at'),
    /** NetPort's own demo or test ISP since then: no bills, in no total, SMS only to demoSmsNumbers (platform/demo.ts). */
    demoSince: ts('demo_since'),
    /** When it last stopped being a demo: nothing before it is ever billed. */
    demoUntil: ts('demo_until'),
    demoReason: text('demo_reason'),
    demoByName: text('demo_by_name'),
    demoSmsNumbers: text('demo_sms_numbers').array().notNull().default([]),
    /** Waiting for a second owner, because the ISP took real payments in the last 90 days. */
    demoRequest: jsonb('demo_request').$type<DemoRequest>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('tenants_slug_uq').on(t.slug), index('tenants_status_idx').on(t.status)],
);

export type PlatformRole = 'owner' | 'finance' | 'support' | 'viewer';

export const platformUsers = pgTable(
  'platform_users',
  {
    id: pk(),
    email: text('email').notNull(),
    fullName: text('full_name').notNull(),
    passwordHash: text('password_hash'),
    status: text('status').$type<'active' | 'invited' | 'disabled'>().notNull().default('active'),
    /** What this NetPort team member may change (platform/platform-roles.ts). */
    role: text('role').$type<PlatformRole>().notNull().default('owner'),
    mfaSecretEnc: text('mfa_secret_enc'),
    mfaGraceUntil: ts('mfa_grace_until'),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: ts('locked_until'),
    lastLoginAt: ts('last_login_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('platform_users_email_uq').on(sql`lower(${t.email})`)],
);

export const platformPlans = pgTable('platform_plans', {
  id: text('id').$type<TenantPlanTier>().primaryKey(),
  name: text('name').notNull(),
  /**
   * For active_plus_hotspot: KES per active home customer (PPPoE/static), plus percentBps of hotspot sales.
   * For flat_monthly: monthly KES. For per_active_subscriber: KES × active count.
   * For percent_of_collections: unused (see percentBps).
   */
  priceKes: integer('price_kes').notNull(),
  billingModel: text('billing_model').$type<PlatformBillingModel>().notNull().default('flat_monthly'),
  /** Basis points (100 = 1%) of hotspot sales (active_plus_hotspot) or of all payments (percent_of_collections). */
  percentBps: integer('percent_bps').notNull().default(0),
  /** active_plus_hotspot: least to pay in a full month. */
  minimumKes: integer('minimum_kes').notNull().default(0),
  /** active_plus_hotspot: customers after the first `volumeFrom` cost `volumeRateKes` each. */
  volumeFrom: integer('volume_from'),
  volumeRateKes: integer('volume_rate_kes'),
  /** Active subscribers included. Limits warn at 90% and stop new ones at 110% (src/entitlements). */
  customerCap: integer('customer_cap').notNull(),
  /** Null = no limit. */
  routerLimit: integer('router_limit'),
  staffLimit: integer('staff_limit'),
  siteLimit: integer('site_limit'),
  /** Features this plan unlocks; `features` below is the marketing copy. */
  featureKeys: text('feature_keys').array().$type<FeatureKey[]>().notNull().default(sql`'{}'::text[]`),
  /** Optional prepaid SMS segments included with the plan (grant on first paid invoice — ops may also manual-grant). */
  includedSmsSegments: integer('included_sms_segments').notNull().default(0),
  deployment: text('deployment').$type<'shared' | 'hybrid' | 'dedicated'>().notNull().default('shared'),
  features: jsonb('features').$type<string[]>().notNull().default([]),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  updatedAt: updatedAt(),
});

/** How NetPort receives SaaS fees / SMS credit payments from ISPs (not subscriber Paybill). */
export type PlatformMpesaInstrument = 'paybill' | 'till';
export type PlatformCollectionMode = 'instructions_only' | 'stk_live';
export type PlatformCredentialMode = 'platform_app' | 'own_app';

/**
 * Singleton row: Till/Paybill + bank receiving instructions for the SaaS owner.
 * Daraja secrets encrypted with {@link GLOBAL_ENCRYPTION_AAD}.
 */
export const platformReceivingSettings = pgTable('platform_receiving_settings', {
  id: pk(),
  mpesaEnabled: boolean('mpesa_enabled').notNull().default(false),
  mpesaInstrument: text('mpesa_instrument').$type<PlatformMpesaInstrument>().notNull().default('till'),
  mpesaShortcode: text('mpesa_shortcode'),
  mpesaTillNumber: text('mpesa_till_number'),
  /** Shown to ISP as account reference hint (Paybill). */
  mpesaAccountLabel: text('mpesa_account_label'),
  collectionMode: text('collection_mode').$type<PlatformCollectionMode>().notNull().default('instructions_only'),
  credentialMode: text('credential_mode').$type<PlatformCredentialMode>().notNull().default('platform_app'),
  environment: text('environment').$type<'sandbox' | 'production'>().notNull().default('sandbox'),
  consumerKeyEnc: text('consumer_key_enc'),
  consumerKeyLast4: text('consumer_key_last4'),
  consumerSecretEnc: text('consumer_secret_enc'),
  passkeyEnc: text('passkey_enc'),
  passkeyLast4: text('passkey_last4'),
  webhookToken: text('webhook_token').notNull(),
  /** NetPort's own Paystack account: ISPs pay invoices and SMS credits by card, M-Pesa or bank on Paystack's page. */
  paystackEnabled: boolean('paystack_enabled').notNull().default(false),
  paystackSecretEnc: text('paystack_secret_enc'),
  paystackSecretLast4: text('paystack_secret_last4'),
  bankEnabled: boolean('bank_enabled').notNull().default(false),
  bankName: text('bank_name'),
  bankAccountName: text('bank_account_name'),
  bankAccountNumber: text('bank_account_number'),
  bankBranch: text('bank_branch'),
  instructionsNote: text('instructions_note'),
  /** Catalogue default when provisioning / displaying SMS top-up estimates. */
  defaultSmsKesPerSegment: integer('default_sms_kes_per_segment').notNull().default(1),
  /**
   * Days after invoice due before ISP is suspended (0 = next lifecycle tick after overdue).
   */
  suspendAfterDays: integer('suspend_after_days').notNull().default(3),
  /**
   * Days after suspension before hard purge (7 | 14 | 30). Default 14.
   * Data retained; admin/subscriber locked except billing pay path.
   */
  suspensionGraceDays: integer('suspension_grace_days').notNull().default(30),
  /** Monthly invoices wait as drafts until the platform owner approves them. */
  invoiceReview: boolean('invoice_review').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export type PlatformInvoiceStatus = 'draft' | 'open' | 'paid' | 'overdue' | 'void';

export const platformInvoices = pgTable(
  'platform_invoices',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    amountKes: integer('amount_kes').notNull(),
    status: text('status').$type<PlatformInvoiceStatus>().notNull().default('open'),
    /** Snapshot of the pricing model used when the invoice was generated. */
    billingModel: text('billing_model').$type<PlatformBillingModel>(),
    /** Inputs used to compute amountKes (active count, collections, rate, bps). */
    billingBasis: jsonb('billing_basis').$type<Record<string, unknown>>(),
    periodStart: ts('period_start'),
    periodEnd: ts('period_end'),
    issuedAt: ts('issued_at').notNull().defaultNow(),
    dueAt: ts('due_at').notNull(),
    paidAt: ts('paid_at'),
    method: text('method').$type<'mpesa' | 'bank' | 'manual' | 'card' | 'wire'>(),
    reference: text('reference'),
    notes: text('notes'),
    /** Reminder emails sent: 0 none, 1 due soon, 2 due today, 3 overdue. */
    reminderStage: integer('reminder_stage').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('platform_invoices_number_uq').on(t.number),
    index('platform_invoices_tenant_idx').on(t.tenantId, t.status),
  ],
);

export type PlatformPaymentKind = 'saas_invoice' | 'sms_credits' | 'plan_start' | 'ai_credits' | 'prepay';
export type PlatformPaymentStatus = 'pending_approval' | 'processing' | 'success' | 'failed' | 'rejected';
export type PlatformPaymentMethodKind = 'claim' | 'stk' | 'manual' | 'checkout';
export type PlatformPaymentProvider = 'mpesa' | 'bank' | 'manual' | 'paystack';

/** ISP → NetPort payments (SaaS invoices or SMS credit purchases). Separate from subscriber `payments`. */
export const platformPayments = pgTable(
  'platform_payments',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<PlatformPaymentKind>().notNull(),
    invoiceId: uuid('invoice_id').references(() => platformInvoices.id, { onDelete: 'set null' }),
    status: text('status').$type<PlatformPaymentStatus>().notNull().default('pending_approval'),
    method: text('method').$type<PlatformPaymentMethodKind>().notNull(),
    provider: text('provider').$type<PlatformPaymentProvider>().notNull(),
    amountKes: integer('amount_kes').notNull(),
    /** Units bought: SMS segments, or assistant credits (KES cents) for ai_credits. */
    segments: integer('segments'),
    /** sms_credits: money for the message balance, bonus included, in cents. Empty when bought as a number of SMS. */
    creditCents: bigint('credit_cents', { mode: 'number' }),
    providerReceipt: text('provider_receipt'),
    checkoutRequestId: text('checkout_request_id'),
    merchantRequestId: text('merchant_request_id'),
    phone: text('phone'),
    note: text('note'),
    submittedByStaffId: uuid('submitted_by_staff_id'),
    approvedByPlatformUserId: uuid('approved_by_platform_user_id'),
    paidAt: ts('paid_at'),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('platform_payments_tenant_idx').on(t.tenantId, t.createdAt),
    index('platform_payments_status_idx').on(t.status, t.createdAt),
    uniqueIndex('platform_payments_receipt_uq')
      .on(t.provider, t.providerReceipt)
      .where(sql`provider_receipt is not null`),
    uniqueIndex('platform_payments_checkout_uq')
      .on(t.checkoutRequestId)
      .where(sql`checkout_request_id is not null`),
  ],
);

export const platformDunningRules = pgTable('platform_dunning_rules', {
  id: pk(),
  name: text('name').notNull(),
  daysOverdue: integer('days_overdue').notNull(),
  channel: text('channel').$type<'email' | 'sms' | 'in_app'>().notNull(),
  action: text('action').$type<'remind' | 'warn' | 'suspend'>().notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const permissions = pgTable('permissions', {
  code: text('code').primaryKey(),
  module: text('module').notNull(),
  label: text('label').notNull(),
  description: text('description').notNull(),
});

export type ActorType = 'staff' | 'customer' | 'system' | 'platform_owner' | 'reseller';

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    scope: text('scope').$type<'tenant' | 'platform'>().notNull().default('tenant'),
    actorType: text('actor_type').$type<ActorType>().notNull(),
    actorId: uuid('actor_id'),
    actorName: text('actor_name').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    ip: text('ip'),
    requestId: text('request_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_tenant_idx').on(t.tenantId, t.createdAt),
    index('audit_logs_scope_idx').on(t.scope, t.createdAt),
    /** Customer timeline / per-object history. */
    index('audit_logs_target_idx').on(t.tenantId, t.targetType, t.targetId, t.createdAt),
  ],
);
