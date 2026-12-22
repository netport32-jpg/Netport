import { sql } from 'drizzle-orm';
import { boolean, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { customers, payments, plans } from './billing';
import { nasDevices, serviceAccounts } from './network';
import type { PortalTheme } from '../../hotspot/portal-theme';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

/**
 * A phone/laptop bound to a hotspot account (MASTER_PLAN §5.3): "one phone = one account,
 * devices are children". A MAC belongs to at most one account per ISP; binding moves it.
 */
export const subscriberDevices = pgTable(
  'subscriber_devices',
  {
    id: pk(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    serviceAccountId: uuid('service_account_id')
      .notNull()
      .references(() => serviceAccounts.id, { onDelete: 'cascade' }),
    /** AA:BB:CC:DD:EE:FF */
    mac: text('mac').notNull(),
    label: text('label'),
    lastIp: text('last_ip'),
    lastNasId: uuid('last_nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    boundAt: ts('bound_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    index('subscriber_devices_last_nas_id_fk_idx').on(t.lastNasId),
    index('subscriber_devices_service_account_id_fk_idx').on(t.serviceAccountId),
    index('subscriber_devices_customer_id_fk_idx').on(t.customerId),uniqueIndex('subscriber_devices_tenant_mac_uq').on(t.tenantId, t.mac), index('subscriber_devices_account_idx').on(t.tenantId, t.serviceAccountId)],
);

/** awaiting_payment → paid | failed | expired; `verified` = returning customer proved their phone by SMS code. */
export type PortalSessionStatus = 'awaiting_payment' | 'paid' | 'verified' | 'failed' | 'expired';

/**
 * One captive-portal purchase. The browser holds a random token (stored hashed); the device is
 * bound to the account only once the payment succeeds (proof of the paying phone).
 */
export const portalSessions = pgTable(
  'portal_sessions',
  {
    id: pk(),
    tenantId: tenantRef(),
    tokenHash: text('token_hash').notNull(),
    nasId: uuid('nas_id')
      .notNull()
      .references(() => nasDevices.id, { onDelete: 'cascade' }),
    mac: text('mac'),
    ip: text('ip'),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id').references(() => plans.id),
    paymentId: uuid('payment_id').references(() => payments.id),
    status: text('status').$type<PortalSessionStatus>().notNull().default('awaiting_payment'),
    /** Device binding outcome once paid: bound | already | limit | no_mac. */
    binding: text('binding'),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('portal_sessions_payment_id_fk_idx').on(t.paymentId),
    index('portal_sessions_customer_id_fk_idx').on(t.customerId),
    index('portal_sessions_nas_id_fk_idx').on(t.nasId),
    uniqueIndex('portal_sessions_token_uq').on(t.tokenHash),
    // One portal session per payment: a retried purchase re-issues the token instead of duplicating.
    uniqueIndex('portal_sessions_payment_uq').on(t.paymentId).where(sql`payment_id is not null`),
    index('portal_sessions_expiry_idx').on(t.expiresAt),
  ],
);

/** Saved portal designs (§30.1). One is the ISP default; others are assigned per site or router. */
export const portalThemes = pgTable(
  'portal_themes',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    theme: jsonb('theme').$type<PortalTheme>().notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('portal_themes_tenant_name_uq').on(t.tenantId, sql`lower(${t.name})`),
    uniqueIndex('portal_themes_one_default_uq').on(t.tenantId).where(sql`is_default`),
  ],
);

/** Theme for one site or router; the router's own wins over its site's, then the ISP default. */
export const portalThemeAssignments = pgTable(
  'portal_theme_assignments',
  {
    id: pk(),
    tenantId: tenantRef(),
    themeId: uuid('theme_id')
      .notNull()
      .references(() => portalThemes.id, { onDelete: 'cascade' }),
    scope: text('scope').$type<'site' | 'nas'>().notNull(),
    targetId: uuid('target_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('portal_theme_assignments_target_uq').on(t.tenantId, t.scope, t.targetId)],
);
