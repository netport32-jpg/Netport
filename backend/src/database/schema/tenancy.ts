import { sql } from 'drizzle-orm';
import { DEFAULT_PLAN_CHANGE_POLICY, type PlanChangePolicy } from '../../billing/plan-change';
import type { RoleLimits } from '../../common/permissions';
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

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

export const tenantBranding = pgTable('tenant_branding', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  appName: text('app_name').notNull(),
  primaryColor: text('primary_color').notNull().default('#1747C9'),
  logoUrl: text('logo_url'),
  /** Object-storage / local uploads key; public URL derived at read time when set. */
  logoKey: text('logo_key'),
  supportPhone: text('support_phone'),
  supportEmail: text('support_email'),
  whatsappNumber: text('whatsapp_number'),
  supportBanner: text('support_banner'),
  /** Sanitized plain-text landing copy (no HTML/JS). */
  landingHeadline: text('landing_headline'),
  landingCtaLabel: text('landing_cta_label'),
  landingCtaUrl: text('landing_cta_url'),
  /** Brand font ids from BRAND_FONTS (self-hosted in the SPA); null = NetPort's Archivo. */
  fontHeading: text('font_heading'),
  fontBody: text('font_body'),
  updatedAt: updatedAt(),
});

/** The ISP's own terms of service and privacy policy (plain text), shown to its subscribers. */
export const tenantLegal = pgTable(
  'tenant_legal',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    terms: text('terms'),
    privacy: text('privacy'),
    refunds: text('refunds'),
    complaints: text('complaints'),
    outageCredit: text('outage_credit'),
    /** Bumped when the ISP publishes a change that subscribers must accept again. */
    version: integer('version').notNull().default(0),
    /** Subscribers must accept the current version before using the app. */
    requireAcceptance: boolean('require_acceptance').notNull().default(false),
    publishedAt: ts('published_at'),
    updatedAt: updatedAt(),
  },
  () => [
    check('tenant_legal_size_ck', sql`coalesce(length(terms), 0) <= 60000 and coalesce(length(privacy), 0) <= 60000`),
    check('tenant_legal_more_size_ck', sql`coalesce(length(refunds), 0) <= 60000 and coalesce(length(complaints), 0) <= 60000 and coalesce(length(outage_credit), 0) <= 60000`),
  ],
);

/** Custom hostname pointing at the NetPort SPA (e.g. portal.acmeisp.co.ke). */
export type CustomDomainStatus = 'pending' | 'active' | 'failed';

export const customDomains = pgTable(
  'custom_domains',
  {
    id: pk(),
    tenantId: tenantRef(),
    hostname: text('hostname').notNull(),
    status: text('status').$type<CustomDomainStatus>().notNull().default('pending'),
    verifiedAt: ts('verified_at'),
    lastCheckAt: ts('last_check_at'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('custom_domains_hostname_uq').on(sql`lower(${t.hostname})`),
    index('custom_domains_tenant_idx').on(t.tenantId),
  ],
);

export interface TenantFeatures {
  routerSelfService: boolean;
  referrals: boolean;
  campaigns: boolean;
  /** Subscribers may pause their own home plan (days are added back on resume). Off by default. */
  selfServicePause?: boolean;
  pauseMaxDays?: number;
  pausesPerYear?: number;
  /** Subscribers may restart their own managed router from the app. Off by default. */
  selfServiceReboot?: boolean;
  /** A speed test page the app links to, e.g. the ISP's own or https://fast.com. Null hides it. */
  speedTestUrl?: string | null;
}

export const DEFAULT_TENANT_FEATURES: Required<TenantFeatures> = {
  routerSelfService: true,
  referrals: true,
  campaigns: true,
  selfServicePause: false,
  pauseMaxDays: 30,
  pausesPerYear: 2,
  selfServiceReboot: false,
  speedTestUrl: null,
};

/** Per-tenant notification channel preferences (Settings → Notifications). */
export type NotifyChannel = 'in_app' | 'sms';

export interface NotificationPrefs {
  /** Renewal / expiry reminders over SMS (platform AT or BYO key). */
  enableSmsRenewals: boolean;
  /** In-app inbox notifications (always available; this toggles automated ones). */
  enableInApp: boolean;
  /** Preferred delivery order when both channels are enabled. */
  channelOrder: NotifyChannel[];
  /** Send notices on WhatsApp (approved templates) first; SMS only when WhatsApp can't be used. */
  whatsappFirst?: boolean;
}

/** New tenants start with SMS renewals off until prepaid credits are funded. */
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  enableSmsRenewals: false,
  enableInApp: true,
  channelOrder: ['in_app', 'sms'],
};

