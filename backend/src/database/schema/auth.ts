import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts } from './_common';
import { tenants } from './platform';
import { staffUsers } from './tenancy';

export type PrincipalType = 'platform_owner' | 'staff' | 'subscriber' | 'reseller';

export const invites = pgTable(
  'invites',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    principalType: text('principal_type').$type<'staff' | 'platform_owner'>().notNull(),
    principalId: uuid('principal_id').notNull(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
    revokedAt: ts('revoked_at'),
    invitedByType: text('invited_by_type').$type<PrincipalType | 'system'>().notNull(),
    invitedById: uuid('invited_by_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('invites_token_uq').on(t.tokenHash), index('invites_principal_idx').on(t.principalId)],
);

/** Single-use tokens for email verification, password reset, and first-time set-password. */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: pk(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<'email_verify' | 'password_reset' | 'password_set'>().notNull(),
    principalType: text('principal_type').$type<'staff' | 'platform_owner' | 'subscriber'>().notNull(),
    principalId: uuid('principal_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('auth_tokens_token_uq').on(t.tokenHash), index('auth_tokens_principal_idx').on(t.principalId)],
);

export const otpCodes = pgTable(
  'otp_codes',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').notNull(),
    channel: text('channel').$type<'sms' | 'email'>().notNull(),
    destination: text('destination').notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('otp_codes_customer_idx').on(t.tenantId, t.customerId, t.createdAt)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: pk(),
    principalType: text('principal_type').$type<PrincipalType>().notNull(),
    principalId: uuid('principal_id').notNull(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    revokedReason: text('revoked_reason'),
    replacedById: uuid('replaced_by_id'),
    userAgent: text('user_agent'),
    ip: text('ip'),
    lastUsedAt: ts('last_used_at'),
    /** When this person proved who they are; carried across refresh rotation. The longest a sign-in may last counts from here. */
    signedInAt: ts('signed_in_at').notNull().defaultNow(),
    /** Last time a person (not a timer) used it, as reported by the web app. Null = never reported, so never "away". */
    lastActivityAt: ts('last_activity_at'),
    /** When this sign-in passed a second factor (carried across refresh rotation). */
    mfaAt: ts('mfa_at'),
    /** Last step-up (re-entered second factor) for sensitive actions; valid for 5 minutes. */
    stepUpAt: ts('step_up_at'),
    stepUpFailures: integer('step_up_failures').notNull().default(0),
    /** NetPort support working inside an ISP console: the grant this session lives and dies with. */
    supportGrantId: uuid('support_grant_id'),
    /** How this sign-in was proven: pwd, totp, passkey, recovery, otp. */
    authMethods: text('auth_methods').array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('sessions_token_uq').on(t.tokenHash),
    index('sessions_principal_idx').on(t.principalType, t.principalId),
    index('sessions_family_idx').on(t.familyId),
  ],
);

/** An account at another provider that may sign in as one of ours. ISP staff and Google only. */
export const externalIdentities = pgTable(
  'external_identities',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    accountType: text('account_type').$type<'staff'>().notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => staffUsers.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'google'>().notNull(),
    /** The provider's permanent id. The email can change hands; this cannot. */
    subject: text('subject').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull(),
    connectedAt: ts('connected_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [
    uniqueIndex('external_identities_account_uq').on(t.accountId, t.provider),
    uniqueIndex('external_identities_subject_uq').on(t.provider, t.subject, t.tenantId),
    index('external_identities_tenant_id_fk_idx').on(t.tenantId),
  ],
);

export type GooglePurpose = 'sign_in' | 'connect' | 'invite';

/** One trip to Google and back (auth/google): ten minutes, each step once. System access only. */
export const googleSignIns = pgTable(
  'google_sign_ins',
  {
    id: pk(),
    purpose: text('purpose').$type<GooglePurpose>().notNull(),
    /** The web address it started on, and the only one it returns to. */
    origin: text('origin').notNull(),
    onlyWorkspaceId: uuid('only_workspace_id').references(() => tenants.id, { onDelete: 'cascade' }),
    /** connect: the staff member who asked. */
    accountId: uuid('account_id').references(() => staffUsers.id, { onDelete: 'cascade' }),
    inviteId: uuid('invite_id').references(() => invites.id, { onDelete: 'cascade' }),
    /** Hash of a secret only the page that started it has. */
    pageHash: text('page_hash').notNull(),
    ticketHash: text('ticket_hash').notNull(),
    browserHash: text('browser_hash'),
    stateHash: text('state_hash'),
    nonce: text('nonce'),
    pkceEnc: text('pkce_enc'),
    codeHash: text('code_hash'),
    subject: text('subject'),
    email: text('email'),
    emailVerified: boolean('email_verified'),
    openedAt: ts('opened_at'),
    returnedAt: ts('returned_at'),
    finishedAt: ts('finished_at'),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('google_sign_ins_ticket_uq').on(t.ticketHash),
    uniqueIndex('google_sign_ins_state_uq').on(t.stateHash),
    uniqueIndex('google_sign_ins_code_uq').on(t.codeHash),
    index('google_sign_ins_expires_idx').on(t.expiresAt),
    index('google_sign_ins_only_workspace_id_fk_idx').on(t.onlyWorkspaceId),
    index('google_sign_ins_account_id_fk_idx').on(t.accountId),
    index('google_sign_ins_invite_id_fk_idx').on(t.inviteId),
  ],
);

/** Passwords tried for one sign-in name from one address (`*` = all addresses), within 15 minutes. System access only. */
export const signInGuesses = pgTable(
  'sign_in_guesses',
  {
    id: pk(),
    accountHash: text('account_hash').notNull(),
    address: text('address').notNull(),
    tries: integer('tries').notNull().default(1),
    startedAt: ts('started_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('sign_in_guesses_uq').on(t.accountHash, t.address), index('sign_in_guesses_started_idx').on(t.startedAt)],
);
