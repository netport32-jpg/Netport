import { Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  accessVoucherAttempts,
  accessVoucherBatches,
  accessVouchers,
  nasDevices,
  plans,
  radiusSessions,
  resellers,
  serviceAccounts,
  sites,
  tenantBranding,
  tenants,
  tenantSettings,
  type AccessVoucherStatus,
} from '../database/schema';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { badRequest, conflict, forbidden, notFound, tooMany, unprocessable } from '../common/errors';
import { normalizeKePhone } from '../common/zod.pipe';
import { addValidity } from '../billing/period';
import { validityOf } from '../billing/billing.service';
import { decide, type Decision } from '../radius/radius-policy';
import { MessagingService } from '../messaging/messaging.service';
import { DeviceSessionsService } from '../hotspot/device-sessions.service';
import { ResellerWalletService, type LedgerActor, type ResellerRow } from './reseller-wallet.service';
import {
  checkVoucher,
  codeStyleSchema,
  formatCode,
  generateCode,
  generatePin,
  looksLikeVoucher,
  normalizeVoucherInput,
  voucherHash,
  type VoucherCheck,
} from './voucher-codes';

type BatchRow = typeof accessVoucherBatches.$inferSelect;
type VoucherRow = typeof accessVouchers.$inferSelect;
type PlanRow = typeof plans.$inferSelect;

export const DEFAULT_CODE_STYLE = { charset: 'mixed' as const, length: 8, prefix: '' };
/** Lockout: this many wrong codes from one device (or IP) inside the window. */
export const VOUCHER_MAX_FAILURES = 8;
/** …or from anyone on one router: a guessing run from many spoofed MACs stalls too. */
export const VOUCHER_MAX_FAILURES_PER_NAS = 40;
export const VOUCHER_FAILURE_WINDOW_MIN = 15;
const INSERT_CHUNK = 500;

export const batchInputSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    notes: z.string().trim().max(500).optional(),
    planId: z.uuid(),
    quantity: z.number().int().min(1).max(10_000),
    codeStyle: codeStyleSchema.optional(),
    mode: z.enum(['single', 'user_pin']).default('single'),
    validity: z.enum(['first_use', 'fixed_window', 'use_by']).default('first_use'),
    windowStart: z.coerce.date().optional(),
    windowEnd: z.coerce.date().optional(),
    useBy: z.iso.date().optional(),
    deviceLimit: z.number().int().min(1).max(10).optional(),
    nasIds: z.array(z.uuid()).max(100).default([]),
    siteIds: z.array(z.uuid()).max(100).default([]),
    faceValue: z.number().int().min(0).max(1_000_000).optional(),
    resellerId: z.uuid().optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.validity === 'fixed_window') {
      if (!b.windowStart || !b.windowEnd) ctx.addIssue({ code: 'custom', path: ['windowEnd'], message: 'A fixed window needs a start and an end' });
      else if (b.windowEnd <= b.windowStart) ctx.addIssue({ code: 'custom', path: ['windowEnd'], message: 'The window must end after it starts' });
      else if (b.windowEnd <= new Date()) ctx.addIssue({ code: 'custom', path: ['windowEnd'], message: 'The window has already ended' });
    }
    if (b.validity === 'use_by' && !b.useBy) ctx.addIssue({ code: 'custom', path: ['useBy'], message: 'Pick the last day the vouchers can be used' });
  });
export type BatchInput = z.input<typeof batchInputSchema>;
type BatchParsed = z.output<typeof batchInputSchema>;

/** The voucher a RADIUS login or portal redemption is about, with what is needed to decide. */
export interface VoucherContext {
  voucher: VoucherRow;
  batch: BatchRow;
  plan: PlanRow;
  timezone: string;
}

export type VoucherActor = LedgerActor & { type: 'staff' | 'reseller' };

const STATUSES: AccessVoucherStatus[] = ['unused', 'sold', 'active', 'expired', 'void'];

/**
 * Wi-Fi access vouchers (MASTER_PLAN §5.5, §30.2): generate, print, sell, void, and redeem
 * them on the router (RADIUS) or the captive portal. Codes are looked up by keyed hash; the
 * encrypted copy exists for reprint, export and sell-by-SMS, and is only decrypted for
 * staff with access_codes.manage or the reseller who owns the stock.
 */
@Injectable()
export class AccessVouchersService {
  private readonly logger = new Logger(AccessVouchersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly wallet: ResellerWalletService,
    private readonly messaging: MessagingService,
    private readonly deviceSessions: DeviceSessionsService,
  ) {}

  // ------------------------------------------------------------------ creating stock

  /** Plans vouchers can be made for: hotspot packages that are on sale. */
  async voucherPlan(tx: Tx, planId: string): Promise<PlanRow> {
    const [plan] = await tx.select().from(plans).where(and(eq(plans.id, planId), isNull(plans.deletedAt)));
    if (!plan) throw notFound('Package', 'PLAN_NOT_FOUND');
    if (plan.kind !== 'hotspot') throw unprocessable('NOT_HOTSPOT_PLAN', 'Vouchers work with Wi-Fi hotspot packages only.');
    if (!plan.isActive) throw unprocessable('PLAN_INACTIVE', 'This package is not on sale.');
    return plan;
  }

