import { Injectable, Logger } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customerCredits, customers, paymentEvents, payments, type PaymentStatus } from '../database/schema';
import { BillingService, type SettlementResult } from '../billing/billing.service';
import { MessagingService } from '../messaging/messaging.service';
import { PaymentHooks } from './payment-hooks';

export type PaymentRow = typeof payments.$inferSelect;

export interface ConfirmDetails {
  amountReceived: number;
  receipt?: string | null;
  phone?: string | null;
  payerName?: string | null;
  paidAt?: Date;
  approvedById?: string | null;
  raw?: Record<string, unknown>;
  /** Assign the payment to this customer before crediting (staff allocation of unmatched C2B). */
  customerId?: string;
}

export type ConfirmOutcome =
  | { outcome: 'credited'; payment: PaymentRow; settlement: SettlementResult }
  | { outcome: 'duplicate'; payment: PaymentRow; duplicateOf?: string }
  | { outcome: 'not_creditable'; payment: PaymentRow; reason: string };

/** Statuses from which a provider-confirmed success may still be credited (late callbacks included). */
const CREDITABLE: PaymentStatus[] = ['pending', 'processing', 'pending_approval', 'failed', 'cancelled', 'expired'];

/**
 * The single path by which money reaches a customer's ledger. Guarantees:
 *  - a payment row is credited at most once (row lock + credited_at + unique ledger index);
 *  - a provider receipt is credited at most once per tenant (unique index + pre-check);
 *  - service extends only through BillingService.settle (full invoice payment).
 */
@Injectable()
export class PaymentLedger {
  private readonly logger = new Logger(PaymentLedger.name);

  constructor(
    private readonly billing: BillingService,
    private readonly hooks: PaymentHooks,
    private readonly messaging: MessagingService,
    private readonly db: DatabaseService,
  ) {}

  async lock(tx: Tx, paymentId: string): Promise<PaymentRow | undefined> {
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for('update');
    return p;
  }

  async event(tx: Tx, p: PaymentRow, type: string, toStatus: PaymentStatus | null, data?: Record<string, unknown>) {
    await tx.insert(paymentEvents).values({ tenantId: p.tenantId, paymentId: p.id, type, fromStatus: p.status, toStatus, data });
  }

  /** Transition a non-final payment to a failure state. No-op on final states. */
  async fail(tx: Tx, paymentId: string, status: 'failed' | 'cancelled' | 'expired', reason: string, raw?: Record<string, unknown>) {
    const p = await this.lock(tx, paymentId);
    if (!p || !['pending', 'processing'].includes(p.status)) return p;
    const [updated] = await tx
      .update(payments)
      .set({ status, failureReason: reason, raw: raw ? { ...(p.raw ?? {}), ...raw } : p.raw })
      .where(eq(payments.id, p.id))
      .returning();
    await this.event(tx, p, status, status, { reason });
    return updated;
  }

