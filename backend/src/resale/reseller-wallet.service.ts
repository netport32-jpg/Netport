import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { plans, resellerPrices, resellers, resellerWalletLedger, type ResellerLedgerKind } from '../database/schema';
import { notFound, unprocessable } from '../common/errors';

export type ResellerRow = typeof resellers.$inferSelect;
export type LedgerActor = { type: 'staff' | 'reseller' | 'system'; id: string | null };

export interface LedgerEntry {
  amount: number;
  kind: ResellerLedgerKind;
  note?: string | null;
  paymentId?: string | null;
  batchId?: string | null;
  /** Retries with the same key post nothing new. */
  idempotencyKey?: string | null;
}

/**
 * Reseller wallets (MASTER_PLAN §5.5): an append-only ledger, balance = sum. Every money
 * movement for a reseller goes through here, inside the caller's transaction, with the
 * reseller row locked so two purchases cannot both spend the same shilling.
 */
@Injectable()
export class ResellerWalletService {
  async lock(tx: Tx, resellerId: string): Promise<ResellerRow> {
    const [r] = await tx.select().from(resellers).where(eq(resellers.id, resellerId)).for('update');
    if (!r) throw notFound('Reseller', 'RESELLER_NOT_FOUND');
    return r;
  }

  async balance(tx: Tx, resellerId: string): Promise<number> {
    const [{ total }] = await tx
      .select({ total: sql<string>`coalesce(sum(${resellerWalletLedger.amount}), 0)` })
      .from(resellerWalletLedger)
      .where(eq(resellerWalletLedger.resellerId, resellerId));
    return Number(total);
  }

  /** Posts one entry; returns null when the idempotency key (or payment) was already posted. */
  async post(tx: Tx, r: Pick<ResellerRow, 'id' | 'tenantId'>, e: LedgerEntry, actor: LedgerActor) {
    const [row] = await tx
      .insert(resellerWalletLedger)
      .values({
        tenantId: r.tenantId,
        resellerId: r.id,
        amount: e.amount,
        kind: e.kind,
        note: e.note ?? null,
        paymentId: e.paymentId ?? null,
        batchId: e.batchId ?? null,
        idempotencyKey: e.idempotencyKey ?? null,
        createdByType: actor.type,
        createdById: actor.id,
      })
      .onConflictDoNothing()
      .returning();
    return row ?? null;
  }

  /**
   * Spend from a locked reseller's wallet: refuses when it would go past the credit limit.
   * The caller must have taken {@link lock} in the same transaction.
   */
  async spend(tx: Tx, r: ResellerRow, e: LedgerEntry & { amount: number }, actor: LedgerActor) {
    if (e.amount <= 0) throw new Error('spend() takes a positive amount');
    const balance = await this.balance(tx, r.id);
    if (balance - e.amount < -r.creditLimit) {
      throw unprocessable('INSUFFICIENT_BALANCE', `Wallet balance is KES ${balance.toLocaleString('en-KE')}; this needs KES ${e.amount.toLocaleString('en-KE')}. Top up first.`, {
        balance,
        needed: e.amount,
        creditLimit: r.creditLimit,
      });
    }
    return this.post(tx, r, { ...e, amount: -e.amount }, actor);
  }

  /**
   * What this reseller pays the ISP for one voucher of `plan`: their price list entry, else
   * the package price less their discount (wholesale) or commission (commission model).
   */
  async unitPrice(tx: Tx, r: Pick<ResellerRow, 'id' | 'discountPct'>, plan: Pick<typeof plans.$inferSelect, 'id' | 'price'>): Promise<number> {
    const [p] = await tx
      .select({ price: resellerPrices.price })
      .from(resellerPrices)
      .where(and(eq(resellerPrices.resellerId, r.id), eq(resellerPrices.planId, plan.id)));
    if (p) return p.price;
    return Math.round((plan.price * (100 - r.discountPct)) / 100);
  }
}
