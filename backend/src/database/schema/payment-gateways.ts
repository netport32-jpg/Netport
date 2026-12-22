import { boolean, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';

export type GatewayProvider = 'paystack' | 'flutterwave' | 'paypal' | 'pesapal' | 'stripe' | 'dpo';

/** An online payment method the ISP has connected. Secrets are one encrypted JSON blob. */
export const paymentGateways = pgTable(
  'payment_gateways',
  {
    id: pk(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<GatewayProvider>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** What customers see, e.g. "Card or M-Pesa". Null: the provider's default. */
    label: text('label'),
    /** Non-secret settings (mode, exchange rate, Pesapal IPN id). */
    config: jsonb('config').$type<Record<string, string | number | null>>().notNull().default({}),
    secretsEnc: text('secrets_enc').notNull(),
    /** Last 4 characters of the main key, to recognise it. */
    secretsHint: text('secrets_hint'),
    webhookToken: text('webhook_token').notNull(),
    sort: integer('sort').notNull().default(0),
    lastCheckedAt: ts('last_checked_at'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('payment_gateways_tenant_provider_uq').on(t.tenantId, t.provider), uniqueIndex('payment_gateways_webhook_token_uq').on(t.webhookToken)],
);

/** A way to pay outside the app. Customers see the details, pay, and submit their reference. */
export const offlinePayMethods = pgTable('offline_pay_methods', {
  id: pk(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  label: text('label').notNull(),
  /** Phone, till, paybill, account number, wallet address or office location. */
  number: text('number').notNull(),
  accountName: text('account_name'),
  /** What to quote; {account} becomes the customer's account number. */
  reference: text('reference'),
  instructions: text('instructions'),
  enabled: boolean('enabled').notNull().default(true),
  sort: integer('sort').notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
