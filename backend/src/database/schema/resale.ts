import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './_common';
import { tenants } from './platform';
import { payments, plans } from './billing';
import { nasDevices } from './network';

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });

// ---------------------------------------------------------------- resellers (MASTER_PLAN §5.5)

/**
 * wholesale: buys vouchers at a discount from a prepaid wallet and sets their own retail price.
 * commission: sells at the ISP's price; their discount is their commission, and they may run a
 * negative balance up to `creditLimit` (cash collected, settled by paying the ISP's paybill).
 */
export type ResellerModel = 'wholesale' | 'commission';
export type ResellerStatus = 'active' | 'suspended';

export const resellers = pgTable(
  'resellers',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    /** E.164 without "+"; also the login. */
    phone: text('phone').notNull(),
    email: text('email'),
    /** Paybill account for wallet top-ups, e.g. R0001 (printed as R-0001). */
    accountRef: text('account_ref').notNull(),
    model: text('model').$type<ResellerModel>().notNull().default('wholesale'),
    /** Default discount off the package price (wholesale) or commission (commission model), %. */
    discountPct: integer('discount_pct').notNull().default(0),
    /** How far below zero the wallet may go (KES). 0 = prepaid only. */
    creditLimit: integer('credit_limit').notNull().default(0),
    /** Where their vouchers are meant to be used; a redemption elsewhere is flagged. Empty = anywhere. */
    siteIds: uuid('site_ids').array().notNull().default(sql`'{}'::uuid[]`),
    status: text('status').$type<ResellerStatus>().notNull().default('active'),
    passwordHash: text('password_hash'),
    passwordMustChange: boolean('password_must_change').notNull().default(true),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: ts('locked_until'),
    lastLoginAt: ts('last_login_at'),
    /** Sub-resellers (later): schema-ready. */
    parentResellerId: uuid('parent_reseller_id'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('resellers_tenant_phone_uq').on(t.tenantId, t.phone),
    uniqueIndex('resellers_tenant_ref_uq').on(t.tenantId, t.accountRef),
    check('resellers_discount_ck', sql`${t.discountPct} between 0 and 90`),
    check('resellers_credit_ck', sql`${t.creditLimit} >= 0`),
  ],
);

/** consignment_sale: a commission reseller sold (or a customer first used) a voucher; they owe the ISP price less commission. */
export type ResellerLedgerKind = 'topup' | 'batch_purchase' | 'consignment_sale' | 'adjustment' | 'refund' | 'payout';

/** Append-only wallet (a trigger refuses UPDATE/DELETE). Balance = sum(amount). */
export const resellerWalletLedger = pgTable(
  'reseller_wallet_ledger',
  {
    id: pk(),
    tenantId: tenantRef(),
    resellerId: uuid('reseller_id')
      .notNull()
      .references(() => resellers.id, { onDelete: 'cascade' }),
    /** KES; + money in, − money out. */
    amount: integer('amount').notNull(),
    kind: text('kind').$type<ResellerLedgerKind>().notNull(),
    paymentId: uuid('payment_id').references(() => payments.id),
    batchId: uuid('batch_id'),
    note: text('note'),
    idempotencyKey: text('idempotency_key'),
    createdByType: text('created_by_type').$type<'staff' | 'reseller' | 'system'>().notNull(),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('reseller_wallet_ledger_payment_id_fk_idx').on(t.paymentId),
    index('reseller_wallet_ledger_reseller_id_fk_idx').on(t.resellerId),
    index('reseller_ledger_reseller_idx').on(t.tenantId, t.resellerId, t.createdAt),
    uniqueIndex('reseller_ledger_payment_uq').on(t.paymentId).where(sql`payment_id is not null`),
    uniqueIndex('reseller_ledger_idem_uq').on(t.tenantId, t.idempotencyKey).where(sql`idempotency_key is not null`),
    check('reseller_ledger_nonzero_ck', sql`${t.amount} <> 0`),
  ],
);

