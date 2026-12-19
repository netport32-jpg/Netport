import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, plans, subscriptions, voucherRedemptions, vouchers, type VoucherScope, type VoucherSegment, type VoucherType } from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { listOf, offsetOf, paged, type PageQuery } from '../common/pagination';
import { BillingService } from '../billing/billing.service';
import { likePattern, loadCustomerFacts } from './segments';
import { toPublicVoucherDto, toRedemptionDto, toVoucherDto } from './marketing.dto';
import type { VoucherRow } from './voucher-rules';

export interface VoucherInput {
  code: string;
  type: VoucherType;
  value?: number;
  eligiblePlanIds?: string[];
  assignmentScope: VoucherScope;
  assignedUserIds?: string[];
  segment?: VoucherSegment | null;
  maxRedemptions?: number | null;
  maxPerUser?: number;
  validFrom: string;
  validUntil: string;
  isActive?: boolean;
}

type RedemptionStatus = 'reserved' | 'applied' | 'expired' | 'reverted';

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; cause?: unknown };
  return e.code === '23505' || isUniqueViolation(e.cause);
}

@Injectable()
export class VouchersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
  ) {}

  private countsQuery(tx: Tx) {
    return tx
      .select({
        voucherId: voucherRedemptions.voucherId,
        redeemed: sql<number>`count(*) filter (where ${voucherRedemptions.status} = 'applied')::int`.as('redeemed'),
        reserved: sql<number>`count(*) filter (where ${voucherRedemptions.status} = 'reserved')::int`.as('reserved'),
      })
      .from(voucherRedemptions)
      .groupBy(voucherRedemptions.voucherId)
      .as('counts');
  }

  list(q: PageQuery & { search?: string; isActive?: boolean }) {
    const where = and(
      isNull(vouchers.deletedAt),
      q.search ? ilike(vouchers.code, likePattern(q.search)) : undefined,
      q.isActive !== undefined ? eq(vouchers.isActive, q.isActive) : undefined,
    );
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(vouchers).where(where);
      const counts = this.countsQuery(tx);
      const rows = await tx
        .select({ v: vouchers, redeemed: counts.redeemed, reserved: counts.reserved })
        .from(vouchers)
        .leftJoin(counts, eq(counts.voucherId, vouchers.id))
        .where(where)
        .orderBy(desc(vouchers.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => toVoucherDto(r.v, { redeemed: r.redeemed ?? 0, reserved: r.reserved ?? 0 })),
        total,
        q,
      );
    });
  }

  async create(s: StaffPrincipal, input: VoucherInput) {
    const values = {
      tenantId: s.tenantId,
      code: input.code,
      type: input.type,
      value: input.type === 'full' ? 0 : (input.value ?? 0),
      eligiblePlanIds: input.eligiblePlanIds ?? [],
      assignmentScope: input.assignmentScope,
      assignedCustomerIds: input.assignmentScope === 'users' ? (input.assignedUserIds ?? []) : [],
      segment: input.assignmentScope === 'segment' ? (input.segment ?? 'all') : null,
      maxRedemptions: input.maxRedemptions ?? null,
      maxPerUser: input.maxPerUser ?? 1,
      validFrom: new Date(input.validFrom),
      validUntil: new Date(input.validUntil),
      isActive: input.isActive ?? true,
      createdById: s.id,
    };
    return this.mapDuplicate(() =>
      this.db.tx(async (tx) => {
        await this.validate(tx, values);
        const [row] = await tx.insert(vouchers).values(values).returning();
        return toVoucherDto(row);
      }),
    );
  }

  async update(id: string, input: Partial<VoucherInput>) {
    return this.mapDuplicate(() =>
      this.db.tx(async (tx) => {
        const cur = await this.lock(tx, id);
        const { assignedUserIds, validFrom, validUntil, ...rest } = input;
        const patch: Partial<typeof vouchers.$inferInsert> = {
          ...rest,
          ...(assignedUserIds !== undefined ? { assignedCustomerIds: assignedUserIds } : {}),
          ...(validFrom !== undefined ? { validFrom: new Date(validFrom) } : {}),
          ...(validUntil !== undefined ? { validUntil: new Date(validUntil) } : {}),
        };
        const merged = { ...cur, ...patch };
        if (merged.type === 'full') patch.value = merged.value = 0;
        if (merged.assignmentScope !== 'users') patch.assignedCustomerIds = merged.assignedCustomerIds = [];
        if (merged.assignmentScope !== 'segment') patch.segment = merged.segment = null;
        else if (!merged.segment) patch.segment = merged.segment = 'all';
        await this.validate(tx, merged);
        const [row] = await tx.update(vouchers).set(patch).where(eq(vouchers.id, id)).returning();
        return toVoucherDto(row, await this.countsFor(tx, id));
      }),
    );
  }

  async toggle(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .update(vouchers)
        .set({ isActive: sql`not ${vouchers.isActive}` })
        .where(and(eq(vouchers.id, id), isNull(vouchers.deletedAt)))
        .returning();
      if (!row) throw notFound('Voucher', 'VOUCHER_NOT_FOUND');
      return toVoucherDto(row, await this.countsFor(tx, id));
    });
  }

  /** Soft delete: past redemptions keep referencing the voucher. */
  async remove(id: string) {
    const [row] = await this.db.tx((tx) =>
      tx
        .update(vouchers)
        .set({ deletedAt: new Date(), isActive: false })
        .where(and(eq(vouchers.id, id), isNull(vouchers.deletedAt)))
        .returning({ id: vouchers.id }),
    );
    if (!row) throw notFound('Voucher', 'VOUCHER_NOT_FOUND');
    return { success: true };
  }

  async kpis() {
    return this.db.tx(async (tx) => {
      const used = sql`exists (select 1 from ${voucherRedemptions} where ${voucherRedemptions.voucherId} = ${vouchers.id} and ${voucherRedemptions.status} = 'applied')`;
      const [v] = await tx
        .select({
          totalCreated: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${vouchers.isActive} and ${vouchers.validFrom} <= now() and ${vouchers.validUntil} >= now())::int`,
          unused: sql<number>`count(*) filter (where not ${used})::int`,
        })
        .from(vouchers)
        .where(isNull(vouchers.deletedAt));
      const [r] = await tx
        .select({
          redeemed: sql<number>`count(*)::int`,
          revenueImpact: sql<number>`coalesce(sum(${voucherRedemptions.discountAmount}), 0)::int`,
        })
        .from(voucherRedemptions)
        .where(eq(voucherRedemptions.status, 'applied'));
      const [pending] = await tx
        .select({ n: count() })
        .from(voucherRedemptions)
        .where(eq(voucherRedemptions.status, 'reserved'));
      return {
        totalCreated: v.totalCreated,
        active: v.active,
        redeemed: r.redeemed,
        reserved: pending.n,
        unused: v.unused,
        revenueImpact: r.revenueImpact,
        redemptionRate: v.totalCreated === 0 ? 0 : Math.round(((v.totalCreated - v.unused) / v.totalCreated) * 1000) / 1000,
      };
    });
  }

  listRedemptions(q: PageQuery & { voucherId?: string; customerId?: string; status?: RedemptionStatus }) {
    const where = and(
      q.voucherId ? eq(voucherRedemptions.voucherId, q.voucherId) : undefined,
      q.customerId ? eq(voucherRedemptions.customerId, q.customerId) : undefined,
      q.status ? eq(voucherRedemptions.status, q.status) : undefined,
    );
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(voucherRedemptions).where(where);
      const rows = await tx
        .select({
          r: voucherRedemptions,
          voucherCode: vouchers.code,
          customerName: customers.fullName,
          customerAccount: customers.accountNumber,
        })
        .from(voucherRedemptions)
        .leftJoin(vouchers, eq(vouchers.id, voucherRedemptions.voucherId))
        .leftJoin(customers, eq(customers.id, voucherRedemptions.customerId))
        .where(where)
        .orderBy(desc(voucherRedemptions.redeemedAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => toRedemptionDto(r.r, r)),
        total,
        q,
      );
    });
  }

  /** Vouchers the subscriber could use now: public, assigned to them, or matching their segment; usage limits respected. */
  async forCustomer(s: SubscriberPrincipal) {
    return this.db.tx(async (tx) => {
      const facts = await loadCustomerFacts(tx, s.id);
      if (!facts) return listOf([]);
      const segments = [...facts.segments].filter((x): x is VoucherSegment => x !== 'new');
      const rows = await tx
        .select()
        .from(vouchers)
        .where(
          and(
            isNull(vouchers.deletedAt),
            eq(vouchers.isActive, true),
            lte(vouchers.validFrom, sql`now()`),
            gte(vouchers.validUntil, sql`now()`),
            or(
              eq(vouchers.assignmentScope, 'public'),
              and(eq(vouchers.assignmentScope, 'users'), sql`${vouchers.assignedCustomerIds} @> ${JSON.stringify([s.id])}::jsonb`),
              and(eq(vouchers.assignmentScope, 'segment'), inArray(sql`coalesce(${vouchers.segment}, 'all')`, segments)),
            ),
          ),
        )
        .orderBy(vouchers.validUntil)
        .limit(100);
      if (rows.length === 0) return listOf([]);
      const usage = await tx
        .select({
          voucherId: voucherRedemptions.voucherId,
          total: sql<number>`count(*)::int`,
          mine: sql<number>`count(*) filter (where ${voucherRedemptions.customerId} = ${s.id})::int`,
        })
        .from(voucherRedemptions)
        .where(
          and(
            inArray(
              voucherRedemptions.voucherId,
              rows.map((v) => v.id),
            ),
            inArray(voucherRedemptions.status, ['reserved', 'applied']),
          ),
        )
        .groupBy(voucherRedemptions.voucherId);
      const byId = new Map(usage.map((u) => [u.voucherId, u]));
      const usable = rows.filter((v) => {
        const u = byId.get(v.id);
        if (v.maxRedemptions !== null && (u?.total ?? 0) >= v.maxRedemptions) return false;
        return (u?.mine ?? 0) < v.maxPerUser;
      });
      return listOf(usable.map(toPublicVoucherDto));
    });
  }

  async quote(s: SubscriberPrincipal, code: string, planId: string) {
    return this.db.tx(async (tx) => {
      const [plan] = await tx
        .select()
        .from(plans)
        .where(and(eq(plans.id, planId), isNull(plans.deletedAt), eq(plans.isActive, true)));
      if (!plan) throw notFound('Plan', 'PLAN_NOT_FOUND');
      // Price exactly as the invoice will (prorated upgrade, booked change, or full period).
      const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, s.id));
      const price = sub ? (await this.billing.quoteChange(tx, sub, plan)).amount : plan.price;
      const r = await this.billing.quoteVoucherFor(tx, { tenantId: s.tenantId, customerId: s.id, planId: plan.id, price, code });
      return r.ok ? { ok: true as const, quote: r.quote, voucher: toPublicVoucherDto(r.voucher) } : { ok: false as const, error: r.error };
    });
  }

  private async lock(tx: Tx, id: string): Promise<VoucherRow> {
    const [v] = await tx
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.id, id), isNull(vouchers.deletedAt)))
      .for('update');
    if (!v) throw notFound('Voucher', 'VOUCHER_NOT_FOUND');
    return v;
  }

  private async countsFor(tx: Tx, id: string) {
    const [c] = await tx
      .select({
        redeemed: sql<number>`count(*) filter (where ${voucherRedemptions.status} = 'applied')::int`,
        reserved: sql<number>`count(*) filter (where ${voucherRedemptions.status} = 'reserved')::int`,
      })
      .from(voucherRedemptions)
      .where(eq(voucherRedemptions.voucherId, id));
    return c;
  }

  private async validate(
    tx: Tx,
    v: Pick<VoucherRow, 'type' | 'value' | 'eligiblePlanIds' | 'assignmentScope' | 'assignedCustomerIds' | 'validFrom' | 'validUntil'>,
  ) {
    if (v.validUntil <= v.validFrom) throw badRequest('VOUCHER_WINDOW_INVALID', 'The end date must be after the start date');
    if (v.type === 'percent' && (v.value < 1 || v.value > 100)) throw badRequest('VOUCHER_VALUE_INVALID', 'Percentage must be between 1 and 100');
    if (v.type === 'fixed' && v.value < 1) throw badRequest('VOUCHER_VALUE_INVALID', 'Enter the discount amount in KES');
    if (v.assignmentScope === 'users' && v.assignedCustomerIds.length === 0) {
      throw badRequest('VOUCHER_ASSIGNMENT_INVALID', 'Choose at least one customer');
    }
    if (v.eligiblePlanIds.length) {
      const [{ n }] = await tx
        .select({ n: count() })
        .from(plans)
        .where(and(inArray(plans.id, v.eligiblePlanIds), isNull(plans.deletedAt)));
      if (n !== new Set(v.eligiblePlanIds).size) throw badRequest('VOUCHER_PLANS_INVALID', 'One or more plans do not exist');
    }
    if (v.assignedCustomerIds.length) {
      const [{ n }] = await tx
        .select({ n: count() })
        .from(customers)
        .where(and(inArray(customers.id, v.assignedCustomerIds), isNull(customers.deletedAt)));
      if (n !== new Set(v.assignedCustomerIds).size) throw badRequest('VOUCHER_ASSIGNMENT_INVALID', 'One or more customers do not exist');
    }
  }

  private async mapDuplicate<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('VOUCHER_CODE_TAKEN', 'A voucher with this code already exists');
      throw err;
    }
  }
}