  private async assertTargets(tx: Tx, b: Pick<BatchParsed, 'nasIds' | 'siteIds'>) {
    if (b.nasIds.length) {
      const found = await tx.select({ id: nasDevices.id }).from(nasDevices).where(inArray(nasDevices.id, b.nasIds));
      if (found.length !== new Set(b.nasIds).size) throw badRequest('NAS_NOT_FOUND', 'One of the routers does not exist');
    }
    if (b.siteIds.length) {
      const found = await tx.select({ id: sites.id }).from(sites).where(inArray(sites.id, b.siteIds));
      if (found.length !== new Set(b.siteIds).size) throw badRequest('SITE_NOT_FOUND', 'One of the sites does not exist');
    }
  }

  /**
   * Creates a batch and its codes in the caller's transaction. Money (a reseller's wholesale
   * purchase) is the caller's business; this only makes stock.
   */
  async createBatch(
    tx: Tx,
    tenantId: string,
    raw: BatchInput,
    actor: VoucherActor,
    extra: { resellerId?: string | null; wholesalePrice?: number | null; clientKey?: string | null } = {},
  ): Promise<BatchRow> {
    const b = batchInputSchema.parse(raw);
    await this.voucherPlan(tx, b.planId);
    await this.assertTargets(tx, b);
    const [batch] = await tx
      .insert(accessVoucherBatches)
      .values({
        tenantId,
        name: b.name,
        notes: b.notes ?? null,
        planId: b.planId,
        quantity: b.quantity,
        codeStyle: b.codeStyle ?? DEFAULT_CODE_STYLE,
        mode: b.mode,
        validity: b.validity,
        windowStart: b.validity === 'fixed_window' ? b.windowStart! : null,
        windowEnd: b.validity === 'fixed_window' ? b.windowEnd! : null,
        useBy: b.validity === 'use_by' ? b.useBy! : null,
        deviceLimit: b.deviceLimit ?? null,
        nasIds: b.nasIds,
        siteIds: b.siteIds,
        faceValue: b.faceValue ?? null,
        resellerId: extra.resellerId ?? null,
        wholesalePrice: extra.wholesalePrice ?? null,
        clientKey: extra.clientKey ?? null,
        createdByType: actor.type,
        createdById: actor.id,
      })
      .returning();
    await this.fill(tx, batch);
    return batch;
  }

  /**
   * Inserts the batch's codes in chunks. A code that already exists in this ISP (or equals an
   * account username, which would shadow it) is regenerated before insert, so serials stay
   * contiguous; the unique index is the last word if two batches race.
   */
  private async fill(tx: Tx, batch: BatchRow) {
    const style = batch.codeStyle;
    for (let serial = 1; serial <= batch.quantity; ) {
      const want = Math.min(INSERT_CHUNK, batch.quantity - serial + 1);
      const codes = new Set<string>();
      for (let round = 0; codes.size < want; round++) {
        if (round > 20) throw unprocessable('CODE_SPACE_EXHAUSTED', 'Not enough unused codes in this style. Use longer codes or another prefix.');
        const fresh: string[] = [];
        while (codes.size + fresh.length < want) {
          const c = generateCode(style);
          if (!codes.has(c) && !fresh.includes(c)) fresh.push(c);
        }
        const taken = new Set<string>();
        const hashes = fresh.map((c) => voucherHash(batch.tenantId, c));
        const byHash = await tx.select({ h: accessVouchers.codeHash }).from(accessVouchers).where(inArray(accessVouchers.codeHash, hashes));
        const hit = new Set(byHash.map((r) => r.h));
        fresh.forEach((c, i) => hit.has(hashes[i]) && taken.add(c));
        const users = await tx
          .select({ u: sql<string>`upper(${serviceAccounts.username})` })
          .from(serviceAccounts)
          .where(inArray(sql`upper(${serviceAccounts.username})`, fresh));
        for (const r of users) taken.add(r.u);
        for (const c of fresh) if (!taken.has(c)) codes.add(c);
      }
      await tx.insert(accessVouchers).values(
        [...codes].map((code, i) => ({
          tenantId: batch.tenantId,
          batchId: batch.id,
          serial: serial + i,
          codeHash: voucherHash(batch.tenantId, code),
          codeEnc: encryptSecret(code, batch.tenantId),
          codeLast3: code.slice(-3),
          pinEnc: batch.mode === 'user_pin' ? encryptSecret(generatePin(), batch.tenantId) : null,
          resellerId: batch.resellerId,
        })),
      );
      serial += want;
    }
  }

  // ------------------------------------------------------------------ reading

  private batchQuery(tx: Tx) {
    const n = (s: AccessVoucherStatus) => sql<number>`count(${accessVouchers.id}) filter (where ${accessVouchers.status} = ${s})::int`;
    return tx
      .select({
        b: accessVoucherBatches,
        planName: plans.name,
        planPrice: plans.price,
        resellerName: resellers.name,
        unused: n('unused'),
        sold: n('sold'),
        active: n('active'),
        expired: n('expired'),
        void: n('void'),
      })
      .from(accessVoucherBatches)
      .innerJoin(plans, eq(plans.id, accessVoucherBatches.planId))
      .leftJoin(resellers, eq(resellers.id, accessVoucherBatches.resellerId))
      .leftJoin(accessVouchers, eq(accessVouchers.batchId, accessVoucherBatches.id))
      .groupBy(accessVoucherBatches.id, plans.id, resellers.id);
  }

