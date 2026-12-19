import { sql } from 'drizzle-orm';
import { index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts } from './_common';
import { tenants } from './platform';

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
