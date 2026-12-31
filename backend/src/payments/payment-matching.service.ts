import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { customers, paymentDecisions, paymentRules, payments, type PaymentProvider, type RepeatCheck } from '../database/schema';
import { PaymentLedger, isVouched, type PaymentNotices, type PaymentRow } from './payment-ledger.service';

/** An equal payment this long before or after one without a code may be the same money. */
const REPEAT_BEFORE_MS = 30 * 60_000;
const REPEAT_AFTER_MS = 24 * 3_600_000;

export const normalizeAccountRef = (s: string | undefined) => (s ?? '').replace(/\s+/g, '').toUpperCase();

/** A payment the provider reported with its code. */
export interface ReportedPayment {
  tenantId: string;
  provider: PaymentProvider;
  code: string;
  amount: number;
  cents: number;
  /** Null when a file gives no date: then any equal payment without a code may be the same one. */
  paidAt: Date | null;
  collectionAccountId?: string;
}

/**
 * Which payment is which. Only the provider's code identifies one; amount, phone and time can
 * raise a question for staff and never answer it.
 */
@Injectable()
export class PaymentMatching {
  constructor(private readonly ledger: PaymentLedger) {}

  /** How this ISP treats an equal payment while the first has no code. */
  async repeatCheck(tx: Tx, tenantId: string): Promise<RepeatCheck> {
    const [r] = await tx.select({ mode: paymentRules.repeatCheck }).from(paymentRules).where(eq(paymentRules.tenantId, tenantId));
    return r?.mode ?? 'off';
  }