/** Subscriber portal auth modes + which identifiers can be used to sign in. */
export interface TenantAuthIdentifiers {
  phone: boolean;
  email: boolean;
  accountNumber: boolean;
}

export interface TenantAuthSettings {
  /** Default ON — identifier + password. */
  passwordLogin: boolean;
  /** Default OFF — tenant can enable OTP / passwordless. */
  otpLogin: boolean;
  identifiers: TenantAuthIdentifiers;
  /** When true, password reset/set may use SMS if the customer has no email (and credits allow). */
  allowSmsPasswordReset: boolean;
  /** Staff MFA: required for owners and privileged roles (always), or for every staff member. */
  staffMfa?: 'privileged' | 'all';
}

export const DEFAULT_AUTH_SETTINGS: TenantAuthSettings = {
  passwordLogin: true,
  otpLogin: false,
  identifiers: { phone: true, email: true, accountNumber: true },
  allowSmsPasswordReset: true,
};

/** Username & password policy per service type (MASTER_PLAN §24). */
export type PasswordMode = 'numeric' | 'alnum' | 'same_as_username';
export interface CredentialPolicy {
  /** Tokens: {prefix} {seq} {seq:4} {account} {phone} {phone_last6} {first_name} {site_code} {random:n} */
  pattern: string;
  prefix: string;
  passwordMode: PasswordMode;
  passwordLength: number;
}
export interface UsernamePolicies {
  pppoe: CredentialPolicy;
  hotspot: CredentialPolicy;
}
export const DEFAULT_USERNAME_POLICIES: UsernamePolicies = {
  pppoe: { pattern: '{account}', prefix: '', passwordMode: 'alnum', passwordLength: 8 },
  hotspot: { pattern: '{phone}', prefix: '', passwordMode: 'numeric', passwordLength: 6 },
};

/** What the incident engine does on its own (§8.2). Each step can be switched off. */
export interface IncidentPrefs {
  /** Open incidents from router heartbeats, uplinks and session drops. */
  autoDetect: boolean;
  /** SMS + email the site's on-call technician when an incident is confirmed. */
  pageOnCall: boolean;
  /** In-app message to affected subscribers on confirm and on resolve. */
  notifyInApp: boolean;
  /** Also SMS them (uses message credits or your own gateway). */
  notifySms: boolean;
  /** New tickets from affected subscribers join the incident instead of piling up. */
  attachTickets: boolean;
  /** Don't cut off affected subscribers while the incident is open. */
  pauseSuspensions: boolean;
  /** Paged when the site has no on-call technician. */
  defaultOnCallStaffId: string | null;
}

export const DEFAULT_INCIDENT_PREFS: IncidentPrefs = {
  autoDetect: true,
  pageOnCall: true,
  notifyInApp: true,
  notifySms: false,
  attachTickets: true,
  pauseSuspensions: true,
  defaultOnCallStaffId: null,
};

/** Outage credits (§8.2, Consumer Protection Regs): proposed when an ISP-side outage closes. */
export interface OutageCreditPolicy {
  enabled: boolean;
  /** Only outages at least this long. */
  minHours: number;
  /** Credit = outage length rounded up to this unit. */
  unit: 'hour' | 'day';
  /** Only customers who were online shortly before it started. */
  onlyOnline: boolean;
  onlineWindowMinutes: number;
  /** Apply without a person when the total is within approvalAbove. */
  autoApply: boolean;
  /** KES. Bigger compensation needs a second person. */
  approvalAbove: number;
  notify: boolean;
}

export const DEFAULT_OUTAGE_CREDIT_POLICY: OutageCreditPolicy = {
  enabled: true,
  minHours: 4,
  unit: 'day',
  onlyOnline: true,
  onlineWindowMinutes: 60,
  autoApply: false,
  approvalAbove: 5000,
  notify: true,
};

