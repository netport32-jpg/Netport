import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { tenantCollectionAccounts } from './tenancy';
// Circular with network.ts (which references customers); both only dereference inside FK callbacks.
import { nasDevices } from './network';
import type { PlanChangeMode } from '../../billing/plan-change';
import type { ValidityUnit } from '../../billing/period';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export type CustomerStatus = 'pending' | 'active' | 'suspended' | 'expired';
export type PaymentRouteSource = 'customer' | 'router' | 'site' | 'default';

export const customers = pgTable(
  'customers',
  {
    id: pk(),
    tenantId: tenantRef(),
    accountNumber: text('account_number').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email'),
    /** E.164 without "+", e.g. 254712345678. */
    phone: text('phone').notNull(),
    status: text('status').$type<CustomerStatus>().notNull().default('pending'),
    address: text('address'),
    area: text('area'),
    avatarUrl: text('avatar_url'),
    notes: text('notes'),
    /** Payment routing override: this customer always pays into this account (MASTER_PLAN §4.7). */
    collectionAccountId: uuid('collection_account_id').references(() => tenantCollectionAccounts.id, { onDelete: 'set null' }),
    /** Argon2id hash; null until the subscriber sets a password (invite / import / reset). */
    passwordHash: text('password_hash'),
    /** Set when staff gave them a temporary password: they must choose their own at next sign-in. */
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: ts('locked_until'),
    passwordSetAt: ts('password_set_at'),
    lastLoginAt: ts('last_login_at'),
    deletedAt: ts('deleted_at'),
    /** Free-form labels ("corporate", "student") used by segments and filters. */
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    /** Values of the ISP's own fields (custom_field_definitions, entity = customer). */
    customFields: jsonb('custom_fields').$type<Record<string, string | number | boolean>>().notNull().default(sql`'{}'::jsonb`),
    /** Id in the system this customer came from (§25.3), searchable. */
    externalRef: text('external_ref'),
    sourceSystem: text('source_system'),
    /** Promotional messages only with explicit opt-in (§7.4); service messages are unaffected. */
    marketingConsent: boolean('marketing_consent').notNull().default(false),
    marketingConsentAt: ts('marketing_consent_at'),
    marketingConsentSource: text('marketing_consent_source'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('customers_tenant_account_uq').on(t.tenantId, t.accountNumber),
    // Re-importing the same legacy customer updates instead of duplicating.
    uniqueIndex('customers_external_ref_uq').on(t.tenantId, t.sourceSystem, t.externalRef).where(sql`external_ref is not null`),
    index('customers_custom_fields_gin').using('gin', t.customFields),
    index('customers_tags_gin').using('gin', t.tags),
    uniqueIndex('customers_tenant_phone_uq').on(t.tenantId, t.phone),
    uniqueIndex('customers_tenant_email_uq')
      .on(t.tenantId, sql`lower(${t.email})`)
      .where(sql`email is not null`),
    index('customers_tenant_status_idx').on(t.tenantId, t.status),
    index('customers_tenant_created_idx').on(t.tenantId, t.createdAt),
  ],
);

export type PackageKind = 'pppoe' | 'hotspot' | 'static';
export type PackageChannel = 'portal' | 'app' | 'reseller';
export type PackageVisibility = 'public' | 'hidden' | 'segment' | 'allowlist' | 'grandfathered';
export type ValidityMode = 'continuous' | 'pausable';
/** MikroTik burst: rate allowed while the average stays under threshold% of the base rate. */
export interface PackageBurst {
  downMbps: number;
  upMbps: number;
  thresholdPct: number;
  seconds: number;
}
/** Night/off-peak bundles, wall-clock in the tenant's timezone ("22:00"–"06:00" wraps midnight). */
export interface PackageTimeWindow {
  start: string;
  end: string;
}
/** `segment` visibility: every key present must match (values within a key are OR). */
export interface VisibilityRules {
  tags?: string[];
  siteIds?: string[];
  nasIds?: string[];
  serviceTypes?: ('pppoe' | 'hotspot')[];
  statuses?: string[];
  minTenureDays?: number;
  boughtPlanIds?: string[];
}

/** A package (MASTER_PLAN §5.2). Table keeps its historical name `plans`. */
export const plans = pgTable(
  'plans',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    kind: text('kind').$type<PackageKind>().notNull().default('pppoe'),
    /** Download rate (Mbps). */
    speedMbps: integer('speed_mbps').notNull(),
    /** Upload rate (Mbps); null = same as download. */
    uploadMbps: integer('upload_mbps'),
    burst: jsonb('burst').$type<PackageBurst>(),
    price: integer('price').notNull(),
    validityUnit: text('validity_unit').$type<ValidityUnit>().notNull().default('days'),
    validityValue: integer('validity_value').notNull().default(30),
    /** Derived from validity (approximate days) for legacy readers and reports. */
    billingCycleDays: integer('billing_cycle_days').notNull().default(30),
    validityMode: text('validity_mode').$type<ValidityMode>().notNull().default('continuous'),
    /** Data per period (MB); null = unlimited. After the cap: `fupMbps`, or the pay page when null. */
    dataCapMb: integer('data_cap_mb'),
    fupMbps: integer('fup_mbps'),
    timeWindow: jsonb('time_window').$type<PackageTimeWindow>(),
    antiTethering: boolean('anti_tethering').notNull().default(false),
    visibleOn: text('visible_on').array().$type<PackageChannel[]>().notNull().default(sql`'{portal,app,reseller}'::text[]`),
    /** Only offered at these sites (null = everywhere). */
    siteIds: uuid('site_ids').array(),
    visibility: text('visibility').$type<PackageVisibility>().notNull().default('public'),
    visibilityRules: jsonb('visibility_rules').$type<VisibilityRules>(),
    badge: text('badge'),
    description: text('description').notNull().default(''),
    features: jsonb('features').$type<string[]>().notNull().default([]),
    isActive: boolean('is_active').notNull().default(true),
    isPopular: boolean('is_popular').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Router-side profile name (PPPoE profile / hotspot user profile). */
    serviceProfile: text('service_profile'),
    /** Devices that may be online at once on this package (RADIUS Simultaneous-Use). */
    deviceLimit: integer('device_limit').notNull().default(1),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('plans_tenant_idx').on(t.tenantId, t.sortOrder),
    check('plans_price_nonneg', sql`${t.price} >= 0`),
    check('plans_validity_ck', sql`${t.validityValue} > 0 and ${t.validityUnit} in ('minutes','hours','days','months')`),
    check('plans_rates_ck', sql`${t.speedMbps} > 0 and coalesce(${t.uploadMbps}, 1) > 0 and coalesce(${t.fupMbps}, 1) > 0 and coalesce(${t.dataCapMb}, 1) > 0`),
  ],
);

