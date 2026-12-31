import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { conflict, notFound } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { offsetOf, paged } from '../common/pagination';
import { DatabaseService } from '../database/database.service';
import { customerCredits, customers, paymentDecisions, payments, reversalRequests } from '../database/schema';
import { BillingService } from '../billing/billing.service';
import { PaymentLedger, noNotices } from './payment-ledger.service';
import { PaymentMatching } from './payment-matching.service';
import { toPaymentDto } from './payment.dto';

const HELD_ALERT_MS = 24 * 3_600_000;
const HELD = and(eq(payments.status, 'pending_approval'), isNotNull(payments.heldAgainstId));

/** Decisions a person makes about a payment. Each one is a new line that nobody can change. */
@Injectable()
export class PaymentDecisionsService {
  private readonly logger = new Logger(PaymentDecisionsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly matching: PaymentMatching,
    private readonly billing: BillingService,
  ) {}

  /** Payments received that may be repeats, oldest first, each with the payment it resembles. */
  async listHeld(q: { page: number; limit: number }) {
    return this.db.tx(async (tx) => {
      const first = alias(payments, 'first');
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(payments).where(HELD);
      const rows = await tx
        .select({ p: payments, first, customerName: customers.fullName, accountNumber: customers.accountNumber })
        .from(payments)
        .innerJoin(first, eq(first.id, payments.heldAgainstId))
        .leftJoin(customers, eq(customers.id, payments.customerId))
        .where(HELD)
        .orderBy(asc(payments.heldAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({ ...toPaymentDto(r.p), customerName: r.customerName, customerAccountNumber: r.accountNumber, heldAgainst: toPaymentDto(r.first) })),
        total,
        q,
      );
    });
  }

  /** `separate`: the customer paid twice, credit this one too. `same`: it is the first payment, which gets the code. */
  async decideHeld(staff: StaffPrincipal, id: string, input: { decision: 'separate' | 'same'; note?: string }) {
    const notices = noNotices();
    const dto = await this.db.tx(async (tx) => {
      const [seen] = await tx.select({ against: payments.heldAgainstId }).from(payments).where(eq(payments.id, id));
      if (!seen) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      // The first payment is locked before the held one, as when its code arrives.
      const first = seen.against ? await this.ledger.lock(tx, seen.against) : undefined;
      const p = await this.ledger.lock(tx, id);
      if (!first || !p || p.status !== 'pending_approval' || p.heldAgainstId !== first.id) throw conflict('PAYMENT_NOT_HELD', 'This payment was already decided');
      if (input.decision === 'same') {
        if (first.providerReceipt || !p.providerReceipt) throw conflict('PAYMENT_NOT_HELD', 'The first payment has its own code, so these are two payments');
        const code = p.providerReceipt;
        await this.matching.decide(tx, p, 'held_same', first.id, staff.id, input.note ?? null);
        const closed = await this.ledger.closeAsDuplicate(tx, p, first.id, code, 'held_same');
        await this.matching.addCode(tx, first, code, p.amountReceivedCents, notices);
        return toPaymentDto(closed);
      }
      await this.matching.decide(tx, p, 'held_separate', first.id, staff.id, input.note ?? null);
      const r = await this.ledger.confirm(tx, p.id, { amountReceived: p.amountReceived ?? p.amount, approvedById: staff.id });
      if (r.outcome !== 'credited') throw conflict('PAYMENT_NOT_CREDITABLE', r.outcome === 'not_creditable' ? r.reason : 'Already credited');
      notices.credited.push(r);
      return toPaymentDto(r.payment);
    });
    await this.ledger.deliver(staff.tenantId, notices);
    return dto;
  }