/** Router update centre defaults (§29.1). Times are local (tenant timezone). */
export interface RouterUpdatePrefs {
  channel: 'long-term' | 'stable' | 'testing';
  windowStart: string;
  windowEnd: string;
  batchSize: number;
}

export const DEFAULT_ROUTER_UPDATE_PREFS: RouterUpdatePrefs = { channel: 'stable', windowStart: '02:00', windowEnd: '04:00', batchSize: 3 };

/** Public status page (§8.2). Off by default: an ISP chooses to publish its outages. */
export interface StatusPagePrefs {
  enabled: boolean;
  historyDays: number;
}

export const DEFAULT_STATUS_PAGE_PREFS: StatusPagePrefs = { enabled: false, historyDays: 30 };

/** New connections (invites and the website form): when the first package is paid, and who is reminded. */
export type PayWhen = 'after_install' | 'before_visit';
export interface ConnectionPrefs {
  payWhen: PayWhen;
  /** Working hours (Mon-Sat 08:00-18:00) a new request may wait before the ISP is reminded. */
  remindAfterHours: number;
  /** Take requests from people without an invite. */
  websiteForm: boolean;
  /** Moving house: how much of a paid fee comes back when the customer cancels before the visit. */
  moveRefundPercent: number;
}

export const DEFAULT_CONNECTION_PREFS: ConnectionPrefs = { payWhen: 'after_install', remindAfterHours: 2, websiteForm: true, moveRefundPercent: 100 };

/** Which automatic payment reminders go out, and when nothing that can wait is sent. */
export interface ReminderPrefs {
  /** Days before the package ends; 0 is the same day. */
  before: number[];
  /** Days after it ended, while something is left to pay. */
  after: number[];
  quiet: boolean;
  /** Whole hours on the ISP's own clock. */
  quietFrom: number;
  quietTo: number;
}

export const DEFAULT_REMINDER_PREFS: ReminderPrefs = { before: [3, 1], after: [], quiet: true, quietFrom: 20, quietTo: 7 };

export const tenantSettings = pgTable('tenant_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  timezone: text('timezone').notNull().default('Africa/Nairobi'),
  currency: text('currency').notNull().default('KES'),
  accountPrefix: text('account_prefix').notNull(),
  nextAccountSeq: integer('next_account_seq').notNull().default(1001),
  nextInvoiceSeq: integer('next_invoice_seq').notNull().default(1),
  invoiceLeadDays: integer('invoice_lead_days').notNull().default(3),
  graceHours: integer('grace_hours').notNull().default(0),
  features: jsonb('features')
    .$type<TenantFeatures>()
    .notNull()
    .default({ routerSelfService: true, referrals: true, campaigns: true }),
  notificationPrefs: jsonb('notification_prefs')
    .$type<NotificationPrefs>()
    .notNull()
    .default(DEFAULT_NOTIFICATION_PREFS),
  auth: jsonb('auth')
    .$type<TenantAuthSettings>()
    .notNull()
    .default(DEFAULT_AUTH_SETTINGS),
  /** How upgrades / downgrades are priced and when they take effect (billing/plan-change.ts). */
  planChangePolicy: jsonb('plan_change_policy')
    .$type<PlanChangePolicy>()
    .notNull()
    .default(DEFAULT_PLAN_CHANGE_POLICY),
  usernamePolicies: jsonb('username_policies')
    .$type<UsernamePolicies>()
    .notNull()
    .default(DEFAULT_USERNAME_POLICIES),
  acsUrl: text('acs_url'),
  acsUsername: text('acs_username'),
  acsPasswordEnc: text('acs_password_enc'),
  /** Branded Africa's Talking sender ID (registered for this ISP). Falls back to platform AT_SENDER_ID. */
  smsSenderId: text('sms_sender_id'),
  /** @deprecated Moved to tenant_sms_gateways (S7); read once by the migration in SmsGatewaysService. */
  atUsername: text('at_username'),
  /** @deprecated See atUsername. */
  atApiKeyEnc: text('at_api_key_enc'),
  /** When the ISP's own gateways all fail, send through NetPort's provider (uses message credits). */
  smsPlatformFallback: boolean('sms_platform_fallback').notNull().default(true),
  incidentPrefs: jsonb('incident_prefs').$type<IncidentPrefs>().notNull().default(DEFAULT_INCIDENT_PREFS),
  outageCreditPolicy: jsonb('outage_credit_policy').$type<OutageCreditPolicy>().notNull().default(DEFAULT_OUTAGE_CREDIT_POLICY),
  routerUpdatePrefs: jsonb('router_update_prefs').$type<RouterUpdatePrefs>().notNull().default(DEFAULT_ROUTER_UPDATE_PREFS),
  statusPage: jsonb('status_page').$type<StatusPagePrefs>().notNull().default(DEFAULT_STATUS_PAGE_PREFS),
  connectionPrefs: jsonb('connection_prefs').$type<ConnectionPrefs>().notNull().default(DEFAULT_CONNECTION_PREFS),
  reminderPrefs: jsonb('reminder_prefs').$type<ReminderPrefs>().notNull().default(DEFAULT_REMINDER_PREFS),
  /** Monthly "What's new" email to the owner. Opt-in. */
  whatsNewDigest: boolean('whats_new_digest').notNull().default(false),
  /** Month (YYYY-MM) the last digest was sent for. */
  whatsNewDigestSent: text('whats_new_digest_sent'),
  /** VAT-registered ISP: invoices record VAT inside the amount (prices are what the customer pays). */
  vatEnabled: boolean('vat_enabled').notNull().default(false),
  /** Basis points: 1600 = 16 %. */
  vatRateBp: integer('vat_rate_bp').notNull().default(1600),
  /** Default for invoices and quotes the ISP writes: line prices already include VAT. */
  pricesIncludeVat: boolean('prices_include_vat').notNull().default(true),
  kraPin: text('kra_pin'),
  /** Printed at the bottom of invoices and quotes (bank details, payment terms). */
  invoiceFooter: text('invoice_footer'),
  /** Credit one person may give (or take) by hand per day, in KES; above it someone else approves. */
  staffCreditDailyLimit: integer('staff_credit_daily_limit').notNull().default(5000),
  updatedAt: updatedAt(),
});

