import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, isNull, ne } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customerCredits, customers, paymentDecisions, paymentEvents, payments, tenants, type PaymentProvider, type PaymentStatus } from '../database/schema';
import { BillingService, type SettlementResult } from '../billing/billing.service';
import { MessagingService } from '../messaging/messaging.service';
import { tenantUrl } from '../tenancy/portal-url';
import { PaymentHooks } from './payment-hooks';

export type PaymentRow = typeof payments.$inferSelect;

export interface ConfirmDetails {
  /** Whole shillings: what the customer is credited. */
  amountReceived: number;
  /** The exact amount the provider reported. */
  amountCents?: number | null;
  /** The provider's own code. A typed code is never passed here: approving uses the claim's. */
  receipt?: string | null;
  phone?: string | null;
  payerName?: string | null;
  paidAt?: Date;
  approvedById?: string | null;
  raw?: Record<string, unknown>;
  /** Assign the payment to this customer before crediting (staff allocation of unmatched C2B). */
  customerId?: string;
  /** Another system vouches for its typed code, as a staff approval does. */
  vouched?: boolean;
}

/** What to tell people once the transaction is saved. */
export interface PaymentNotices {
  credited: ConfirmOutcome[];
  /** Emails to the ISP; `key` sends each one once. */
  isp: { key: string; subject: string; text: string }[];
}
export const noNotices = (): PaymentNotices => ({ credited: [], isp: [] });

/**
 * The exact amount, and the whole shillings of it that are credited. Balances are in whole
 * shillings; the rest is kept and shown, and never rounded up into money that did not arrive.
 */
export function splitAmount(value: unknown): { amount: number; cents: number } {
  const cents = Math.round(Number(value) * 100);
  return { amount: Math.floor(cents / 100), cents };
}

