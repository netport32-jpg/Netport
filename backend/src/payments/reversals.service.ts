import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { customerCredits, payments, reversalRequests, type ReversalStatus } from '../database/schema';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { offsetOf, paged } from '../common/pagination';
import { PaymentLedger } from './payment-ledger.service';
import { toReversalDto } from './payment.dto';

/**
 * Refunds are maker-checker reversal requests. NetPort never moves money itself:
 * the ISP performs the actual M-Pesa reversal/refund in their own portal, then marks
 * the request completed with the reference. Approval debits the customer's credit ledger.
 */
@Injectable()
export class ReversalsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
  ) {}

  async request(staff: StaffPrincipal, paymentId: string, input: { amount?: number; reason: string }) {
    return this.db.tx(async (tx) => {
      const p = await this.ledger.lock(tx, paymentId);
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (p.status !== 'success' || !p.creditedAt || !p.customerId) throw conflict('PAYMENT_NOT_REVERSIBLE', 'Only credited payments can be reversed');
      const [{ reversed }] = await tx
        .select({ reversed: sql<number>`coalesce(sum(${reversalRequests.amount}), 0)::int` })
        .from(reversalRequests)
        .where(and(eq(reversalRequests.paymentId, p.id), sql`${reversalRequests.status} in ('approved','completed')`));
      const remaining = (p.amountReceived ?? p.amount) - reversed;
      const amount = input.amount ?? remaining;
      if (amount <= 0 || amount > remaining) throw badRequest('REVERSAL_AMOUNT_INVALID', `Amount must be between 1 and ${remaining}`);
      const inserted = await tx
        .insert(reversalRequests)
        .values({ tenantId: staff.tenantId, paymentId: p.id, amount, reason: input.reason, requestedById: staff.id })
        .onConflictDoNothing()
        .returning();
      if (!inserted[0]) throw conflict('REVERSAL_ALREADY_OPEN', 'A reversal request is already open for this payment');
      await this.ledger.event(tx, p, 'reversal_requested', p.status, { reversalId: inserted[0].id, amount });
      return toReversalDto(inserted[0]);
    });
  }

  async approve(staff: StaffPrincipal, id: string, note?: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(reversalRequests).where(eq(reversalRequests.id, id)).for('update');
      if (!r) throw notFound('Reversal request', 'REVERSAL_NOT_FOUND');
      if (r.status !== 'requested') throw conflict('REVERSAL_NOT_PENDING', `Request is ${r.status}`);
      if (r.requestedById === staff.id) throw forbidden('A different staff member must approve this reversal', 'MAKER_CHECKER');
      const p = await this.ledger.lock(tx, r.paymentId);
      if (!p?.customerId) throw conflict('PAYMENT_NOT_REVERSIBLE', 'Payment has no customer');
      await tx.insert(customerCredits).values({
        tenantId: r.tenantId,
        customerId: p.customerId,
        amount: -r.amount,
        kind: 'reversal',
        paymentId: p.id,
        reversalId: r.id,
        note: `Reversal: ${r.reason.slice(0, 80)}`,
        createdById: staff.id,
      });
      const [u] = await tx
        .update(reversalRequests)
        .set({ status: 'approved', decidedById: staff.id, decidedAt: new Date(), decisionNote: note ?? null })
        .where(eq(reversalRequests.id, r.id))
        .returning();
      const [{ total }] = await tx
        .select({ total: sql<number>`coalesce(sum(${reversalRequests.amount}), 0)::int` })
        .from(reversalRequests)
        .where(and(eq(reversalRequests.paymentId, p.id), sql`${reversalRequests.status} in ('approved','completed')`));
      if (total >= (p.amountReceived ?? p.amount)) {
        await tx.update(payments).set({ status: 'reversed' }).where(eq(payments.id, p.id));
      }
      await this.ledger.event(tx, p, 'reversal_approved', total >= (p.amountReceived ?? p.amount) ? 'reversed' : p.status, { reversalId: r.id, by: staff.id });
      return toReversalDto(u);
    });
  }

  async reject(staff: StaffPrincipal, id: string, note: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(reversalRequests).where(eq(reversalRequests.id, id)).for('update');
      if (!r) throw notFound('Reversal request', 'REVERSAL_NOT_FOUND');
      if (r.status !== 'requested') throw conflict('REVERSAL_NOT_PENDING', `Request is ${r.status}`);
      if (r.requestedById === staff.id) throw forbidden('A different staff member must decide this reversal', 'MAKER_CHECKER');
      const [u] = await tx
        .update(reversalRequests)
        .set({ status: 'rejected', decidedById: staff.id, decidedAt: new Date(), decisionNote: note })
        .where(eq(reversalRequests.id, r.id))
        .returning();
      return toReversalDto(u);
    });
  }

  /** Record that the money was actually returned (M-Pesa reversal / refund reference). */
  async complete(staff: StaffPrincipal, id: string, reference: string) {
    return this.db.tx(async (tx) => {
      const [r] = await tx.select().from(reversalRequests).where(eq(reversalRequests.id, id)).for('update');
      if (!r) throw notFound('Reversal request', 'REVERSAL_NOT_FOUND');
      if (r.status !== 'approved') throw conflict('REVERSAL_NOT_APPROVED', 'Only approved requests can be completed');
      const [u] = await tx
        .update(reversalRequests)
        .set({ status: 'completed', completedAt: new Date(), completionReference: reference.trim().toUpperCase() })
        .where(eq(reversalRequests.id, r.id))
        .returning();
      return toReversalDto(u);
    });
  }

  async list(q: { page: number; limit: number; status?: ReversalStatus }) {
    return this.db.tx(async (tx) => {
      const where = q.status ? eq(reversalRequests.status, q.status) : undefined;
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(reversalRequests).where(where);
      const rows = await tx.select().from(reversalRequests).where(where).orderBy(desc(reversalRequests.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(rows.map(toReversalDto), total, q);
    });
  }
}