export type CollectionMode = 'instructions_only' | 'c2b_confirmation' | 'stk_live';
export type CollectionAccountType = 'paybill' | 'till' | 'paystack';
export type CredentialMode = 'tenant_app' | 'platform_app';

export const tenantCollectionAccounts = pgTable(
  'tenant_collection_accounts',
  {
    id: pk(),
    tenantId: tenantRef(),
    /** paybill / till: the ISP's own M-Pesa via Daraja. paystack: M-Pesa through the ISP's Paystack account. */
    type: text('type').$type<CollectionAccountType>().notNull(),
    /** Paybill number, or the Till's store/head-office number used as BusinessShortCode. Null for paystack. */
    shortcode: text('shortcode'),
    /** Buy Goods only: the till number customers pay to (PartyB). */
    tillNumber: text('till_number'),
    displayName: text('display_name').notNull(),
    collectionMode: text('collection_mode').$type<CollectionMode>().notNull().default('instructions_only'),
    credentialMode: text('credential_mode').$type<CredentialMode>().notNull().default('tenant_app'),
    environment: text('environment').$type<'sandbox' | 'production'>().notNull().default('production'),
    consumerKeyEnc: text('consumer_key_enc'),
    consumerSecretEnc: text('consumer_secret_enc'),
    passkeyEnc: text('passkey_enc'),
    consumerKeyLast4: text('consumer_key_last4'),
    passkeyLast4: text('passkey_last4'),
    /** Paystack secret key (sk_live_… / sk_test_…), encrypted with tenant AAD. */
    paystackSecretKeyEnc: text('paystack_secret_key_enc'),
    paystackSecretKeyLast4: text('paystack_secret_key_last4'),
    /** Paystack webhook signing secret (whsec_…); without it only the legacy signature is accepted. */
    paystackWebhookSecretEnc: text('paystack_webhook_secret_enc'),
    /** Random path token embedded in callback URLs; used to bind callbacks to this tenant. */
    webhookToken: text('webhook_token').notNull(),
    c2bRegisteredAt: ts('c2b_registered_at'),
    c2bLastError: text('c2b_last_error'),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('collection_accounts_tenant_idx').on(t.tenantId),
    uniqueIndex('collection_accounts_webhook_token_uq').on(t.webhookToken),
    uniqueIndex('collection_accounts_tenant_shortcode_uq').on(t.tenantId, t.shortcode, t.type),
    uniqueIndex('collection_accounts_default_uq').on(t.tenantId).where(sql`is_default = true`),
    check('collection_accounts_shortcode_ck', sql`${t.type} = 'paystack' or ${t.shortcode} is not null`),
  ],
);

