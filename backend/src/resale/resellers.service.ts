import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  accessVoucherBatches,
  accessVouchers,
  nasDevices,
  payments,
  plans,
  resellerPrices,
  resellers,
  resellerWalletLedger,
  sites,
  tenantCounters,
  tenants,
} from '../database/schema';
import { randomChars } from '../common/crypto';
import { badRequest, conflict, forbidden, isUniqueViolation, notFound, tooMany, unauthorized } from '../common/errors';
import { normalizeKePhone, zPatch } from '../common/zod.pipe';
import { hashPassword, verifyPassword } from '../auth/passwords';
import { AuditService } from '../audit/audit.service';
import { SessionService, type IssuedSession } from '../auth/session.service';
import type { PublicTenant } from '../tenancy/tenant-resolver.service';
import { MessagingService } from '../messaging/messaging.service';
import { env } from '../config/env';
import { AccessVouchersService, maskPhone, toVoucherDto, type BatchInput } from './access-vouchers.service';
import { ResellerWalletService, type LedgerActor, type ResellerRow } from './reseller-wallet.service';

const LOCK_AFTER_FAILURES = 5;
const LOCK_MINUTES = 15;
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';

export const resellerInputSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().min(9).max(16),
    email: z.email().max(120).optional().or(z.literal('').transform(() => undefined)),
    model: z.enum(['wholesale', 'commission']).default('wholesale'),
    discountPct: z.number().int().min(0).max(90).default(10),
    creditLimit: z.number().int().min(0).max(10_000_000).default(0),
    siteIds: z.array(z.uuid()).max(100).default([]),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export const resellerPatchSchema = zPatch(resellerInputSchema).extend({ status: z.enum(['active', 'suspended']).optional() }).strict();

/** A reseller's batch purchase: the studio's options minus the ones only the ISP sets. */
export const resellerBuySchema = z
  .object({
    planId: z.uuid(),
    quantity: z.number().int().min(1).max(1000),
    /** Their own retail price, printed on the cards (optional). */
    faceValue: z.number().int().min(0).max(1_000_000).optional(),
    name: z.string().trim().min(2).max(60).optional(),
    idempotencyKey: z.string().trim().min(8).max(80),
  })
  .strict();

type Staffish = { type: 'staff'; id: string; tenantId: string };

/** Paybill account for a reseller's top-ups: R0001, R0002, … (shown as R-0001). */
export const displayRef = (ref: string) => `${ref.slice(0, 1)}-${ref.slice(1)}`;

/**
 * Resellers (MASTER_PLAN §5.5): accounts, login, wallet top-ups, wholesale purchases and the
 * ISP's view of stock, sales and what is still owed in service.
 */
@Injectable()
export class ResellersService {
  private readonly logger = new Logger(ResellersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly wallet: ResellerWalletService,
    private readonly vouchers: AccessVouchersService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly messaging: MessagingService,
    private readonly entitlements: EntitlementsService,
  ) {}

  // ------------------------------------------------------------------ ISP side