  async confirm(tx: Tx, paymentId: string, d: ConfirmDetails): Promise<ConfirmOutcome> {
    const p = await this.lock(tx, paymentId);
    if (!p) throw new Error(`Payment ${paymentId} not found in tenant scope`);
    if (p.creditedAt || p.status === 'reversed' || p.status === 'success') return { outcome: 'duplicate', payment: p };
    if (!CREDITABLE.includes(p.status)) {
      return { outcome: 'not_creditable', payment: p, reason: `status ${p.status}` };
    }
    if (!Number.isInteger(d.amountReceived) || d.amountReceived <= 0) {
      return { outcome: 'not_creditable', payment: p, reason: 'non-positive amount' };
    }
    const customerId = d.customerId ?? p.customerId;
    if (!customerId) return { outcome: 'not_creditable', payment: p, reason: 'no customer allocated' };

    const receipt = d.receipt ?? p.providerReceipt;
    if (receipt && receipt !== p.providerReceipt) {
      const [other] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.tenantId, p.tenantId), eq(payments.provider, p.provider), eq(payments.providerReceipt, receipt), ne(payments.id, p.id)))
        .for('update');
      if (other) {
        // Same M-Pesa transaction already recorded (e.g. C2B confirmation arrived before the STK callback).
        const [updated] = await tx
          .update(payments)
          .set({
            status: 'success',
            amountReceived: d.amountReceived,
            paidAt: d.paidAt ?? new Date(),
            failureReason: null,
            raw: { ...(p.raw ?? {}), duplicateOf: other.id, receipt },
          })
          .where(eq(payments.id, p.id))
          .returning();
        await this.event(tx, p, 'duplicate_receipt', 'success', { receipt, duplicateOf: other.id });
        if (!other.customerId && !other.creditedAt && other.status === 'pending_approval') {
          await this.confirm(tx, other.id, { amountReceived: other.amountReceived ?? d.amountReceived, customerId });
        }
        return { outcome: 'duplicate', payment: updated, duplicateOf: other.id };
      }
    }

    const now = new Date();
    const [updated] = await tx
      .update(payments)
      .set({
        customerId,
        status: 'success',
        amountReceived: d.amountReceived,
        providerReceipt: receipt,
        phone: d.phone ?? p.phone,
        payerName: d.payerName ?? p.payerName,
        paidAt: d.paidAt ?? p.paidAt ?? now,
        failureReason: null,
        approvedById: d.approvedById ?? p.approvedById,
        approvedAt: d.approvedById ? now : p.approvedAt,
        creditedAt: now,
        raw: d.raw ? { ...(p.raw ?? {}), ...d.raw } : p.raw,
      })
      .where(eq(payments.id, p.id))
      .returning();

    const inserted = await tx
      .insert(customerCredits)
      .values({
        tenantId: p.tenantId,
        customerId,
        amount: d.amountReceived,
        kind: 'payment',
        paymentId: p.id,
        note: receipt ? `Payment ${receipt}` : 'Payment',
        createdById: d.approvedById ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: customerCredits.id });
    if (inserted.length === 0) {
      this.logger.warn({ paymentId: p.id }, 'Ledger entry already existed for payment');
    }

    await this.event(tx, p, p.status === 'expired' ? 'late_success' : 'credited', 'success', {
      amountReceived: d.amountReceived,
      requested: p.amount,
      receipt,
    });
    const settlement = await this.billing.settle(tx, p.tenantId, customerId);
    await this.hooks.emitCredited(tx, updated);
    return { outcome: 'credited', payment: updated, settlement };
  }

  /** Call after the crediting transaction committed. */
  async notifyCredited(result: ConfirmOutcome): Promise<void> {
    if (result.outcome !== 'credited' || !result.payment.customerId) return;
    const p = result.payment;
    try {
      const [c] = await this.billingCustomerPhone(p);
      const amountStr = (p.amountReceived ?? p.amount).toLocaleString('en-KE');
      await this.messaging.notifyTemplated({
        tenantId: p.tenantId,
        customerId: p.customerId!,
        eventKey: 'payment_success',
        vars: {
          name: c?.fullName?.split(/\s+/)[0] ?? 'there',
          plan: 'your plan',
          amount: amountStr,
          account: c?.accountNumber ?? '',
          paybill: '',
          due_date: '',
        },
        href: '/app/payments',
        dedupeKey: `payment:${p.id}`,
        smsTo: c?.phone ?? null,
      });
    } catch (err) {
      this.logger.error({ err, paymentId: p.id }, 'Payment notification failed');
    }
  }

  private billingCustomerPhone(p: PaymentRow) {
    return this.db.withTenant(p.tenantId, (tx) =>
      tx
        .select({ phone: customers.phone, fullName: customers.fullName, accountNumber: customers.accountNumber })
        .from(customers)
        .where(eq(customers.id, p.customerId!)),
    );
  }
}