/** Per-reseller wholesale price for a package (overrides the reseller's discount). */
export const resellerPrices = pgTable(
  'reseller_prices',
  {
    tenantId: tenantRef(),
    resellerId: uuid('reseller_id')
      .notNull()
      .references(() => resellers.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    price: integer('price').notNull(),
  },
  (t) => [primaryKey({ columns: [t.resellerId, t.planId] }), check('reseller_prices_ck', sql`${t.price} >= 0`)],
);

// ---------------------------------------------------------------- access vouchers (§5.5, §30.2)

export type VoucherCharset = 'numeric' | 'letters' | 'mixed';
export interface VoucherCodeStyle {
  charset: VoucherCharset;
  length: number;
  prefix: string;
}
/** single: the code is username and password. user_pin: code + separate PIN. */
export type VoucherMode = 'single' | 'user_pin';
/** first_use: package validity from first login. fixed_window: valid between two times. use_by: first login before a date. */
export type VoucherValidity = 'first_use' | 'fixed_window' | 'use_by';

export const accessVoucherBatches = pgTable(
  'access_voucher_batches',
  {
    id: pk(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    notes: text('notes'),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
    quantity: integer('quantity').notNull(),
    codeStyle: jsonb('code_style').$type<VoucherCodeStyle>().notNull(),
    mode: text('mode').$type<VoucherMode>().notNull().default('single'),
    validity: text('validity').$type<VoucherValidity>().notNull().default('first_use'),
    windowStart: ts('window_start'),
    windowEnd: ts('window_end'),
    /** use_by: last day a voucher can be first used (tenant timezone, inclusive). */
    useBy: date('use_by'),
    /** null = the package's device limit. */
    deviceLimit: integer('device_limit'),
    /** Restriction: only on these routers / sites (empty = anywhere). */
    nasIds: uuid('nas_ids').array().notNull().default(sql`'{}'::uuid[]`),
    siteIds: uuid('site_ids').array().notNull().default(sql`'{}'::uuid[]`),
    /** Price printed on the voucher (KES; null = not printed). */
    faceValue: integer('face_value'),
    resellerId: uuid('reseller_id').references(() => resellers.id, { onDelete: 'set null' }),
    /** What the reseller paid per voucher (null for ISP stock). */
    wholesalePrice: integer('wholesale_price'),
    status: text('status').$type<'active' | 'void'>().notNull().default('active'),
    printedAt: ts('printed_at'),
    /** Client idempotency key of the request that made the batch (retries return it). */
    clientKey: text('client_key'),
    createdByType: text('created_by_type').$type<'staff' | 'reseller' | 'system'>().notNull(),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('access_voucher_batches_reseller_id_fk_idx').on(t.resellerId),
    index('voucher_batches_tenant_idx').on(t.tenantId, t.createdAt),
    index('voucher_batches_reseller_idx').on(t.tenantId, t.resellerId),
    uniqueIndex('voucher_batches_client_key_uq').on(t.tenantId, t.clientKey).where(sql`client_key is not null`),
    check('voucher_batches_qty_ck', sql`${t.quantity} between 1 and 10000`),
    check('voucher_batches_window_ck', sql`${t.validity} <> 'fixed_window' or (${t.windowStart} is not null and ${t.windowEnd} > ${t.windowStart})`),
    check('voucher_batches_useby_ck', sql`${t.validity} <> 'use_by' or ${t.useBy} is not null`),
  ],
);

export type AccessVoucherStatus = 'unused' | 'sold' | 'active' | 'expired' | 'void';

/**
 * One code. Looked up by a keyed hash (never by plaintext); the code itself is kept encrypted
 * because ISPs reprint, export and sell stock by SMS.
 */
export const accessVouchers = pgTable(
  'access_vouchers',
  {
    id: pk(),
    tenantId: tenantRef(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => accessVoucherBatches.id, { onDelete: 'cascade' }),
    /** Position in the batch (printed as a serial for stock-taking). */
    serial: integer('serial').notNull(),
    codeHash: text('code_hash').notNull(),
    codeEnc: text('code_enc').notNull(),
    codeLast3: text('code_last3').notNull(),
    pinEnc: text('pin_enc'),
    status: text('status').$type<AccessVoucherStatus>().notNull().default('unused'),
    resellerId: uuid('reseller_id').references(() => resellers.id, { onDelete: 'set null' }),
    soldToPhone: text('sold_to_phone'),
    soldAt: ts('sold_at'),
    soldByType: text('sold_by_type').$type<'staff' | 'reseller'>(),
    soldById: uuid('sold_by_id'),
    /** Client key of the "sell" request that took this voucher (retries get the same code). */
    saleKey: text('sale_key'),
    firstUsedAt: ts('first_used_at'),
    expiresAt: ts('expires_at'),
    redeemedNasId: uuid('redeemed_nas_id').references(() => nasDevices.id, { onDelete: 'set null' }),
    boundMacs: text('bound_macs').array().notNull().default(sql`'{}'::text[]`),
    voidedAt: ts('voided_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('access_vouchers_redeemed_nas_id_fk_idx').on(t.redeemedNasId),
    index('access_vouchers_reseller_id_fk_idx').on(t.resellerId),
    uniqueIndex('access_vouchers_code_uq').on(t.tenantId, t.codeHash),
    uniqueIndex('access_vouchers_serial_uq').on(t.batchId, t.serial),
    uniqueIndex('access_vouchers_sale_uq').on(t.tenantId, t.saleKey).where(sql`sale_key is not null`),
    index('access_vouchers_batch_status_idx').on(t.tenantId, t.batchId, t.status),
    index('access_vouchers_reseller_idx').on(t.tenantId, t.resellerId, t.status),
    index('access_vouchers_macs_gin').using('gin', t.boundMacs),
  ],
);

/** Redemption attempts (portal + RADIUS), for lockout and spike alerts. Pruned after a week. */
export const accessVoucherAttempts = pgTable(
  'access_voucher_attempts',
  {
    id: pk(),
    tenantId: tenantRef(),
    nasId: uuid('nas_id'),
    mac: text('mac'),
    ip: text('ip'),
    ok: boolean('ok').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('voucher_attempts_mac_idx').on(t.tenantId, t.mac, t.createdAt),
    index('voucher_attempts_nas_idx').on(t.tenantId, t.nasId, t.createdAt),
  ],
);
