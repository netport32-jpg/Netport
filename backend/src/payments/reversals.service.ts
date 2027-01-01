import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customerCredits, payments, reversalRequests, staffUsers, type ReversalStatus } from '../database/schema';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { assertStepUp } from '../common/step-up';
import { offsetOf, paged } from '../common/pagination';
import { PaymentHooks } from './payment-hooks';
import { PaymentLedger, type PaymentNotices, type PaymentRow } from './payment-ledger.service';
import { toReversalDto } from './payment.dto';

/**
 * Refunds need two people: one asks, another approves. NetPort never moves money itself:
 * the ISP performs the actual M-Pesa reversal/refund in their own portal, then marks
 * the request completed with the reference. Approval debits the customer's credit ledger.
 * A reversal the provider made by itself is applied from its message, without a request.
 */
@Injectable()
export class ReversalsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly hooks: PaymentHooks,
  ) {}

  /** Refunds that count against the payment. Read under the payment's lock. */
  private async reversed(tx: Tx, paymentId: string): Promise<number> {
    const [{ total }] = await tx
      .select({ total: sql<number>`coalesce(sum(${reversalRequests.amount}), 0)::int` })
      .from(reversalRequests)
      .where(and(eq(reversalRequests.paymentId, paymentId), inArray(reversalRequests.status, ['approved', 'completed'])));
    return total;
  }

  /** The minus line of a refund, taken from the customer who has the money now. */
  private async debit(tx: Tx, p: PaymentRow, r: { id: string; amount: number; reason: string }, staffId: string | null): Promise<void> {
    const customerId = await this.ledger.holder(tx, p);
    if (!customerId) throw conflict('PAYMENT_NOT_REVERSIBLE', 'Payment has no customer');
    await tx.insert(customerCredits).values({
      tenantId: p.tenantId,
      customerId,
      amount: -r.amount,
      kind: 'reversal',
      paymentId: p.id,
      reversalId: r.id,
      note: `Reversal: ${r.reason.slice(0, 80)}`,
      createdById: staffId,
    });
  }

  /** Nobody else at the ISP can sign in, so nobody else could approve. */
  private async isAlone(tx: Tx, staff: StaffPrincipal): Promise<boolean> {
    const [other] = await tx
      .select({ id: staffUsers.id })
      .from(staffUsers)
      .where(and(eq(staffUsers.tenantId, staff.tenantId), ne(staffUsers.id, staff.id), eq(staffUsers.status, 'active'), isNotNull(staffUsers.email)))
      .limit(1);
    return !other;
  }

  /**
   * Another person must approve what `requestedById` asked for. The only person at an ISP may
   * approve their own, after confirming it is them. True when they did.
   */
  async assertMayApprove(tx: Tx, staff: StaffPrincipal, requestedById: string | null): Promise<boolean> {
    if (requestedById !== staff.id) return false;
    if (!staff.isOwner || !(await this.isAlone(tx, staff))) throw forbidden('A different staff member must approve this reversal', 'MAKER_CHECKER');
    assertStepUp(staff);
    return true;
  }

  /** Saves an approved reversal: the minus line, the payment's status and its history. */
  private async post(tx: Tx, p: PaymentRow, r: { id: string; amount: number; reason: string }, total: number, staffId: string, selfApproved: boolean): Promise<void> {
    const full = total >= (p.amountReceived ?? p.amount);
    await this.debit(tx, p, r, staffId);
    if (full) await tx.update(payments).set({ status: 'reversed' }).where(eq(payments.id, p.id));
    await this.ledger.event(tx, p, 'reversal_approved', full ? 'reversed' : p.status, { reversalId: r.id, by: staffId, ...(selfApproved ? { selfApproved: true } : {}) });
    if (full) await this.hooks.emitReversed(tx, { ...p, status: 'reversed' });
  }

  /**
   * Takes back all of a payment that should not have been credited. No money goes back to the
   * customer, so nothing is left to complete. Returns why not when a refund exists already.
   */
  async takeBack(tx: Tx, p: PaymentRow, by: { reason: string; requestedById: string | null; decidedById: string; selfApproved: boolean; reference: string }): Promise<string | null> {
    if (p.status === 'reversed') return 'It was already refunded or taken back.';
    if (p.status !== 'success' || !p.creditedAt || !(await this.ledger.holder(tx, p))) return 'It is no longer on a customer’s account.';
    const [open] = await tx.select({ id: reversalRequests.id }).from(reversalRequests).where(and(eq(reversalRequests.paymentId, p.id), ne(reversalRequests.status, 'rejected'))).limit(1);
    if (open) return 'Part of it was refunded, or a refund is waiting. Finish it under Refunds to approve.';
    const now = new Date();
    const amount = p.amountReceived ?? p.amount;
    const [r] = await tx
      .insert(reversalRequests)
      .values({ tenantId: p.tenantId, paymentId: p.id, amount, reason: by.reason, status: 'completed', requestedById: by.requestedById, decidedById: by.decidedById, decidedAt: now, selfApproved: by.selfApproved, completedAt: now, completionReference: by.reference })
      .returning();
    await this.post(tx, p, r, amount, by.decidedById, by.selfApproved);
    return null;
  }

  async request(staff: StaffPrincipal, paymentId: string, input: { amount?: number; reason: string }) {
    return this.db.tx(async (tx) => {
      const p = await this.ledger.lock(tx, paymentId);
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (p.status !== 'success' || !p.creditedAt || !p.customerId) throw conflict('PAYMENT_NOT_REVERSIBLE', 'Only credited payments can be reversed');
      const remaining = (p.amountReceived ?? p.amount) - (await this.reversed(tx, p.id));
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
      const selfApproved = await this.assertMayApprove(tx, staff, r.requestedById);
      const p = await this.ledger.lock(tx, r.paymentId);
      if (!p) throw conflict('PAYMENT_NOT_REVERSIBLE', 'Payment not found');
      const received = p.amountReceived ?? p.amount;
      const total = (await this.reversed(tx, p.id)) + r.amount;
      if (total > received) throw conflict('REVERSAL_AMOUNT_INVALID', `Only KES ${received - total + r.amount} of this payment is left to refund`);
      await this.post(tx, p, r, total, staff.id, selfApproved);
      const [u] = await tx
        .update(reversalRequests)
        .set({ status: 'approved', decidedById: staff.id, decidedAt: new Date(), decisionNote: note ?? null, selfApproved })
        .where(eq(reversalRequests.id, r.id))
        .returning();
      return toReversalDto(u);
    });
  }

  /**
   * The provider took money back after the payment was credited. The same reversal is applied once,
   * and never more than was received. `amount` null means all that is left.
   */
  async applyProviderReversal(tx: Tx, paymentId: string, input: { reference: string; amount: number | null; reason: string }, n: PaymentNotices): Promise<boolean> {
    const p = await this.ledger.lock(tx, paymentId);
    if (!p?.creditedAt) return false;
    const requests = await tx.select().from(reversalRequests).where(eq(reversalRequests.paymentId, p.id)).for('update');
    if (requests.some((r) => r.providerReference === input.reference)) return false;
    const received = p.amountReceived ?? p.amount;
    const done = await this.reversed(tx, p.id);
    const now = new Date();
    // A refund that staff approved and then made at the provider: this message completes it.
    const own = requests.find((r) => r.status === 'approved' && (input.amount === null || r.amount === input.amount));
    if (own) {
      await tx.update(reversalRequests).set({ status: 'completed', completedAt: now, completionReference: input.reference, providerReference: input.reference }).where(eq(reversalRequests.id, own.id));
      await this.ledger.event(tx, p, 'reversal_completed', p.status, { reversalId: own.id, reference: input.reference });
      return true;
    }
    const amount = Math.min(input.amount ?? received, received - done);
    if (amount <= 0) return false;
    const values = { status: 'completed' as const, decidedAt: now, completedAt: now, completionReference: input.reference, providerReference: input.reference };
    // Asked for but not decided yet, and the provider has already done it.
    const asked = requests.find((r) => r.status === 'requested' && r.amount === amount);
    const [r] = asked
      ? await tx.update(reversalRequests).set({ ...values, decisionNote: 'Already made by the provider' }).where(eq(reversalRequests.id, asked.id)).returning()
      : await tx
          .insert(reversalRequests)
          .values({ ...values, tenantId: p.tenantId, paymentId: p.id, amount, reason: input.reason, source: 'provider' })
          .returning();
    await this.debit(tx, p, r, null);
    const full = done + amount >= received;
    if (full) await tx.update(payments).set({ status: 'reversed' }).where(eq(payments.id, p.id));
    await this.ledger.event(tx, p, 'provider_reversal', full ? 'reversed' : p.status, { reversalId: r.id, amount, reference: input.reference });
    if (full) await this.hooks.emitReversed(tx, { ...p, status: 'reversed' });
    const code = p.providerReceipt ?? p.id.slice(0, 8);
    n.isp.push({
      key: `provider-reversal:${r.id}`,
      subject: `KES ${amount} of payment ${code} was taken back`,
      text: `The payment provider reversed KES ${amount} of payment ${code} (KES ${received}). NetPort has taken the same amount off the customer's credit. Their service was not changed: if it should end, please do that on the customer's page.`,
    });
    return true;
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