  async customerByRef(tx: Tx, ref: string): Promise<string | null> {
    if (!ref) return null;
    const [c] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(sql`upper(${customers.accountNumber}) = ${ref}`, isNull(customers.deletedAt)))
      .limit(1);
    return c?.id ?? null;
  }

  /** The one customer who claimed this code; null when nobody did, or more than one. */
  soleClaim(claims: PaymentRow[]): PaymentRow | null {
    return claims.length && claims.every((c) => c.customerId === claims[0].customerId) ? claims[0] : null;
  }

  /** A credited payment of the same customer and amount whose code is still unknown, locked. */
  async codelessTwin(tx: Tx, customerId: string, r: Pick<ReportedPayment, 'provider' | 'amount' | 'paidAt' | 'collectionAccountId'>): Promise<PaymentRow | undefined> {
    const [p] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.customerId, customerId),
          eq(payments.provider, r.provider),
          eq(payments.amountReceived, r.amount),
          eq(payments.status, 'success'),
          isNotNull(payments.creditedAt),
          isNull(payments.providerReceipt),
          r.collectionAccountId ? sql`coalesce(${payments.collectionAccountId}, ${r.collectionAccountId}) = ${r.collectionAccountId}` : undefined,
          r.paidAt ? gte(payments.createdAt, new Date(r.paidAt.getTime() - REPEAT_BEFORE_MS)) : undefined,
          r.paidAt ? lte(payments.createdAt, new Date(r.paidAt.getTime() + REPEAT_AFTER_MS)) : undefined,
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(1)
      .for('update');
    return p;
  }

  /** Records a payment that may be the same money as `first`. Nothing is credited until that is known. */
  async hold(tx: Tx, first: PaymentRow, r: ReportedPayment, row: Partial<typeof payments.$inferInsert> & Pick<typeof payments.$inferInsert, 'method'>): Promise<PaymentRow | undefined> {
    await this.ledger.lockCustomer(tx, first.customerId!);
    const [p] = await tx
      .insert(payments)
      .values({
        ...row,
        tenantId: r.tenantId,
        customerId: first.customerId,
        collectionAccountId: r.collectionAccountId,
        provider: r.provider,
        status: 'pending_approval',
        amount: r.amount,
        amountReceived: r.amount,
        amountReceivedCents: r.cents,
        providerReceipt: r.code,
        paidAt: r.paidAt,
        heldAgainstId: first.id,
        heldAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (p) await this.ledger.event(tx, p, 'held', 'pending_approval', { reason: 'possible_repeat', against: first.id, code: r.code });
    return p;
  }

  /** The provider names a code that is already recorded. Money never moves here. */
  async heardAgain(tx: Tx, p: PaymentRow, r: ReportedPayment, customerId: string | null, n: PaymentNotices): Promise<void> {
    if (!isVouched(p)) return;
    // Staff or another system approved a typed code; now the provider confirms that it is real.
    await tx
      .update(payments)
      .set({ amountReceivedCents: r.cents, raw: { ...(p.raw ?? {}), providerConfirmed: true } })
      .where(eq(payments.id, p.id));
    await this.ledger.event(tx, p, 'provider_confirmed', p.status, { code: r.code, amount: r.cents / 100, customerId });
    const wrongCustomer = customerId && customerId !== (await this.ledger.holder(tx, p));
    if (!wrongCustomer && r.amount === p.amountReceived) return;
    n.isp.push({
      key: `payment-mismatch:${p.id}`,
      subject: `Please check payment ${r.code}`,
      text: [
        `Your team approved the code ${r.code} for KES ${p.amountReceived}. The provider now reports that payment as KES ${r.cents / 100}${wrongCustomer ? ', sent to the account number of a different customer' : ''}.`,
        'Nothing was credited a second time.',
        wrongCustomer ? 'If it was approved for the wrong customer, open the payment and choose "Move to another customer".' : 'If the credit is too high or too low, correct it on the customer’s account.',
      ].join('\n\n'),
    });
  }

  /**
   * A payment credited without a code gets one. Whatever was waiting for that answer is settled:
   * the same code means the same money, a different one means another payment.
   */
  async addCode(tx: Tx, first: PaymentRow, code: string, cents: number | null, n: PaymentNotices): Promise<void> {
    const other = await this.ledger.byCode(tx, first.tenantId, first.provider, code, first.id);
    if (other?.creditedAt) {
      await this.ledger.event(tx, first, 'code_conflict', first.status, { code, other: other.id });
      n.isp.push({
        key: `payment-code-twice:${first.id}`,
        subject: `Payment ${code} may be credited twice`,
        text: `The provider gave the code ${code} for a payment of KES ${first.amountReceived} that was already credited, and another credited payment has the same code. Please compare the two. If they are the same money, refund one of them in NetPort.`,
      });
      return;
    }
    if (other) {
      await this.ledger.closeAsDuplicate(tx, other, first.id, code, 'duplicate_receipt');
      if (other.heldAgainstId) await this.decide(tx, other, 'held_same', first.id, null, 'The provider gave the first payment the same code');
    }
    const [named] = await tx
      .update(payments)
      .set({ providerReceipt: code, amountReceivedCents: cents ?? first.amountReceivedCents })
      .where(eq(payments.id, first.id))
      .returning();
    await this.ledger.event(tx, first, 'code_added', first.status, { code });
    await this.ledger.closeClaims(tx, named, code);
    await this.releaseHeld(tx, named, n);
  }

  /** The first payment has its own code now, so payments held against it are separate. */
  private async releaseHeld(tx: Tx, first: PaymentRow, n: PaymentNotices): Promise<void> {
    const held = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.heldAgainstId, first.id), eq(payments.status, 'pending_approval')))
      .orderBy(asc(payments.createdAt))
      .for('update');
    for (const h of held) {
      const twin = await this.codelessTwin(tx, h.customerId!, { provider: h.provider, amount: h.amount, paidAt: h.paidAt, collectionAccountId: h.collectionAccountId ?? undefined });
      if (twin) {
        // Another equal payment still has no code: the question stays open, against that one.
        await tx.update(payments).set({ heldAgainstId: twin.id }).where(eq(payments.id, h.id));
        await this.ledger.event(tx, h, 'held', h.status, { reason: 'possible_repeat', against: twin.id });
        continue;
      }
      await this.decide(tx, h, 'held_separate', first.id, null, 'The first payment has a different code');
      const r = await this.ledger.confirm(tx, h.id, { amountReceived: h.amountReceived ?? h.amount });
      if (r.outcome === 'credited') n.credited.push(r);
    }
  }

  /** One decision for each held payment: the database refuses a second. */
  async decide(tx: Tx, p: PaymentRow, kind: 'held_separate' | 'held_same', firstId: string, staffId: string | null, reason: string | null): Promise<void> {
    await tx.insert(paymentDecisions).values({ tenantId: p.tenantId, paymentId: p.id, kind, relatedPaymentId: firstId, amount: p.amountReceived ?? p.amount, decidedById: staffId, reason });
  }

  /** The waiting prompt this payment answers, by customer and amount, locked. */
  async openPrompt(tx: Tx, customerId: string, r: ReportedPayment): Promise<PaymentRow | undefined> {
    const at = (r.paidAt ?? new Date()).getTime();
    const [p] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.customerId, customerId),
          eq(payments.provider, r.provider),
          eq(payments.method, 'stk'),
          eq(payments.amount, r.amount),
          isNull(payments.providerReceipt),
          isNull(payments.creditedAt),
          ne(payments.status, 'duplicate'),
          gte(payments.createdAt, new Date(at - REPEAT_BEFORE_MS)),
          lte(payments.createdAt, new Date(at + REPEAT_AFTER_MS)),
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(1)
      .for('update');
    return p;
  }
}