export const tenantBankAccounts = pgTable(
  'tenant_bank_accounts',
  {
    id: pk(),
    tenantId: tenantRef(),
    bankName: text('bank_name').notNull(),
    accountName: text('account_name').notNull(),
    accountNumber: text('account_number').notNull(),
    branch: text('branch'),
    swiftCode: text('swift_code'),
    /** Some banks accept M-Pesa via a bank paybill (e.g. 522522) with the account as reference. */
    bankPaybill: text('bank_paybill'),
    instructions: text('instructions'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('bank_accounts_tenant_idx').on(t.tenantId)],
);

export type StaffStatus = 'invited' | 'active' | 'suspended';


export const staffUsers = pgTable(
  'staff_users',
  {
    id: pk(),
    tenantId: tenantRef(),
    /** Null for field staff who never sign in (installers): no account, no seat, still rateable. */
    email: text('email'),
    fullName: text('full_name').notNull(),
    /** Per-ISP number customers can find them by ("No. 12"). A trigger assigns the next one on insert. */
    staffNumber: integer('staff_number').notNull().default(0),
    phone: text('phone'),
    department: text('department'),
    passwordHash: text('password_hash'),
    status: text('status').$type<StaffStatus>().notNull().default('invited'),
    isOwner: boolean('is_owner').notNull().default(false),
    emailVerifiedAt: ts('email_verified_at'),
    mfaSecretEnc: text('mfa_secret_enc'),
    /** When MFA is required for them but not set up: sign-in works until this date (§7.3). */
    mfaGraceUntil: ts('mfa_grace_until'),
    /** Personal landing page override (otherwise from their role). */
    homeRoute: text('home_route'),
    /** Short code customers type in the app to rate the person who helped them. */
    reviewCode: text('review_code')
      .notNull()
      .default(sql`upper(substr(md5(gen_random_uuid()::text), 1, 6))`),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: ts('locked_until'),
    lastLoginAt: ts('last_login_at'),
    lastSeenAt: ts('last_seen_at'),
    /** Up to 6 menu pages this person pinned to the top of their sidebar. */
    navPins: jsonb('nav_pins').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('staff_users_tenant_email_uq').on(t.tenantId, sql`lower(${t.email})`),
    uniqueIndex('staff_users_review_code_uq').on(t.tenantId, t.reviewCode),
    uniqueIndex('staff_users_number_uq').on(t.tenantId, t.staffNumber),
    check('staff_users_number_ck', sql`staff_number > 0`),
    check('staff_users_no_email_no_login_ck', sql`email is not null or (password_hash is null and is_owner = false)`),
    index('staff_users_email_idx').on(sql`lower(${t.email})`),
  ],
);

export const staffRoles = pgTable(
  'staff_roles',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    isPreset: boolean('is_preset').notNull().default(false),
    parentPresetSlug: text('parent_preset_slug'),
    /** Approval limits (§23); null value = unlimited, absent = none. */
    limits: jsonb('limits').$type<RoleLimits>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('staff_roles_tenant_slug_uq').on(t.tenantId, t.slug),
    uniqueIndex('staff_roles_tenant_name_uq').on(t.tenantId, sql`lower(${t.name})`),
  ],
);

export const staffRolePermissions = pgTable(
  'staff_role_permissions',
  {
    tenantId: tenantRef(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => staffRoles.id, { onDelete: 'cascade' }),
    permissionCode: text('permission_code').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionCode] })],
);

export const staffRoleAssignments = pgTable(
  'staff_role_assignments',
  {
    tenantId: tenantRef(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffUsers.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => staffRoles.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.roleId] }), index('role_assignments_role_idx').on(t.roleId)],
);

/** Named per-tenant sequences (e.g. username {seq} per service type). Atomic upsert-increment. */
export const tenantCounters = pgTable(
  'tenant_counters',
  {
    tenantId: tenantRef(),
    key: text('key').notNull(),
    value: integer('value').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);