  private async nextRef(tx: Tx, tenantId: string): Promise<string> {
    const [row] = await tx
      .insert(tenantCounters)
      .values({ tenantId, key: 'reseller_ref', value: 1 })
      .onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.key], set: { value: sql`${tenantCounters.value} + 1` } })
      .returning({ value: tenantCounters.value });
    return `R${String(row.value).padStart(4, '0')}`;
  }

  private async assertSites(tx: Tx, ids: string[]) {
    if (!ids.length) return;
    const found = await tx.select({ id: sites.id }).from(sites).where(inArray(sites.id, ids));
    if (found.length !== new Set(ids).size) throw badRequest('SITE_NOT_FOUND', 'One of the sites does not exist');
  }

  /** Creates the reseller with a one-time password (shown once, and texted to them). */
  async create(staff: Staffish, raw: z.input<typeof resellerInputSchema>) {
    const b = resellerInputSchema.parse(raw);
    await this.entitlements.assertFeature(staff.tenantId, 'resellers');
    const phone = normalizeKePhone(b.phone);
    if (!phone) throw badRequest('PHONE_INVALID', 'Enter a valid Kenyan mobile number');
    const temporaryPassword = randomChars(TEMP_PASSWORD_ALPHABET, 10);
    const passwordHash = await hashPassword(temporaryPassword);
    const r = await this.db.tx(async (tx) => {
      await this.assertSites(tx, b.siteIds);
      try {
        const [row] = await tx
          .insert(resellers)
          .values({
            tenantId: staff.tenantId,
            name: b.name,
            phone,
            email: b.email ?? null,
            accountRef: await this.nextRef(tx, staff.tenantId),
            model: b.model,
            discountPct: b.discountPct,
            creditLimit: b.creditLimit,
            siteIds: b.siteIds,
            notes: b.notes ?? null,
            passwordHash,
            passwordMustChange: true,
          })
          .returning();
        return row;
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('RESELLER_PHONE_TAKEN', 'A reseller with this phone already exists');
        throw err;
      }
    });
    await this.sendWelcome(r, temporaryPassword);
    return { ...(await this.get(r.id)), temporaryPassword };
  }

  private async sendWelcome(r: ResellerRow, password: string) {
    const [t] = await this.db.withTenant(r.tenantId, (tx) => tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, r.tenantId)));
    const url = env.TENANT_BASE_DOMAIN && env.TENANT_BASE_DOMAIN !== 'localhost' ? `https://${t.slug}.${env.TENANT_BASE_DOMAIN}/reseller` : `${env.PUBLIC_APP_URL.replace(/\/$/, '')}/reseller`;
    const message = `${t.name}: you can now sell Wi-Fi vouchers. Sign in at ${url} with ${r.phone} and password ${password} (change it after signing in). Top up via Paybill account ${displayRef(r.accountRef)}.`;
    await this.messaging
      .queueSms(r.phone, message, { tenantId: r.tenantId, messageClass: 'lifecycle', relatedType: 'reseller', relatedId: r.id, jobId: `reseller-welcome:${r.id}:${Date.now()}` })
      .catch((err: unknown) => this.logger.warn({ err }, 'Reseller welcome SMS not queued'));
  }

  async resetPassword(id: string) {
    const temporaryPassword = randomChars(TEMP_PASSWORD_ALPHABET, 10);
    const passwordHash = await hashPassword(temporaryPassword);
    const r = await this.db.tx(async (tx) => {
      const [row] = await tx
        .update(resellers)
        .set({ passwordHash, passwordMustChange: true, failedLoginCount: 0, lockedUntil: null })
        .where(eq(resellers.id, id))
        .returning();
      if (!row) throw notFound('Reseller', 'RESELLER_NOT_FOUND');
      return row;
    });
    await this.sessions.revokeAllFor('reseller', r.id, 'password_reset');
    await this.sendWelcome(r, temporaryPassword);
    return { temporaryPassword };
  }

  async update(id: string, raw: z.input<typeof resellerPatchSchema>) {
    const b = resellerPatchSchema.parse(raw);
    const r = await this.db.tx(async (tx) => {
      if (b.siteIds) await this.assertSites(tx, b.siteIds);
      const set: Partial<typeof resellers.$inferInsert> = { ...b, email: b.email ?? undefined };
      if (b.phone !== undefined) {
        const phone = normalizeKePhone(b.phone);
        if (!phone) throw badRequest('PHONE_INVALID', 'Enter a valid Kenyan mobile number');
        set.phone = phone;
      }
      try {
        const [row] = await tx.update(resellers).set(set).where(eq(resellers.id, id)).returning();
        if (!row) throw notFound('Reseller', 'RESELLER_NOT_FOUND');
        return row;
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('RESELLER_PHONE_TAKEN', 'A reseller with this phone already exists');
        throw err;
      }
    });
    if (b.status === 'suspended') await this.sessions.revokeAllFor('reseller', r.id, 'suspended');
    return this.get(id);
  }

  /** Cash at the counter, a payout, or a correction. Idempotent per key. */
  async postEntry(staff: Staffish, id: string, b: { kind: 'topup' | 'payout' | 'adjustment'; amount: number; note?: string; idempotencyKey: string }) {
    if (b.kind !== 'adjustment' && b.amount <= 0) throw badRequest('AMOUNT_INVALID', 'Enter an amount above zero');
    if (b.amount === 0) throw badRequest('AMOUNT_INVALID', 'Enter a non-zero amount');
    const actor: LedgerActor = { type: 'staff', id: staff.id };
    return this.db.tx(async (tx) => {
      const r = await this.wallet.lock(tx, id);
      const key = `staff:${b.kind}:${b.idempotencyKey}`;
      if (b.kind === 'payout') {
        // Paying out more than they hold would hand over money they owe.
        const balance = await this.wallet.balance(tx, r.id);
        if (b.amount > balance) throw badRequest('PAYOUT_EXCEEDS_BALANCE', `The wallet holds KES ${balance.toLocaleString('en-KE')}`);
        await this.wallet.post(tx, r, { amount: -b.amount, kind: 'payout', note: b.note ?? 'Payout', idempotencyKey: key }, actor);
      } else {
        await this.wallet.post(tx, r, { amount: b.amount, kind: b.kind, note: b.note ?? (b.kind === 'topup' ? 'Cash top-up' : 'Adjustment'), idempotencyKey: key }, actor);
      }
      return { balance: await this.wallet.balance(tx, r.id) };
    });
  }

  async setPrices(id: string, prices: { planId: string; price: number | null }[]) {
    return this.db.tx(async (tx) => {
      const r = await this.wallet.lock(tx, id);
      for (const p of prices) {
        if (p.price === null) {
          await tx.delete(resellerPrices).where(and(eq(resellerPrices.resellerId, r.id), eq(resellerPrices.planId, p.planId)));
          continue;
        }
        const [plan] = await tx.select({ id: plans.id }).from(plans).where(eq(plans.id, p.planId));
        if (!plan) throw notFound('Package', 'PLAN_NOT_FOUND');
        await tx
          .insert(resellerPrices)
          .values({ tenantId: r.tenantId, resellerId: r.id, planId: p.planId, price: p.price })
          .onConflictDoUpdate({ target: [resellerPrices.resellerId, resellerPrices.planId], set: { price: p.price } });
      }
      return this.catalogFor(tx, r);
    });
  }

  /**
   * Staff hand stock to a reseller: a wholesale reseller pays for it from the wallet (same as
   * buying it themselves); a commission reseller gets it on consignment.
   */
  async assignBatch(staff: Staffish, resellerId: string, input: BatchInput, idempotencyKey: string) {
    return this.db.tx(async (tx) => {
      const r = await this.wallet.lock(tx, resellerId);
      const plan = await this.vouchers.voucherPlan(tx, input.planId);
      const key = `assign:${staff.id}:${idempotencyKey}`;
      const prior = await this.vouchers.batchByKey(tx, key);
      if (prior) return { batchId: prior.id };
      const unit = r.model === 'wholesale' ? await this.wallet.unitPrice(tx, r, plan) : null;
      const batch = await this.vouchers.createBatch(tx, staff.tenantId, input, { type: 'staff', id: staff.id }, { resellerId: r.id, wholesalePrice: unit, clientKey: key });
      if (unit) {
        await this.wallet.spend(tx, r, { amount: unit * batch.quantity, kind: 'batch_purchase', batchId: batch.id, note: `${batch.quantity} × ${plan.name}`, idempotencyKey: key }, { type: 'staff', id: staff.id });
      }
      return { batchId: batch.id };
    });
  }

  async list() {
    return this.db.tx(async (tx) => {
      const rows = await tx.select().from(resellers).orderBy(asc(resellers.name));
      const facts = await this.facts(tx, rows.map((r) => r.id));
      return rows.map((r) => this.toDto(r, facts.get(r.id)));
    });
  }

  async get(id: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(resellers).where(eq(resellers.id, id));
      if (!r) throw notFound('Reseller', 'RESELLER_NOT_FOUND');
      const facts = await this.facts(tx, [r.id]);
      return { ...this.toDto(r, facts.get(r.id)), catalog: await this.catalogFor(tx, r) };
    });
  }

  async ledger(resellerId: string, limit = 50) {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select()
        .from(resellerWalletLedger)
        .where(eq(resellerWalletLedger.resellerId, resellerId))
        .orderBy(desc(resellerWalletLedger.createdAt))
        .limit(Math.min(limit, 200));
      return rows.map((e) => ({ id: e.id, amount: e.amount, kind: e.kind, note: e.note, batchId: e.batchId, createdAt: e.createdAt.toISOString() }));
    });
  }

  /** Per reseller: balance, stock, sales (30 days), unredeemed liability, wrong-site redemptions. */
  private async facts(tx: Tx, ids: string[]) {
    const out = new Map<string, { balance: number; stock: number; sold30d: number; redeemed30d: number; liability: number; wrongSite: number }>();
    if (!ids.length) return out;
    for (const id of ids) out.set(id, { balance: 0, stock: 0, sold30d: 0, redeemed30d: 0, liability: 0, wrongSite: 0 });
    const since = new Date(Date.now() - 30 * 86_400_000);
    const bal = await tx
      .select({ id: resellerWalletLedger.resellerId, total: sql<string>`sum(${resellerWalletLedger.amount})` })
      .from(resellerWalletLedger)
      .where(inArray(resellerWalletLedger.resellerId, ids))
      .groupBy(resellerWalletLedger.resellerId);
    for (const b of bal) out.get(b.id)!.balance = Number(b.total);
    const stock = await tx
      .select({
        id: accessVouchers.resellerId,
        stock: sql<number>`count(*) filter (where ${accessVouchers.status} = 'unused')::int`,
        sold30d: sql<number>`count(*) filter (where ${accessVouchers.soldAt} >= ${since})::int`,
        redeemed30d: sql<number>`count(*) filter (where ${accessVouchers.firstUsedAt} >= ${since})::int`,
        // Paid for but not yet used: the ISP still owes this service.
        liability: sql<number>`coalesce(sum(${accessVoucherBatches.wholesalePrice}) filter (where ${accessVouchers.status} in ('unused', 'sold')), 0)::int`,
        wrongSite: sql<number>`count(*) filter (where ${accessVouchers.redeemedNasId} is not null and cardinality(${resellers.siteIds}) > 0 and not (${nasDevices.siteId} = any(${resellers.siteIds})))::int`,
      })
      .from(accessVouchers)
      .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
      .innerJoin(resellers, eq(resellers.id, accessVouchers.resellerId))
      .leftJoin(nasDevices, eq(nasDevices.id, accessVouchers.redeemedNasId))
      .where(inArray(accessVouchers.resellerId, ids))
      .groupBy(accessVouchers.resellerId);
    for (const s of stock) if (s.id) Object.assign(out.get(s.id)!, { stock: s.stock, sold30d: s.sold30d, redeemed30d: s.redeemed30d, liability: s.liability, wrongSite: s.wrongSite });
    return out;
  }

  private toDto(r: ResellerRow, f?: { balance: number; stock: number; sold30d: number; redeemed30d: number; liability: number; wrongSite: number }) {
    return {
      id: r.id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      accountRef: displayRef(r.accountRef),
      model: r.model,
      discountPct: r.discountPct,
      creditLimit: r.creditLimit,
      siteIds: r.siteIds,
      status: r.status,
      notes: r.notes,
      lastLoginAt: r.lastLoginAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      balance: f?.balance ?? 0,
      stock: f?.stock ?? 0,
      sold30d: f?.sold30d ?? 0,
      redeemed30d: f?.redeemed30d ?? 0,
      liability: f?.liability ?? 0,
      wrongSiteRedemptions: f?.wrongSite ?? 0,
    };
  }

  /** ISP overview: totals and the leaderboard. Liability = unused paid stock + money held in wallets. */
  async report() {
    return this.db.tx(async (tx) => {
      const all = await tx.select().from(resellers);
      const facts = await this.facts(tx, all.map((r) => r.id));
      const rows = all.map((r) => this.toDto(r, facts.get(r.id)));
      const sum = (f: (x: (typeof rows)[number]) => number) => rows.reduce((a, x) => a + f(x), 0);
      const since = new Date(Date.now() - 30 * 86_400_000);
      const bySite = await tx
        .select({ siteId: nasDevices.siteId, siteName: sites.name, redeemed: count() })
        .from(accessVouchers)
        .innerJoin(nasDevices, eq(nasDevices.id, accessVouchers.redeemedNasId))
        .leftJoin(sites, eq(sites.id, nasDevices.siteId))
        .where(and(isNotNull(accessVouchers.resellerId), gte(accessVouchers.firstUsedAt, since)))
        .groupBy(nasDevices.siteId, sites.name)
        .orderBy(desc(count()));
      return {
        totals: {
          resellers: rows.length,
          active: rows.filter((r) => r.status === 'active').length,
          stock: sum((r) => r.stock),
          sold30d: sum((r) => r.sold30d),
          voucherLiability: sum((r) => r.liability),
          walletsHeld: sum((r) => Math.max(0, r.balance)),
          owedByResellers: sum((r) => Math.max(0, -r.balance)),
          wrongSiteRedemptions: sum((r) => r.wrongSiteRedemptions),
        },
        leaderboard: [...rows].sort((a, b) => b.sold30d + b.redeemed30d - (a.sold30d + a.redeemed30d)).slice(0, 10),
        bySite: bySite.map((s) => ({ siteId: s.siteId, siteName: s.siteName ?? 'No site', redeemed: Number(s.redeemed) })),
      };
    });
  }

  /** Packages this reseller can sell, with what each costs them. */
  async catalogFor(tx: Tx, r: ResellerRow) {
    const rows = await tx
      .select()
      .from(plans)
      .where(and(eq(plans.kind, 'hotspot'), eq(plans.isActive, true), sql`${plans.deletedAt} is null`, sql`'reseller' = any(${plans.visibleOn})`))
      .orderBy(asc(plans.price));
    const out = [];
    for (const p of rows) {
      const unit = await this.wallet.unitPrice(tx, r, p);
      out.push({ planId: p.id, name: p.name, price: p.price, unitPrice: unit, validityUnit: p.validityUnit, validityValue: p.validityValue, speedMbps: p.speedMbps, dataCapMb: p.dataCapMb, deviceLimit: p.deviceLimit });
    }
    return out;
  }

  // ------------------------------------------------------------------ C2B top-ups

  /**
   * A paybill payment whose account is a reseller's R-xxxx: credit their wallet. Called by the
   * C2B confirmation handler inside its transaction; returns false when the ref is no reseller.
   */
  async creditFromC2B(tx: Tx, p: { tenantId: string; ref: string; amount: number; cents: number; receipt: string; collectionAccountId: string; phone: string | null; payerName: string | null; paidAt: Date; raw: Record<string, unknown> }): Promise<boolean> {
    const ref = p.ref.replace(/-/g, '');
    if (!/^R\d{4,}$/.test(ref)) return false;
    const [r] = await tx.select().from(resellers).where(eq(resellers.accountRef, ref)).for('update');
    if (!r) return false;
    const [pay] = await tx
      .insert(payments)
      .values({
        tenantId: p.tenantId,
        customerId: null,
        resellerId: r.id,
        collectionAccountId: p.collectionAccountId,
        provider: 'mpesa',
        method: 'c2b',
        status: 'success',
        amount: p.amount,
        amountReceived: p.amount,
        amountReceivedCents: p.cents,
        providerReceipt: p.receipt,
        phone: p.phone,
        payerName: p.payerName,
        accountReference: p.ref.slice(0, 40),
        description: `Reseller wallet top-up (${r.name})`,
        paidAt: p.paidAt,
        creditedAt: new Date(),
        submittedByType: 'system',
        raw: p.raw,
      })
      .onConflictDoNothing()
      .returning();
    if (!pay) return true; // the same receipt was already handled
    await this.wallet.post(tx, r, { amount: p.amount, kind: 'topup', paymentId: pay.id, note: `M-Pesa ${p.receipt}` }, { type: 'system', id: null });
    const balance = await this.wallet.balance(tx, r.id);
    await this.messaging
      .queueSms(r.phone, `Wallet topped up with KES ${p.amount.toLocaleString('en-KE')} (M-Pesa ${p.receipt}). Balance: KES ${balance.toLocaleString('en-KE')}.`, {
        tenantId: p.tenantId,
        messageClass: 'lifecycle',
        relatedType: 'reseller',
        relatedId: r.id,
        jobId: `reseller-topup:${pay.id}`,
      })
      .catch((err: unknown) => this.logger.warn({ err }, 'Top-up SMS not queued'));
    return true;
  }

  // ------------------------------------------------------------------ reseller side

  async login(tenant: PublicTenant, phoneRaw: string, password: string): Promise<IssuedSession> {
    if (tenant.status === 'suspended' || tenant.status === 'purge_scheduled' || tenant.status === 'cancelled') {
      throw forbidden('This provider has paused service.', 'TENANT_SUSPENDED');
    }
    const phone = normalizeKePhone(phoneRaw);
    const r = phone ? await this.db.withTenant(tenant.id, async (tx) => (await tx.select().from(resellers).where(eq(resellers.phone, phone)))[0]) : undefined;
    if (r?.lockedUntil && r.lockedUntil > new Date()) {
      throw tooMany('Account temporarily locked after failed attempts', Math.ceil((r.lockedUntil.getTime() - Date.now()) / 1000));
    }
    const ok = await verifyPassword(r?.passwordHash, password);
    if (!r || !ok) {
      if (r) {
        // Counted in the database: guesses sent at the same moment must each count.
        const [after] = await this.db.withTenant(tenant.id, (tx) =>
          tx
            .update(resellers)
            .set({
              failedLoginCount: sql`${resellers.failedLoginCount} + 1`,
              lockedUntil: sql`case when ${resellers.failedLoginCount} + 1 >= ${LOCK_AFTER_FAILURES} then now() + make_interval(mins => ${LOCK_MINUTES}) end`,
            })
            .where(eq(resellers.id, r.id))
            .returning({ failures: resellers.failedLoginCount }),
        );
        const failures = after?.failures ?? r.failedLoginCount + 1;
        const locked = failures >= LOCK_AFTER_FAILURES;
        await this.audit.record({ action: locked ? 'security.account_locked' : 'security.login_failed', targetType: 'reseller', targetId: r.id, tenantId: tenant.id, scope: 'tenant', metadata: { failures } });
      } else {
        await this.audit.record({ action: 'security.login_failed', targetType: 'reseller', tenantId: tenant.id, scope: 'tenant', metadata: { unknownUser: true } });
      }
      throw unauthorized('Incorrect phone or password', 'INVALID_CREDENTIALS');
    }
    if (r.status !== 'active') throw forbidden('Your reseller account is paused. Contact your provider.', 'ACCOUNT_SUSPENDED');
    await this.db.withTenant(tenant.id, (tx) => tx.update(resellers).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(resellers.id, r.id)));
    return this.sessions.issue('reseller', r.id, tenant.id);
  }

  async changePassword(tenantId: string, id: string, current: string, next: string, sessionId: string) {
    const [r] = await this.db.withTenant(tenantId, (tx) => tx.select().from(resellers).where(eq(resellers.id, id)));
    if (!(await verifyPassword(r?.passwordHash, current))) throw badRequest('INVALID_CREDENTIALS', 'Current password is incorrect');
    if (current === next) throw badRequest('PASSWORD_REUSED', 'Choose a new password');
    const passwordHash = await hashPassword(next);
    await this.db.withTenant(tenantId, (tx) => tx.update(resellers).set({ passwordHash, passwordMustChange: false }).where(eq(resellers.id, id)));
    await this.sessions.revokeOthers('reseller', id, sessionId, 'password_changed');
  }

  async me(tenantId: string, id: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx.select().from(resellers).where(eq(resellers.id, id));
      if (!r) throw notFound('Reseller', 'RESELLER_NOT_FOUND');
      const facts = (await this.facts(tx, [r.id])).get(r.id);
      const stockByPlan = await tx
        .select({ planId: accessVoucherBatches.planId, planName: plans.name, stock: count() })
        .from(accessVouchers)
        .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
        .innerJoin(plans, eq(plans.id, accessVoucherBatches.planId))
        .where(and(eq(accessVouchers.resellerId, r.id), eq(accessVouchers.status, 'unused'), eq(accessVoucherBatches.status, 'active')))
        .groupBy(accessVoucherBatches.planId, plans.name);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const [{ soldToday }] = await tx
        .select({ soldToday: count() })
        .from(accessVouchers)
        .where(and(eq(accessVouchers.resellerId, r.id), gte(accessVouchers.soldAt, today)));
      return {
        profile: { ...this.toDto(r, facts), passwordMustChange: r.passwordMustChange },
        catalog: await this.catalogFor(tx, r),
        stockByPlan: stockByPlan.map((s) => ({ ...s, stock: Number(s.stock) })),
        soldToday: Number(soldToday),
      };
    });
  }

  /** Model A: buy a batch at wholesale from the wallet. Idempotent per key. */
  async buy(tenantId: string, resellerId: string, raw: z.input<typeof resellerBuySchema>) {
    const b = resellerBuySchema.parse(raw);
    return this.db.withTenant(tenantId, async (tx) => {
      const r = await this.wallet.lock(tx, resellerId);
      if (r.status !== 'active') throw forbidden('Your reseller account is paused. Contact your provider.', 'RESELLER_SUSPENDED');
      if (r.model !== 'wholesale') throw forbidden('Your provider issues your stock. Sell by SMS or ask them for cards.', 'CONSIGNMENT_RESELLER');
      const key = `buy:${r.id}:${b.idempotencyKey}`;
      const prior = await this.vouchers.batchByKey(tx, key);
      if (prior) return { batchId: prior.id, balance: await this.wallet.balance(tx, r.id) };
      const catalog = await this.catalogFor(tx, r);
      const item = catalog.find((c) => c.planId === b.planId);
      if (!item) throw forbidden('This package is not available to resellers.', 'PACKAGE_NOT_AVAILABLE');
      const batch = await this.vouchers.createBatch(
        tx,
        tenantId,
        { name: b.name ?? `${b.quantity} × ${item.name}`, planId: b.planId, quantity: b.quantity, faceValue: b.faceValue },
        { type: 'reseller', id: r.id },
        { resellerId: r.id, wholesalePrice: item.unitPrice, clientKey: key },
      );
      if (item.unitPrice > 0) {
        await this.wallet.spend(tx, r, { amount: item.unitPrice * b.quantity, kind: 'batch_purchase', batchId: batch.id, note: `${b.quantity} × ${item.name}`, idempotencyKey: key }, { type: 'reseller', id: r.id });
      }
      return { batchId: batch.id, balance: await this.wallet.balance(tx, r.id) };
    });
  }

  async sales(tenantId: string, resellerId: string, opts: { before?: string; limit?: number }) {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx
        .select({ v: accessVouchers, planName: plans.name })
        .from(accessVouchers)
        .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
        .innerJoin(plans, eq(plans.id, accessVoucherBatches.planId))
        .where(and(eq(accessVouchers.resellerId, resellerId), isNotNull(accessVouchers.soldAt), opts.before ? lt(accessVouchers.soldAt, new Date(opts.before)) : undefined))
        .orderBy(desc(accessVouchers.soldAt))
        .limit(Math.min(opts.limit ?? 30, 100));
      return rows.map((r) => ({ ...toVoucherDto(r.v), planName: r.planName }));
    });
  }

  async resellerRow(tenantId: string, id: string): Promise<ResellerRow> {
    const [r] = await this.db.withTenant(tenantId, (tx) => tx.select().from(resellers).where(eq(resellers.id, id)));
    if (!r) throw notFound('Reseller', 'RESELLER_NOT_FOUND');
    return r;
  }
}

export { maskPhone };