/** `allowlist` visibility: the customers who may buy a package (custom quotes). */
export const planAllowlist = pgTable(
  'plan_allowlist',
  {
    tenantId: tenantRef(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('plan_allowlist_customer_id_fk_idx').on(t.customerId),primaryKey({ columns: [t.planId, t.customerId] }), index('plan_allowlist_customer_idx').on(t.tenantId, t.customerId)],
);

/** Per-customer catalogue override: hide these packages, or show only these (§21). */
export const customerPlanOverrides = pgTable(
  'customer_plan_overrides',
  {
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'hide' | 'only'>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.customerId, t.planId] }), check('customer_plan_overrides_kind_ck', sql`${t.kind} in ('hide','only')`)],
);

export type SubscriptionStatus = 'pending' | 'active' | 'expired' | 'suspended' | 'cancelled';

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
    status: text('status').$type<SubscriptionStatus>().notNull().default('pending'),
    startedAt: ts('started_at'),
    expiresAt: ts('expires_at'),
    autoRenew: boolean('auto_renew').notNull().default(true),
    lastRenewedAt: ts('last_renewed_at'),
    lastReminderAt: ts('last_reminder_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('subscriptions_customer_id_fk_idx').on(t.customerId),
    uniqueIndex('subscriptions_customer_uq').on(t.tenantId, t.customerId),
    index('subscriptions_expiry_idx').on(t.status, t.expiresAt),
  ],
);

export type SubscriptionChangeStatus = 'scheduled' | 'applied' | 'cancelled';

/**
 * Every package change (MASTER_PLAN §27): booked ones wait here until `effectiveAt`; immediate
 * ones are recorded as applied. One booked change per subscription at a time.
 */
