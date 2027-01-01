import { sql } from 'drizzle-orm';
import { bigint, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts } from './_common';
import { tenants } from './platform';
import { customers, subscriptions } from './billing';
import { staffUsers } from './tenancy';

/** Who can hold MFA factors: ISP staff and NetPort platform owners (MASTER_PLAN §7.3). */
export type MfaPrincipalType = 'staff' | 'platform_owner';
export type MfaFactorKind = 'totp' | 'passkey';

/**
 * Second factors. TOTP secrets are encrypted (tenant AAD, or none for platform owners);
 * passkeys keep the public key and signature counter only. A TOTP factor is unusable until
 * confirmed with a first code.
 */
export const mfaFactors = pgTable(
  'mfa_factors',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    principalType: text('principal_type').$type<MfaPrincipalType>().notNull(),
    principalId: uuid('principal_id').notNull(),
    kind: text('kind').$type<MfaFactorKind>().notNull(),
    label: text('label').notNull(),
    secretEnc: text('secret_enc'),
    /** TOTP: last accepted 30-second step, so a code can't be replayed. */
    lastStep: bigint('last_step', { mode: 'number' }),
    /** Passkey: credential id (base64url), COSE public key (base64url), counter, transports, RP id. */
    credentialId: text('credential_id'),
    publicKey: text('public_key'),
    signCount: bigint('sign_count', { mode: 'number' }).notNull().default(0),
    transports: text('transports').array().notNull().default(sql`'{}'::text[]`),
    rpId: text('rp_id'),
    confirmedAt: ts('confirmed_at'),
    lastUsedAt: ts('last_used_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('mfa_factors_principal_idx').on(t.principalType, t.principalId),
    uniqueIndex('mfa_factors_credential_uq').on(t.credentialId).where(sql`credential_id is not null`),
  ],
);

/** One-time recovery codes (hashed); a fresh set replaces the old one. */
export const mfaRecoveryCodes = pgTable(
  'mfa_recovery_codes',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    principalType: text('principal_type').$type<MfaPrincipalType>().notNull(),
    principalId: uuid('principal_id').notNull(),
    codeHash: text('code_hash').notNull(),
    usedAt: ts('used_at'),
    createdAt: createdAt(),
  },
  (t) => [index('mfa_recovery_principal_idx').on(t.principalType, t.principalId)],
);

export type AuthChallengePurpose = 'mfa' | 'enroll' | 'workspace';

/**
 * Half-finished sign-ins: the password was right and the next step (second factor, first
 * enrolment, or choosing a workspace) is pending. Short-lived, single-use, attempt-limited.
 * Also holds WebAuthn challenges for step-up and passkey registration of signed-in users.
 */
export const authChallenges = pgTable(
  'auth_challenges',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    principalType: text('principal_type').$type<MfaPrincipalType>().notNull(),
    principalId: uuid('principal_id').notNull(),
    purpose: text('purpose').$type<AuthChallengePurpose | 'webauthn'>().notNull(),
    tokenHash: text('token_hash'),
    webauthnChallenge: text('webauthn_challenge'),
    /** workspace: candidate { tenantId, staffId } pairs; webauthn: what the challenge is for. */
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('auth_challenges_token_uq').on(t.tokenHash).where(sql`token_hash is not null`), index('auth_challenges_principal_idx').on(t.principalId, t.purpose)],
);

// ---------------------------------------------------------------- customer control (§23)

export type ExtensionReason = 'goodwill' | 'outage' | 'promo' | 'correction' | 'compensation';

/** Every time staff gave a customer more time: for the timeline and "days given away" reports. */
export const serviceExtensions = pgTable(
  'service_extensions',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => subscriptions.id, { onDelete: 'cascade' }),
    fromExpiresAt: ts('from_expires_at'),
    toExpiresAt: ts('to_expires_at').notNull(),
    seconds: integer('seconds').notNull(),
    reason: text('reason').$type<ExtensionReason>().notNull(),
    note: text('note'),
    createdById: uuid('created_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    approvalId: uuid('approval_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('service_extensions_subscription_id_fk_idx').on(t.subscriptionId),
    index('service_extensions_customer_id_fk_idx').on(t.customerId),index('service_extensions_customer_idx').on(t.tenantId, t.customerId, t.createdAt)],
);

/** credit: money on a customer's account above someone's daily limit; `magnitude` is whole shillings. */
export type ApprovalKind = 'extend' | 'credit';
export type ApprovalStatus = 'requested' | 'approved' | 'rejected' | 'cancelled' | 'expired';

/** Maker-checker requests for actions above the requester's limit (§23). */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ApprovalKind>().notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    /** Size of the request in the unit limits use (extend: seconds), for "who can approve". */
    magnitude: integer('magnitude').notNull(),
    reason: text('reason').notNull(),
    status: text('status').$type<ApprovalStatus>().notNull().default('requested'),
    requestedById: uuid('requested_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    decidedById: uuid('decided_by_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    decidedAt: ts('decided_at'),
    decisionNote: text('decision_note'),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('approval_requests_customer_id_fk_idx').on(t.customerId),
    index('approval_requests_status_idx').on(t.tenantId, t.status, t.createdAt),
    uniqueIndex('approval_requests_one_open_uq').on(t.tenantId, t.kind, t.customerId).where(sql`status = 'requested'`),
  ],
);