  /** The batch an earlier request with this key made (idempotent create / buy / assign). */
  async batchByKey(tx: Tx, clientKey: string): Promise<BatchRow | null> {
    const [b] = await tx.select().from(accessVoucherBatches).where(eq(accessVoucherBatches.clientKey, clientKey));
    return b ?? null;
  }

  async listBatches(f: { resellerId?: string; status?: 'active' | 'void'; limit?: number; before?: string }) {
    return this.db.tx(async (tx) => {
      const rows = await this.batchQuery(tx)
        .where(
          and(
            f.resellerId ? eq(accessVoucherBatches.resellerId, f.resellerId) : undefined,
            f.status ? eq(accessVoucherBatches.status, f.status) : undefined,
            f.before ? lt(accessVoucherBatches.createdAt, new Date(f.before)) : undefined,
          ),
        )
        .orderBy(desc(accessVoucherBatches.createdAt))
        .limit(Math.min(f.limit ?? 50, 200));
      return rows.map(toBatchDto);
    });
  }

  async batch(id: string, scope: { resellerId?: string } = {}) {
    return this.db.tx(async (tx) => {
      const [row] = await this.batchQuery(tx).where(and(eq(accessVoucherBatches.id, id), scope.resellerId ? eq(accessVoucherBatches.resellerId, scope.resellerId) : undefined));
      if (!row) throw notFound('Voucher batch', 'BATCH_NOT_FOUND');
      return toBatchDto(row);
    });
  }

  /**
   * The codes themselves, for printing / CSV. `markPrinted` stamps the batch so the studio can
   * show what has gone out. Scope a reseller to their own stock.
   */
  async codes(id: string, opts: { markPrinted?: boolean; resellerId?: string; statuses?: AccessVoucherStatus[] } = {}) {
    return this.db.tx(async (tx) => {
      const [batch] = await tx
        .select()
        .from(accessVoucherBatches)
        .where(and(eq(accessVoucherBatches.id, id), opts.resellerId ? eq(accessVoucherBatches.resellerId, opts.resellerId) : undefined));
      if (!batch) throw notFound('Voucher batch', 'BATCH_NOT_FOUND');
      const rows = await tx
        .select({ id: accessVouchers.id, serial: accessVouchers.serial, codeEnc: accessVouchers.codeEnc, pinEnc: accessVouchers.pinEnc, status: accessVouchers.status, expiresAt: accessVouchers.expiresAt })
        .from(accessVouchers)
        .where(and(eq(accessVouchers.batchId, id), opts.statuses?.length ? inArray(accessVouchers.status, opts.statuses) : undefined))
        .orderBy(asc(accessVouchers.serial));
      if (opts.markPrinted && !batch.printedAt) await tx.update(accessVoucherBatches).set({ printedAt: new Date() }).where(eq(accessVoucherBatches.id, id));
      const prefix = batch.codeStyle.prefix;
      return {
        batchId: batch.id,
        codes: rows.map((r) => {
          const code = decryptSecret(r.codeEnc, batch.tenantId);
          return {
            id: r.id,
            serial: r.serial,
            code,
            display: formatCode(code, prefix),
            pin: r.pinEnc ? decryptSecret(r.pinEnc, batch.tenantId) : null,
            status: r.status,
            expiresAt: r.expiresAt?.toISOString() ?? null,
          };
        }),
      };
    });
  }