export const subscriptionChanges = pgTable(
  'subscription_changes',
  {
    id: pk(),
    tenantId: tenantRef(),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    fromPlanId: uuid('from_plan_id').references(() => plans.id),
    toPlanId: uuid('to_plan_id')
      .notNull()
      .references(() => plans.id),
    mode: text('mode').$type<PlanChangeMode>().notNull(),
    status: text('status').$type<SubscriptionChangeStatus>().notNull(),
    effectiveAt: ts('effective_at').notNull(),
    /** Invoice that paid for it (refund source when a booked change is cancelled). */
    invoiceId: uuid('invoice_id').references(() => invoices.id),
    amount: integer('amount').notNull().default(0),
    credit: integer('credit').notNull().default(0),
    appliedAt: ts('applied_at'),
    cancelledAt: ts('cancelled_at'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    index('subscription_changes_invoice_id_fk_idx').on(t.invoiceId),
    index('subscription_changes_customer_id_fk_idx').on(t.customerId),
    index('subscription_changes_subscription_id_fk_idx').on(t.subscriptionId),
    uniqueIndex('subscription_changes_one_booked_uq').on(t.subscriptionId).where(sql`status = 'scheduled'`),
    index('subscription_changes_due_idx').on(t.effectiveAt).where(sql`status = 'scheduled'`),
    index('subscription_changes_customer_idx').on(t.tenantId, t.customerId, t.createdAt),
  ],
);

export type InvoiceStatus = 'open' | 'paid' | 'void';

export const invoices = pgTable(
  'invoices',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    subscriptionId: uuid('subscription_id').references(() => subscriptions.id),
    planId: uuid('plan_id').references(() => plans.id),
    number: text('number').notNull(),
    kind: text('kind').$type<'new' | 'renewal' | 'plan_change' | 'manual'>().notNull(),
    subtotal: integer('subtotal').notNull(),
    discount: integer('discount').notNull().default(0),
    amount: integer('amount').notNull(),
    status: text('status').$type<InvoiceStatus>().notNull().default('open'),
    /** Approximate days (labels/reports). The exact period is periodUnit × periodValue. */
    periodDays: integer('period_days').notNull(),
    periodUnit: text('period_unit').$type<ValidityUnit>(),
    periodValue: integer('period_value'),
    /** Unused value of the previous package returned on a restart_now change (shown as discount). */
    prorationCredit: integer('proration_credit').notNull().default(0),
    voucherRedemptionId: uuid('voucher_redemption_id'),
    /** Conditional campaign offer attached at quote/pay-sheet time. */
    campaignId: uuid('campaign_id'),
    /** Extra days granted by an offer (applied on settlement). */
    offerExtraDays: integer('offer_extra_days').notNull().default(0),
    /** How settling this invoice changes the subscription (see billing/plan-change.ts). */
    changeMode: text('change_mode').$type<PlanChangeMode>(),
    description: text('description').notNull(),
    dueAt: ts('due_at').notNull(),
    paidAt: ts('paid_at'),
    voidedAt: ts('voided_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('invoices_subscription_id_fk_idx').on(t.subscriptionId),
    uniqueIndex('invoices_tenant_number_uq').on(t.tenantId, t.number),
    index('invoices_customer_status_idx').on(t.customerId, t.status),
    check('invoices_amount_nonneg', sql`${t.amount} >= 0 and ${t.discount} >= 0`),
  ],
);

export type PaymentProvider = 'mpesa' | 'paystack' | 'bank' | 'manual' | 'voucher' | 'credit';
export type PaymentMethod = 'stk' | 'c2b' | 'claim' | 'statement' | 'manual' | 'voucher' | 'credit';
export type PaymentStatus =
  | 'pending'
  | 'processing'
  | 'pending_approval'
  | 'success'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'reversed';

export const payments = pgTable(
  'payments',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** Wallet top-up by a reseller (no customer); see reseller_wallet_ledger. */
    resellerId: uuid('reseller_id'),
    invoiceId: uuid('invoice_id').references(() => invoices.id),
    collectionAccountId: uuid('collection_account_id').references(() => tenantCollectionAccounts.id),
    /**
     * Router the payment is attributed to (collections by router/site). Set from the hotspot portal,
     * else filled by the payments_attribute_nas trigger from the customer's service account.
     */
    nasId: uuid('nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    /** Which routing rule chose collectionAccountId (customer | router | site | default). */
    routeSource: text('route_source').$type<PaymentRouteSource>(),
    provider: text('provider').$type<PaymentProvider>().notNull(),
    method: text('method').$type<PaymentMethod>().notNull(),
    status: text('status').$type<PaymentStatus>().notNull().default('pending'),
    /** Amount requested from the customer (KES, integer shillings). */
    amount: integer('amount').notNull(),
    /** Amount actually confirmed by the provider. */
    amountReceived: integer('amount_received'),
    currency: text('currency').notNull().default('KES'),
    phone: text('phone'),
    accountReference: text('account_reference'),
    providerReceipt: text('provider_receipt'),
    checkoutRequestId: text('checkout_request_id'),
    merchantRequestId: text('merchant_request_id'),
    idempotencyKey: text('idempotency_key'),
    description: text('description').notNull().default(''),
    failureReason: text('failure_reason'),
    payerName: text('payer_name'),
    paidAt: ts('paid_at'),
    /** Set exactly once when the received amount is posted to the customer's credit ledger. */
    creditedAt: ts('credited_at'),
    expiresAt: ts('expires_at'),
    queryAttempts: integer('query_attempts').notNull().default(0),
    submittedByType: text('submitted_by_type').$type<'staff' | 'subscriber' | 'system'>(),
    submittedById: uuid('submitted_by_id'),
    approvedById: uuid('approved_by_id'),
    approvedAt: ts('approved_at'),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('payments_nas_id_fk_idx').on(t.nasId),
    index('payments_invoice_id_fk_idx').on(t.invoiceId),
    uniqueIndex('payments_receipt_uq')
      .on(t.tenantId, t.provider, t.providerReceipt)
      .where(sql`provider_receipt is not null`),
    index('payments_reseller_idx').on(t.tenantId, t.resellerId).where(sql`reseller_id is not null`),
    /** Staff search by M-Pesa code (any provider). */
    index('payments_receipt_search_idx').on(t.tenantId, t.providerReceipt).where(sql`provider_receipt is not null`),
    uniqueIndex('payments_checkout_uq').on(t.checkoutRequestId).where(sql`checkout_request_id is not null`),
    uniqueIndex('payments_idempotency_uq').on(t.tenantId, t.idempotencyKey).where(sql`idempotency_key is not null`),
    index('payments_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('payments_customer_idx').on(t.customerId, t.createdAt),
    index('payments_nas_idx').on(t.tenantId, t.nasId, t.createdAt).where(sql`nas_id is not null`),
    // Collections reports: received money by day.
    index('payments_success_paid_idx').on(t.tenantId, t.paidAt).where(sql`status = 'success'`),
    index('payments_status_idx').on(t.status, t.expiresAt),
    check('payments_amount_pos', sql`${t.amount} >= 0`),
  ],
);

export const paymentEvents = pgTable(
  'payment_events',
  {
    id: pk(),
    tenantId: tenantRef(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    data: jsonb('data').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('payment_events_payment_idx').on(t.paymentId, t.createdAt)],
);

/** Raw log of every inbound M-Pesa callback, kept before any processing. */
export const mpesaCallbacks = pgTable(
  'mpesa_callbacks',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'stk' | 'c2b_validation' | 'c2b_confirmation'>().notNull(),
    webhookToken: text('webhook_token'),
    checkoutRequestId: text('checkout_request_id'),
    transId: text('trans_id'),
    shortcode: text('shortcode'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    sourceIp: text('source_ip'),
    result: text('result').$type<'received' | 'accepted' | 'duplicate' | 'rejected' | 'error'>().notNull().default('received'),
    error: text('error'),
    processedAt: ts('processed_at'),
    /** Account whose secret URL received it: a failed callback is processed again against this one. */
    accountId: uuid('account_id'),
    attempts: integer('attempts').notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    index('mpesa_callbacks_retry_idx').on(t.createdAt).where(sql`result in ('received', 'error')`),
    index('mpesa_callbacks_checkout_idx').on(t.checkoutRequestId),
    index('mpesa_callbacks_trans_idx').on(t.transId),
    index('mpesa_callbacks_created_idx').on(t.createdAt),
  ],
);

export type ReversalStatus = 'requested' | 'approved' | 'rejected' | 'completed';

export const reversalRequests = pgTable(
  'reversal_requests',
  {
    id: pk(),
    tenantId: tenantRef(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    amount: integer('amount').notNull(),
    reason: text('reason').notNull(),
    status: text('status').$type<ReversalStatus>().notNull().default('requested'),
    requestedById: uuid('requested_by_id').notNull(),
    decidedById: uuid('decided_by_id'),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    completedAt: ts('completed_at'),
    completionReference: text('completion_reference'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('reversal_requests_payment_id_fk_idx').on(t.paymentId),
    index('reversals_tenant_status_idx').on(t.tenantId, t.status),
    uniqueIndex('reversals_open_per_payment_uq')
      .on(t.paymentId)
      .where(sql`status in ('requested','approved')`),
    check('reversals_amount_pos', sql`${t.amount} > 0`),
  ],
);

export type CreditKind = 'payment' | 'invoice_settlement' | 'reversal' | 'adjustment' | 'referral_reward' | 'compensation';

/** Append-only customer wallet ledger. Balance = SUM(amount). */
export const customerCredits = pgTable(
  'customer_credits',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    kind: text('kind').$type<CreditKind>().notNull(),
    paymentId: uuid('payment_id').references(() => payments.id),
    invoiceId: uuid('invoice_id').references(() => invoices.id),
    reversalId: uuid('reversal_id').references(() => reversalRequests.id),
    note: text('note'),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('customer_credits_invoice_id_fk_idx').on(t.invoiceId),
    index('customer_credits_payment_id_fk_idx').on(t.paymentId),
    index('customer_credits_customer_idx').on(t.customerId),
    uniqueIndex('customer_credits_payment_uq').on(t.paymentId).where(sql`kind = 'payment'`),
    uniqueIndex('customer_credits_invoice_uq').on(t.invoiceId).where(sql`kind = 'invoice_settlement'`),
    uniqueIndex('customer_credits_reversal_uq').on(t.reversalId).where(sql`kind = 'reversal'`),
  ],
);