  /**
   * Gives a credited payment to the right customer: a minus line for one and a plus line for the
   * other, saved together. The payment itself is not edited.
   */
  async move(staff: StaffPrincipal, id: string, input: { customerId: string; reason: string; fromCustomerId?: string }) {
    return this.db.tx(async (tx) => {
      const p = await this.ledger.lock(tx, id);
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      const from = await this.ledger.holder(tx, p);
      if (p.status !== 'success' || !p.creditedAt || !from) throw conflict('PAYMENT_NOT_MOVABLE', 'Only a credited payment can be moved');
      if (from === input.customerId) throw conflict('PAYMENT_ALREADY_THERE', 'This customer already has the payment');
      if (input.fromCustomerId && input.fromCustomerId !== from) throw conflict('PAYMENT_ALREADY_MOVED', 'Someone else has just moved this payment');
      const refunds = await tx.select({ amount: reversalRequests.amount, status: reversalRequests.status }).from(reversalRequests).where(eq(reversalRequests.paymentId, p.id));
      if (refunds.some((r) => r.status === 'requested')) throw conflict('REVERSAL_OPEN', 'Decide on the refund request for this payment first');
      const amount = (p.amountReceived ?? p.amount) - refunds.filter((r) => r.status !== 'rejected').reduce((s, r) => s + r.amount, 0);
      for (const c of [from, input.customerId].sort()) await this.ledger.lockCustomer(tx, c);
      const [to] = await tx.select({ id: customers.id, account: customers.accountNumber }).from(customers).where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt)));
      if (!to) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const [decision] = await tx
        .insert(paymentDecisions)
        .values({ tenantId: p.tenantId, paymentId: p.id, kind: 'moved', fromCustomerId: from, toCustomerId: to.id, amount, decidedById: staff.id, reason: input.reason })
        .returning();
      const line = { tenantId: p.tenantId, kind: 'transfer' as const, paymentId: p.id, decisionId: decision.id, createdById: staff.id };
      const code = p.providerReceipt ?? p.id.slice(0, 8);
      await tx.insert(customerCredits).values([
        { ...line, customerId: from, amount: -amount, note: `Payment ${code} moved to the right customer` },
        { ...line, customerId: to.id, amount, note: `Payment ${code} moved from another customer` },
      ]);
      await this.ledger.event(tx, p, 'moved', p.status, { decisionId: decision.id, from, to: to.id, amount, by: staff.id });
      await this.billing.settle(tx, p.tenantId, to.id);
      return { ...toPaymentDto(p), movedToCustomerId: to.id };
    });
  }

  /** Held for a day without a decision: the ISP is told, once for each payment. */
  async alertHeld(now = new Date()): Promise<number> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: payments.id, tenantId: payments.tenantId, code: payments.providerReceipt, amount: payments.amount, name: customers.fullName })
        .from(payments)
        .leftJoin(customers, eq(customers.id, payments.customerId))
        .where(and(HELD, isNull(payments.heldAlertedAt), lt(payments.heldAt, new Date(now.getTime() - HELD_ALERT_MS))))
        .orderBy(asc(payments.heldAt))
        .limit(200),
    );
    for (const tenantId of new Set(rows.map((r) => r.tenantId))) {
      const mine = rows.filter((r) => r.tenantId === tenantId);
      await this.ledger.deliver(tenantId, {
        credited: [],
        isp: [
          {
            key: `payments-held:${mine[0].id}`,
            subject: `${mine.length === 1 ? 'A payment is' : `${mine.length} payments are`} waiting for your decision`,
            text: [
              'This money was received but not credited to anyone, because it may be a payment that was already counted. Please open Payments, Possible repeats, and choose for each one.',
              mine.map((r) => `${r.code ?? 'no code'}: KES ${r.amount}, ${r.name ?? 'unknown customer'}`).join('\n'),
            ].join('\n\n'),
          },
        ],
      });
      await this.db.withTenant(tenantId, (tx) => tx.update(payments).set({ heldAlertedAt: now }).where(inArray(payments.id, mine.map((r) => r.id))));
    }
    if (rows.length) this.logger.log({ payments: rows.length }, 'Told ISPs about held payments');
    return rows.length;
  }

  /**
   * After a customer's personal data is erased, their payments lose the name and phone too. Codes,
   * amounts and dates stay: they are the ISP's financial record.
   */
  async erasePayers(now = new Date()): Promise<number> {
    const res = await this.db.asSystem((tx) =>
      tx.execute(sql`
        with gone as (
          update payments p set phone = null, payer_name = null, raw = p.raw - 'c2b', updated_at = now()
          from customers c
          where c.id = p.customer_id and c.erased_at >= ${new Date(now.getTime() - 2 * 86_400_000)}
            and (p.phone is not null or p.payer_name is not null or p.raw ? 'c2b')
          returning p.id, p.tenant_id, p.status)
        insert into payment_events (tenant_id, payment_id, type, from_status, to_status)
        select tenant_id, id, 'personal_data_removed', status, status from gone`),
    );
    return res.rowCount ?? 0;
  }
}