/** Credited on a typed code that staff or another system vouched for; the provider has not named it yet. */
export const isVouched = (p: PaymentRow) =>
  !!p.creditedAt && !!p.providerReceipt && (p.method === 'claim' || p.method === 'manual') && !p.raw?.providerConfirmed && !p.raw?.statementVerified;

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
 *  - a typed code reserves nothing until someone vouches for it, and gives way to the real payment;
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

  /**
   * Taken before any new row that points at the customer, so that two payments of one customer wait
   * for each other instead of blocking each other. Always after locking the payment.
   */
  async lockCustomer(tx: Tx, customerId: string): Promise<void> {
    await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId)).for('no key update');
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

  /** The payment that carries this provider code, locked. */
  async byCode(tx: Tx, tenantId: string, provider: PaymentProvider, code: string, exceptId?: string): Promise<PaymentRow | undefined> {
    const [p] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.provider, provider), eq(payments.providerReceipt, code), exceptId ? ne(payments.id, exceptId) : undefined))
      .for('update');
    return p;
  }

  /** Claims and typed payments with this code that nobody has decided on, locked. */
  waitingClaims(tx: Tx, tenantId: string, provider: PaymentProvider, code: string): Promise<PaymentRow[]> {
    return tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.provider, provider),
          eq(payments.claimedReference, code),
          eq(payments.status, 'pending_approval'),
          isNull(payments.providerReceipt),
          isNull(payments.creditedAt),
        ),
      )
      .orderBy(asc(payments.createdAt), asc(payments.id))
      .for('update');
  }

  /** Closes a payment that is the same money as `first`. It keeps its details and is never credited. */
  async closeAsDuplicate(tx: Tx, p: PaymentRow, first: string, code: string | null, why: string): Promise<PaymentRow> {
    const [updated] = await tx
      .update(payments)
      .set({ status: 'duplicate', duplicateOfId: first, providerReceipt: null, failureReason: null, raw: code ? { ...(p.raw ?? {}), receipt: code } : p.raw })
      .where(eq(payments.id, p.id))
      .returning();
    await this.event(tx, p, why, 'duplicate', { receipt: code, duplicateOf: first });
    return updated;
  }

  /** The code of a credited payment is known: claims that name it have their answer. */
  async closeClaims(tx: Tx, credited: PaymentRow, code: string): Promise<void> {
    for (const w of await this.waitingClaims(tx, credited.tenantId, credited.provider, code)) {
      if (w.id === credited.id) continue;
      if (w.customerId === credited.customerId) {
        await this.closeAsDuplicate(tx, w, credited.id, code, 'claim_closed');
      } else if (!isVouched(credited)) {
        const reason = 'This code belongs to a payment on another account';
        await tx.update(payments).set({ status: 'failed', failureReason: reason }).where(eq(payments.id, w.id));
        await this.event(tx, w, 'claim_closed', 'failed', { reason, receipt: code });
      }
    }
  }

  /** The customer who has this payment's money now: staff may have moved it since. */
  async holder(tx: Tx, p: PaymentRow): Promise<string | null> {
    const [moved] = await tx
      .select({ to: paymentDecisions.toCustomerId })
      .from(paymentDecisions)
      .where(and(eq(paymentDecisions.paymentId, p.id), eq(paymentDecisions.kind, 'moved')))
      .orderBy(desc(paymentDecisions.createdAt))
      .limit(1);
    return moved?.to ?? p.customerId;
  }

  async confirm(tx: Tx, paymentId: string, d: ConfirmDetails): Promise<ConfirmOutcome> {
    let p = await this.lock(tx, paymentId);
    if (!p) throw new Error(`Payment ${paymentId} not found in tenant scope`);
    if (p.creditedAt || p.status === 'reversed' || p.status === 'success' || p.status === 'duplicate') return { outcome: 'duplicate', payment: p };
    if (!CREDITABLE.includes(p.status)) {
      return { outcome: 'not_creditable', payment: p, reason: `status ${p.status}` };
    }
    if (!Number.isInteger(d.amountReceived) || d.amountReceived <= 0) {
      return { outcome: 'not_creditable', payment: p, reason: 'non-positive amount' };
    }
    const customerId = d.customerId ?? p.customerId;
    if (!customerId) return { outcome: 'not_creditable', payment: p, reason: 'no customer allocated' };

    const receipt = d.receipt ?? p.providerReceipt ?? (d.approvedById || d.vouched ? p.claimedReference : null);
    if (receipt && receipt !== p.providerReceipt) {
      const other = await this.byCode(tx, p.tenantId, p.provider, receipt, p.id);
      if (other && !other.creditedAt && d.receipt) {
        // The provider says this payment has that code, so the one that was waiting under it is the same money.
        await this.closeAsDuplicate(tx, other, p.id, receipt, 'duplicate_receipt');
        p = { ...p, payerName: p.payerName ?? other.payerName, raw: { ...(other.raw ?? {}), ...(p.raw ?? {}) } };
      } else if (other && !other.creditedAt) {
        if (other.heldAgainstId && other.status === 'pending_approval') return { outcome: 'not_creditable', payment: p, reason: 'This payment may be a repeat. Decide on it under Possible repeats' };
        if (other.customerId && other.customerId !== customerId) return { outcome: 'not_creditable', payment: p, reason: 'This code belongs to a payment waiting for another customer' };
        // The real payment was waiting for a customer: that one is credited, and the claim is closed against it.
        const r = await this.confirm(tx, other.id, { amountReceived: other.amountReceived ?? d.amountReceived, customerId, approvedById: d.approvedById, raw: d.raw });
        if (r.outcome !== 'credited') return r;
        if ((await this.lock(tx, p.id))?.status !== 'duplicate') await this.closeAsDuplicate(tx, p, other.id, receipt, 'duplicate_receipt');
        return r;
      } else if (other) {
        // Already credited. A claim by someone else stays open, because staff must look at it.
        const same = (await this.holder(tx, other)) === customerId || other.customerId === customerId;
        const closed = same || d.receipt ? await this.closeAsDuplicate(tx, p, other.id, receipt, 'duplicate_receipt') : p;
        return { outcome: 'duplicate', payment: closed, duplicateOf: other.id };
      }
    }

    await this.lockCustomer(tx, customerId);
    const now = new Date();
    const [updated] = await tx
      .update(payments)
      .set({
        customerId,
        status: 'success',
        amountReceived: d.amountReceived,
        amountReceivedCents: d.amountCents ?? p.amountReceivedCents,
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
    if (receipt) await this.closeClaims(tx, updated, receipt);
    const settlement = await this.billing.settle(tx, p.tenantId, customerId);
    await this.hooks.emitCredited(tx, updated);
    return { outcome: 'credited', payment: updated, settlement };
  }

  /** Call after the transaction that filled `n` committed. */
  async deliver(tenantId: string, n: PaymentNotices): Promise<void> {
    for (const c of n.credited) await this.notifyCredited(c);
    if (!n.isp.length) return;
    try {
      const [t] = await this.db.asSystem((tx) => tx.select({ to: tenants.ownerEmail, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)));
      if (!t) return;
      for (const m of n.isp) {
        await this.messaging.queueEmail({ to: t.to, subject: m.subject, text: `${m.text}\n\n${tenantUrl(t.slug, '/admin/payments')}` }, m.key, { tenantId, messageClass: 'staff' });
      }
    } catch (err) {
      this.logger.error({ err, tenantId }, 'Payment message to the ISP failed');
    }
  }

  /** Call after the crediting transaction committed. */
  async notifyCredited(result: ConfirmOutcome): Promise<void> {
    if (result.outcome !== 'credited' || !result.payment.customerId) return;
    const p = result.payment;
    try {
      const [c] = await this.billingCustomerPhone(p);
      const amountStr = (p.amountReceived ?? p.amount).toLocaleString('en-KE');
      const s = result.settlement;
      const left = s.extended || s.restoredAccess ? null : await this.db.withTenant(p.tenantId, (tx) => this.billing.leftToPay(tx, p.customerId!));
      // Money that settled a debt of someone still online is a normal receipt, not part of the next package.
      if (left && left.amount > 0 && (left.dueNow || !s.paidInvoiceIds.length)) {
        const received = `We received KES ${amountStr}. KES ${left.amount.toLocaleString('en-KE')} is left to pay${left.planName ? ` for ${left.planName}` : ''}.`;
        await this.messaging.notifyCustomer({
          tenantId: p.tenantId,
          customerId: p.customerId!,
          type: 'payment',
          title: 'Part payment received',
          body: `${received} Your money is safe on your account.`,
          smsBody: `${received}${c?.accountNumber ? ` Account ${c.accountNumber}.` : ''}`,
          href: '/app/subscription',
          dedupeKey: `payment:${p.id}`,
          smsTo: c?.phone ?? null,
          messageClass: 'lifecycle',
        });
        return;
      }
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