  /** Support: "what happened to this voucher?" Staff type the code; nothing leaks if it is wrong. */
  async lookup(tenantId: string, raw: string) {
    const code = normalizeVoucherInput(raw);
    if (!looksLikeVoucher(code)) throw notFound('Voucher', 'VOUCHER_NOT_FOUND');
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .select({ v: accessVouchers, batchName: accessVoucherBatches.name, planName: plans.name, resellerName: resellers.name, nasName: nasDevices.name })
        .from(accessVouchers)
        .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
        .innerJoin(plans, eq(plans.id, accessVoucherBatches.planId))
        .leftJoin(resellers, eq(resellers.id, accessVouchers.resellerId))
        .leftJoin(nasDevices, eq(nasDevices.id, accessVouchers.redeemedNasId))
        .where(eq(accessVouchers.codeHash, voucherHash(tenantId, code)));
      if (!row) throw notFound('Voucher', 'VOUCHER_NOT_FOUND');
      return {
        ...toVoucherDto(row.v),
        batchName: row.batchName,
        planName: row.planName,
        resellerName: row.resellerName,
        redeemedAt: row.nasName,
        devices: row.v.boundMacs.length,
      };
    });
  }

  /** Stock and money at a glance (studio header, ISP dashboard). */
  async stats() {
    return this.db.tx(async (tx) => {
      const byStatus = await tx
        .select({ status: accessVouchers.status, n: count(), faceValue: sql<string>`coalesce(sum(coalesce(${accessVoucherBatches.faceValue}, ${plans.price})), 0)` })
        .from(accessVouchers)
        .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
        .innerJoin(plans, eq(plans.id, accessVoucherBatches.planId))
        .groupBy(accessVouchers.status);
      const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<AccessVoucherStatus, number>;
      let unusedValue = 0;
      for (const r of byStatus) {
        counts[r.status] = Number(r.n);
        if (r.status === 'unused' || r.status === 'sold') unusedValue += Number(r.faceValue);
      }
      const since = new Date(Date.now() - 86_400_000);
      const [{ redeemed24h }] = await tx.select({ redeemed24h: count() }).from(accessVouchers).where(gte(accessVouchers.firstUsedAt, since));
      const [{ failed24h }] = await tx.select({ failed24h: count() }).from(accessVoucherAttempts).where(and(eq(accessVoucherAttempts.ok, false), gte(accessVoucherAttempts.createdAt, since)));
      return { counts, unredeemedValue: unusedValue, redeemed24h: Number(redeemed24h), failedAttempts24h: Number(failed24h) };
    });
  }

  // ------------------------------------------------------------------ managing

  /**
   * Lost stock: every unused code in the batch stops working. Sold and running vouchers are
   * someone's paid service and keep working. `refund` returns a reseller's wholesale cost.
   */
  async voidBatch(id: string, opts: { refund?: boolean }, actor: VoucherActor) {
    return this.db.tx(async (tx) => {
      const [batch] = await tx.select().from(accessVoucherBatches).where(eq(accessVoucherBatches.id, id)).for('update');
      if (!batch) throw notFound('Voucher batch', 'BATCH_NOT_FOUND');
      const voided = await tx
        .update(accessVouchers)
        .set({ status: 'void', voidedAt: new Date() })
        .where(and(eq(accessVouchers.batchId, id), eq(accessVouchers.status, 'unused')))
        .returning({ id: accessVouchers.id });
      await tx.update(accessVoucherBatches).set({ status: 'void' }).where(eq(accessVoucherBatches.id, id));
      const refunded = await this.refund(tx, batch, voided.length, opts.refund, `void-batch:${id}`, actor);
      return { voided: voided.length, refunded };
    });
  }

  /** One code (lost, stolen, sold by mistake). A running voucher is disconnected. */
  async voidCode(voucherId: string, opts: { refund?: boolean }, actor: VoucherActor, scope: { resellerId?: string } = {}) {
    const { macs, tenantId, refunded } = await this.db.tx(async (tx) => {
      const [v] = await tx
        .select()
        .from(accessVouchers)
        .where(and(eq(accessVouchers.id, voucherId), scope.resellerId ? eq(accessVouchers.resellerId, scope.resellerId) : undefined))
        .for('update');
      if (!v) throw notFound('Voucher', 'VOUCHER_NOT_FOUND');
      if (v.status === 'void') return { macs: [], tenantId: v.tenantId, refunded: 0 };
      if (v.status === 'expired') throw conflict('VOUCHER_EXPIRED', 'This voucher has already been used up.');
      // A reseller may only void what has not been sold; staff decide on the rest.
      if (scope.resellerId && v.status !== 'unused') throw forbidden('Only unsold vouchers can be cancelled. Ask your provider.', 'VOUCHER_SOLD');
      await tx.update(accessVouchers).set({ status: 'void', voidedAt: new Date() }).where(eq(accessVouchers.id, v.id));
      const [batch] = await tx.select().from(accessVoucherBatches).where(eq(accessVoucherBatches.id, v.batchId));
      const refunded = v.status === 'unused' ? await this.refund(tx, batch, 1, opts.refund, `void-code:${v.id}`, actor) : 0;
      return { macs: v.status === 'active' ? v.boundMacs : [], tenantId: v.tenantId, refunded };
    });
    for (const mac of macs) await this.deviceSessions.kick(tenantId, mac);
    return { voided: true, refunded };
  }

  private async refund(tx: Tx, batch: BatchRow, n: number, wanted: boolean | undefined, key: string, actor: VoucherActor): Promise<number> {
    if (!wanted || !n || !batch.resellerId || !batch.wholesalePrice) return 0;
    const r = await this.wallet.lock(tx, batch.resellerId);
    const amount = n * batch.wholesalePrice;
    await this.wallet.post(tx, r, { amount, kind: 'refund', batchId: batch.id, note: `Refund for ${n} cancelled voucher${n === 1 ? '' : 's'} (${batch.name})`, idempotencyKey: key }, actor);
    return amount;
  }

  /** Give unused stock more time (never less). */
  async extendBatch(id: string, b: { useBy?: string; windowEnd?: Date }) {
    return this.db.tx(async (tx) => {
      const [batch] = await tx.select().from(accessVoucherBatches).where(eq(accessVoucherBatches.id, id)).for('update');
      if (!batch) throw notFound('Voucher batch', 'BATCH_NOT_FOUND');
      if (batch.validity === 'use_by') {
        if (!b.useBy) throw badRequest('USE_BY_REQUIRED', 'Pick the new last day');
        if (batch.useBy && b.useBy <= batch.useBy) throw badRequest('NOT_LATER', 'The new date must be later than the current one');
        await tx.update(accessVoucherBatches).set({ useBy: b.useBy }).where(eq(accessVoucherBatches.id, id));
      } else if (batch.validity === 'fixed_window') {
        if (!b.windowEnd) throw badRequest('WINDOW_END_REQUIRED', 'Pick the new end');
        if (batch.windowEnd && b.windowEnd <= batch.windowEnd) throw badRequest('NOT_LATER', 'The new end must be later than the current one');
        await tx.update(accessVoucherBatches).set({ windowEnd: b.windowEnd }).where(eq(accessVoucherBatches.id, id));
        // Running vouchers of a fixed window end with the window.
        await tx.update(accessVouchers).set({ expiresAt: b.windowEnd }).where(and(eq(accessVouchers.batchId, id), eq(accessVouchers.status, 'active')));
      } else {
        throw badRequest('NO_EXPIRY', 'These vouchers start on first use and have no batch expiry to extend');
      }
      // Codes the old date had expired come back.
      await tx
        .update(accessVouchers)
        .set({ status: sql`case when ${accessVouchers.soldAt} is null then 'unused' else 'sold' end` })
        .where(and(eq(accessVouchers.batchId, id), eq(accessVouchers.status, 'expired'), isNull(accessVouchers.firstUsedAt)));
      return { extended: true };
    });
  }

  // ------------------------------------------------------------------ selling

  /**
   * "Sell one now": takes the oldest unused code of the package from the seller's stock (or
   * makes one), marks it sold to `phone` and texts it. Idempotent per `saleKey`: a retry
   * returns the same voucher and sends nothing new.
   */
  async sell(
    tenantId: string,
    input: { planId: string; phone: string; saleKey: string },
    actor: VoucherActor,
    reseller: ResellerRow | null,
  ): Promise<{ voucherId: string; code: string; display: string; pin: string | null; planName: string; charged: number; balance: number | null }> {
    const phone = normalizeKePhone(input.phone);
    if (!phone) throw badRequest('PHONE_INVALID', 'Enter a valid Kenyan mobile number');
    const saleKey = `${actor.type}:${actor.id}:${input.saleKey}`;

    const result = await this.db.withTenant(tenantId, async (tx) => {
      const r = reseller ? await this.wallet.lock(tx, reseller.id) : null;
      if (r && r.status !== 'active') throw forbidden('Your reseller account is paused. Contact your provider.', 'RESELLER_SUSPENDED');
      const [already] = await tx.select().from(accessVouchers).where(eq(accessVouchers.saleKey, saleKey));
      const plan = await this.voucherPlan(tx, input.planId);
      if (already) return { v: already, plan, charged: 0, fresh: false };

      let [v] = await tx
        .select({ v: accessVouchers })
        .from(accessVouchers)
        .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
        .where(
          and(
            eq(accessVoucherBatches.planId, plan.id),
            eq(accessVoucherBatches.status, 'active'),
            eq(accessVouchers.status, 'unused'),
            r ? eq(accessVouchers.resellerId, r.id) : isNull(accessVouchers.resellerId),
            // Stock that has already lapsed is not sold.
            or(isNull(accessVoucherBatches.windowEnd), gte(accessVoucherBatches.windowEnd, new Date())),
            or(isNull(accessVoucherBatches.useBy), sql`${accessVoucherBatches.useBy} >= current_date`),
          ),
        )
        .orderBy(asc(accessVoucherBatches.createdAt), asc(accessVouchers.serial))
        .limit(1)
        .for('update', { of: accessVouchers, skipLocked: true })
        .then((rows) => rows.map((x) => x.v));

      let charged = 0;
      if (!v) {
        // No stock: a wholesale reseller buys one, everyone else gets a fresh single code.
        let wholesalePrice: number | null = null;
        if (r?.model === 'wholesale') {
          wholesalePrice = await this.wallet.unitPrice(tx, r, plan);
          charged = wholesalePrice;
        }
        const batch = await this.createBatch(
          tx,
          tenantId,
          { name: `Quick sale · ${plan.name}`, planId: plan.id, quantity: 1 },
          actor,
          { resellerId: r?.id ?? null, wholesalePrice },
        );
        if (r && wholesalePrice) await this.wallet.spend(tx, r, { amount: wholesalePrice, kind: 'batch_purchase', batchId: batch.id, note: `1 × ${plan.name} (sold to ${maskPhone(phone)})`, idempotencyKey: `buy:${saleKey}` }, actor);
        [v] = await tx.select().from(accessVouchers).where(eq(accessVouchers.batchId, batch.id));
      }
      // Commission resellers settle per sale: they collected the cash and owe the ISP's share.
      if (r?.model === 'commission') {
        const net = await this.wallet.unitPrice(tx, r, plan);
        if (net > 0) {
          await this.wallet.spend(tx, r, { amount: net, kind: 'consignment_sale', batchId: v.batchId, note: `${plan.name} sold to ${maskPhone(phone)}`, idempotencyKey: `consign:${v.id}` }, actor);
          charged = net;
        }
      }
      const [sold] = await tx
        .update(accessVouchers)
        .set({ status: 'sold', soldToPhone: phone, soldAt: new Date(), soldByType: actor.type, soldById: actor.id, saleKey })
        .where(eq(accessVouchers.id, v.id))
        .returning();
      return { v: sold, plan, charged, fresh: true };
    });

    const code = decryptSecret(result.v.codeEnc, tenantId);
    const pin = result.v.pinEnc ? decryptSecret(result.v.pinEnc, tenantId) : null;
    const batch = await this.db.withTenant(tenantId, async (tx) => {
      const [b] = await tx.select({ prefix: sql<string>`${accessVoucherBatches.codeStyle}->>'prefix'` }).from(accessVoucherBatches).where(eq(accessVoucherBatches.id, result.v.batchId));
      const [t] = await tx.select({ name: tenants.name, supportPhone: tenantBranding.supportPhone }).from(tenants).leftJoin(tenantBranding, eq(tenantBranding.tenantId, tenants.id)).where(eq(tenants.id, tenantId));
      const balance = reseller ? await this.wallet.balance(tx, reseller.id) : null;
      return { prefix: b?.prefix ?? '', tenantName: t?.name ?? 'Wi-Fi', support: t?.supportPhone ?? null, balance };
    });
    const display = formatCode(code, batch.prefix);
    if (result.fresh) {
      const login = pin ? `Voucher ${display}, PIN ${pin}` : `Voucher code ${display}`;
      const message = `${batch.tenantName} Wi-Fi: ${login}. ${result.plan.name}. Connect to the Wi-Fi and enter the code on the login page.${batch.support ? ` Help: ${batch.support}` : ''}`;
      await this.messaging
        .queueSms(phone, message, { tenantId, messageClass: 'lifecycle', relatedType: 'access_voucher', relatedId: result.v.id, jobId: `voucher-sale:${result.v.id}` })
        .catch((err: unknown) => this.logger.warn({ err, tenantId }, 'Voucher SMS not queued; the seller still sees the code'));
    }
    return { voucherId: result.v.id, code, display, pin, planName: result.plan.name, charged: result.charged, balance: batch.balance };
  }

  // ------------------------------------------------------------------ redeeming (RADIUS + portal)

  /** The voucher a typed code names, if any. */
  async byCode(tx: Tx, tenantId: string, raw: string): Promise<VoucherContext | null> {
    const code = normalizeVoucherInput(raw);
    if (!looksLikeVoucher(code)) return null;
    return this.context(tx, eq(accessVouchers.codeHash, voucherHash(tenantId, code)));
  }

  /** A running voucher this device is bound to (auto-login by MAC). */
  async byMac(tx: Tx, mac: string): Promise<VoucherContext | null> {
    return this.context(tx, and(eq(accessVouchers.status, 'active'), sql`${accessVouchers.boundMacs} @> array[${mac}]::text[]`, sql`${accessVouchers.expiresAt} > now()`));
  }

  private async context(tx: Tx, where: ReturnType<typeof and>): Promise<VoucherContext | null> {
    const [row] = await tx
      .select({ voucher: accessVouchers, batch: accessVoucherBatches, plan: plans, timezone: tenantSettings.timezone })
      .from(accessVouchers)
      .innerJoin(accessVoucherBatches, eq(accessVoucherBatches.id, accessVouchers.batchId))
      .innerJoin(plans, eq(plans.id, accessVoucherBatches.planId))
      .leftJoin(tenantSettings, eq(tenantSettings.tenantId, accessVouchers.tenantId))
      .where(where)
      .orderBy(desc(accessVouchers.expiresAt))
      .limit(1);
    return row ? { ...row, timezone: row.timezone ?? 'Africa/Nairobi' } : null;
  }

  check(ctx: VoucherContext, now = new Date()): VoucherCheck {
    return checkVoucher(
      ctx.voucher,
      { validity: ctx.batch.validity, windowStart: ctx.batch.windowStart, windowEnd: ctx.batch.windowEnd, useBy: ctx.batch.useBy },
      (from) => addValidity(from, validityOf(ctx.plan)),
      now,
      ctx.timezone,
    );
  }

  deviceLimit(ctx: VoucherContext): number {
    return Math.max(1, ctx.batch.deviceLimit ?? ctx.plan.deviceLimit ?? 1);
  }

  /** Where the voucher may be used (batch restriction), checked against the router. */
  async allowedOn(tx: Tx, ctx: VoucherContext, nasId: string): Promise<boolean> {
    if (ctx.batch.nasIds.length && !ctx.batch.nasIds.includes(nasId)) return false;
    if (ctx.batch.siteIds.length) {
      const [n] = await tx.select({ siteId: nasDevices.siteId }).from(nasDevices).where(eq(nasDevices.id, nasId));
      if (!n?.siteId || !ctx.batch.siteIds.includes(n.siteId)) return false;
    }
    return true;
  }

  /**
   * The RADIUS decision for a voucher login. `password` is what FreeRADIUS checks the
   * router's PAP/CHAP against: the PIN, or the code itself as the person typed it.
   */
  async decide(tx: Tx, ctx: VoucherContext, opts: { nasId: string; mac: string | null; password: string }): Promise<Decision> {
    const reject = (message: string, reason: string): Decision => ({ result: 'reject', message, reason });
    if (ctx.batch.status === 'void' && ctx.voucher.status === 'unused') return reject('This voucher has been cancelled.', 'voucher_void');
    const c = this.check(ctx);
    if (!c.ok) return reject(c.message, `voucher_${c.reason}`);
    if (!(await this.allowedOn(tx, ctx, opts.nasId))) return reject('This voucher is not valid on this Wi-Fi.', 'voucher_wrong_site');

    const limit = this.deviceLimit(ctx);
    const known = !!opts.mac && ctx.voucher.boundMacs.includes(opts.mac);
    if (opts.mac && !known && ctx.voucher.boundMacs.length >= limit) {
      return reject(`This voucher is already in use on ${limit} device${limit === 1 ? '' : 's'}.`, 'device_limit');
    }
    const [{ open }] = await tx
      .select({ open: count() })
      .from(radiusSessions)
      .where(
        and(
          eq(radiusSessions.voucherId, ctx.voucher.id),
          isNull(radiusSessions.stoppedAt),
          sql`${radiusSessions.updatedAt} > now() - interval '15 minutes'`,
          opts.mac ? sql`${radiusSessions.callingStationId} is distinct from ${opts.mac}` : undefined,
        ),
      );
    const usedBytes = ctx.plan.dataCapMb ? await this.usage(tx, ctx.voucher.id) : 0;
    return decide({
      account: { type: 'hotspot', status: 'active', profile: null, password: ctx.batch.mode === 'user_pin' && ctx.voucher.pinEnc ? decryptSecret(ctx.voucher.pinEnc, ctx.voucher.tenantId) : opts.password },
      customerStatus: null,
      subscription: { status: 'active', expiresAt: c.expiresAt },
      plan: { ...ctx.plan, deviceLimit: limit },
      openSessions: Number(open),
      usedBytes,
      timezone: ctx.timezone,
    });
  }

  private async usage(tx: Tx, voucherId: string): Promise<number> {
    const [{ used }] = await tx
      .select({ used: sql<string>`coalesce(sum(${radiusSessions.inputBytes} + ${radiusSessions.outputBytes}), 0)` })
      .from(radiusSessions)
      .where(eq(radiusSessions.voucherId, voucherId));
    return Number(used);
  }

  /**
   * First use starts the clock and binds the device; later devices bind up to the limit.
   * Called when a session really starts (accounting) or the portal verified the code and PIN,
   * never on an Access-Request alone (a wrong PIN must not start anyone's package).
   */
  async activate(tx: Tx, voucherId: string, opts: { nasId: string; mac: string | null }): Promise<VoucherRow | null> {
    const [v] = await tx.select().from(accessVouchers).where(eq(accessVouchers.id, voucherId)).for('update');
    if (!v) return null;
    const ctx = await this.context(tx, eq(accessVouchers.id, voucherId));
    if (!ctx) return null;
    const c = this.check({ ...ctx, voucher: v });
    if (!c.ok) return null;
    const limit = this.deviceLimit(ctx);
    const macs = opts.mac && !v.boundMacs.includes(opts.mac) && v.boundMacs.length < limit ? [...v.boundMacs, opts.mac] : v.boundMacs;
    if (!c.firstUse) {
      if (macs === v.boundMacs) return v;
      const [u] = await tx.update(accessVouchers).set({ boundMacs: macs }).where(eq(accessVouchers.id, v.id)).returning();
      return u;
    }
    const [u] = await tx
      .update(accessVouchers)
      .set({ status: 'active', firstUsedAt: new Date(), expiresAt: c.expiresAt, redeemedNasId: opts.nasId, boundMacs: macs })
      .where(eq(accessVouchers.id, v.id))
      .returning();
    // A commission reseller's printed voucher is settled when it is first used.
    if (v.resellerId && !ctx.batch.wholesalePrice) {
      const [r] = await tx.select().from(resellers).where(eq(resellers.id, v.resellerId));
      if (r?.model === 'commission') {
        const net = await this.wallet.unitPrice(tx, r, ctx.plan);
        if (net > 0) await this.wallet.post(tx, r, { amount: -net, kind: 'consignment_sale', batchId: v.batchId, note: `${ctx.plan.name} first used`, idempotencyKey: `consign:${v.id}` }, { type: 'system', id: null });
      }
    }
    return u;
  }

  /** Brute-force guard: too many wrong codes recently from this device / address, or on this router. */
  async lockedOut(tx: Tx, who: { mac?: string | null; ip?: string | null; nasId?: string | null }): Promise<boolean> {
    if (!who.mac && !who.ip && !who.nasId) return false;
    const since = new Date(Date.now() - VOUCHER_FAILURE_WINDOW_MIN * 60_000);
    const device = or(who.mac ? eq(accessVoucherAttempts.mac, who.mac) : undefined, who.ip ? eq(accessVoucherAttempts.ip, who.ip) : undefined);
    const [r] = await tx
      .select({
        device: device ? sql<number>`count(*) filter (where ${device})::int` : sql<number>`0`,
        nas: who.nasId ? sql<number>`count(*) filter (where ${accessVoucherAttempts.nasId} = ${who.nasId})::int` : sql<number>`0`,
      })
      .from(accessVoucherAttempts)
      .where(and(eq(accessVoucherAttempts.ok, false), gte(accessVoucherAttempts.createdAt, since)));
    return Number(r.device) >= VOUCHER_MAX_FAILURES || Number(r.nas) >= VOUCHER_MAX_FAILURES_PER_NAS;
  }

  async recordAttempt(tx: Tx, a: { tenantId: string; nasId: string | null; mac: string | null; ip: string | null; ok: boolean }) {
    await tx.insert(accessVoucherAttempts).values(a);
  }

  /** Portal "Have a voucher?": verify, start the package, and say how to log the device in. */
  async redeemOnPortal(tx: Tx, a: { tenantId: string; nasId: string; mac: string; ip: string | null; code: string; pin?: string }) {
    if (await this.lockedOut(tx, { mac: a.mac, ip: a.ip, nasId: a.nasId })) {
      throw tooMany(`Too many wrong codes. Try again in ${VOUCHER_FAILURE_WINDOW_MIN} minutes.`, VOUCHER_FAILURE_WINDOW_MIN * 60);
    }
    const ctx = await this.byCode(tx, a.tenantId, a.code);
    const pinOk = !!ctx && (ctx.batch.mode !== 'user_pin' || (!!ctx.voucher.pinEnc && !!a.pin && decryptSecret(ctx.voucher.pinEnc, a.tenantId) === a.pin.trim()));
    if (!ctx || !pinOk) {
      await this.recordAttempt(tx, { tenantId: a.tenantId, nasId: a.nasId, mac: a.mac, ip: a.ip, ok: false });
      return { ok: false as const, code: ctx && ctx.batch.mode === 'user_pin' ? 'VOUCHER_PIN_WRONG' : 'VOUCHER_INVALID', message: ctx ? 'That PIN does not match the voucher.' : 'We could not find that voucher. Check the code and try again.' };
    }
    const code = normalizeVoucherInput(a.code);
    const d = await this.decide(tx, ctx, { nasId: a.nasId, mac: a.mac, password: code });
    if (d.result !== 'accept') return { ok: false as const, code: 'VOUCHER_REFUSED', message: d.result === 'reject' ? d.message : 'This voucher cannot be used right now.' };
    await this.recordAttempt(tx, { tenantId: a.tenantId, nasId: a.nasId, mac: a.mac, ip: a.ip, ok: true });
    const v = await this.activate(tx, ctx.voucher.id, { nasId: a.nasId, mac: a.mac });
    return {
      ok: true as const,
      username: code,
      password: ctx.batch.mode === 'user_pin' ? a.pin!.trim() : code,
      expiresAt: (v?.expiresAt ?? null)?.toISOString() ?? null,
      planName: ctx.plan.name,
    };
  }

  // ------------------------------------------------------------------ housekeeping

  /** Hourly: finished vouchers become expired; lapsed unsold stock stops counting as liability. */
  async sweep(): Promise<{ expired: number; lapsed: number; attemptsPurged: number }> {
    return this.db.asSystem(async (tx) => {
      const expired = await tx
        .update(accessVouchers)
        .set({ status: 'expired' })
        .where(and(eq(accessVouchers.status, 'active'), lt(accessVouchers.expiresAt, new Date())))
        .returning({ id: accessVouchers.id });
      const lapsed = await tx.execute(sql`
        update access_vouchers v set status = 'expired'
        from access_voucher_batches b, tenant_settings s
        where b.id = v.batch_id and s.tenant_id = v.tenant_id and v.status in ('unused', 'sold')
          and ((b.validity = 'fixed_window' and b.window_end < now())
            or (b.validity = 'use_by' and b.use_by < (now() at time zone s.timezone)::date))`);
      const purged = await tx.delete(accessVoucherAttempts).where(lt(accessVoucherAttempts.createdAt, new Date(Date.now() - 7 * 86_400_000))).returning({ id: accessVoucherAttempts.id });
      return { expired: expired.length, lapsed: lapsed.rowCount ?? 0, attemptsPurged: purged.length };
    });
  }
}

export const maskPhone = (phone: string) => `0${phone.slice(3, 4)}•• ••• ${phone.slice(-3)}`;

export function toVoucherDto(v: VoucherRow) {
  return {
    id: v.id,
    serial: v.serial,
    last3: v.codeLast3,
    status: v.status,
    soldTo: v.soldToPhone ? maskPhone(v.soldToPhone) : null,
    soldAt: v.soldAt?.toISOString() ?? null,
    firstUsedAt: v.firstUsedAt?.toISOString() ?? null,
    expiresAt: v.expiresAt?.toISOString() ?? null,
  };
}

function toBatchDto(r: {
  b: BatchRow;
  planName: string;
  planPrice: number;
  resellerName: string | null;
  unused: number;
  sold: number;
  active: number;
  expired: number;
  void: number;
}) {
  const b = r.b;
  const total = r.unused + r.sold + r.active + r.expired + r.void;
  const used = r.active + r.expired;
  return {
    id: b.id,
    name: b.name,
    notes: b.notes,
    planId: b.planId,
    planName: r.planName,
    planPrice: r.planPrice,
    quantity: b.quantity,
    codeStyle: b.codeStyle,
    mode: b.mode,
    validity: b.validity,
    windowStart: b.windowStart?.toISOString() ?? null,
    windowEnd: b.windowEnd?.toISOString() ?? null,
    useBy: b.useBy,
    deviceLimit: b.deviceLimit,
    nasIds: b.nasIds,
    siteIds: b.siteIds,
    faceValue: b.faceValue,
    resellerId: b.resellerId,
    resellerName: r.resellerName,
    wholesalePrice: b.wholesalePrice,
    status: b.status,
    printedAt: b.printedAt?.toISOString() ?? null,
    createdAt: b.createdAt.toISOString(),
    counts: { unused: r.unused, sold: r.sold, active: r.active, expired: r.expired, void: r.void },
    redeemedPct: total ? Math.round((used / total) * 100) : 0,
  };
}
export type AccessVoucherBatchDto = ReturnType<typeof toBatchDto>;
