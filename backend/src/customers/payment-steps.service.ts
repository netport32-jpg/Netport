import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { BillingService } from '../billing/billing.service';
import { staffMustLift } from '../billing/suspension';
import { notFound } from '../common/errors';
import { DatabaseService, type Tx } from '../database/database.service';
import { accessCommands, customerCredits, customers, invoices, paymentDecisions, payments, plans, reversalRequests, subscriptions } from '../database/schema';
import { PaymentLedger, type PaymentRow } from '../payments/payment-ledger.service';
import { paymentSteps, type PaymentFacts, type PaymentStep } from './payment-steps';

export interface PaymentStepsView {
  paymentId: string;
  steps: PaymentStep[];
  /** Said above the steps, when this is the same money as another payment. */
  note: string | null;
}

/** What became of one payment, read from the records it left. Changes nothing. */
@Injectable()
export class PaymentStepsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly billing: BillingService,
  ) {}

  /** `customerId` limits it to payments whose money that customer has, in the customer's words. */
  async view(paymentId: string, customerId?: string): Promise<PaymentStepsView> {
    return this.db.tx(async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId));
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      const holder = await this.ledger.holder(tx, p);
      if (customerId && holder !== customerId) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (p.status === 'duplicate' && p.duplicateOfId) {
        const [first] = await tx.select().from(payments).where(eq(payments.id, p.duplicateOfId));
        const firstHolder = first ? await this.ledger.holder(tx, first) : null;
        if (first && (!customerId || firstHolder === customerId)) {
          const code = first.providerReceipt ? ` ${first.providerReceipt}` : '';
          return { paymentId, steps: await this.steps(tx, first, firstHolder, !customerId), note: `This is the same money as payment${code}. It is counted once.` };
        }
        // The other record is on someone else's account: the customer hears only that this one does not count.
        return { paymentId, steps: [], note: 'This payment code was already used, so it does not count. Contact your provider if that is wrong.' };
      }
      return { paymentId, steps: await this.steps(tx, p, holder, !customerId), note: null };
    });
  }

  private async steps(tx: Tx, p: PaymentRow, holder: string | null, staff: boolean): Promise<PaymentStep[]> {
    const [moved] = await tx
      .select({ id: paymentDecisions.id, at: paymentDecisions.createdAt })
      .from(paymentDecisions)
      .where(and(eq(paymentDecisions.paymentId, p.id), eq(paymentDecisions.kind, 'moved')))
      .orderBy(desc(paymentDecisions.createdAt))
      .limit(1);
    const [back] =
      p.status === 'reversed'
        ? await tx.select({ at: reversalRequests.decidedAt, made: reversalRequests.createdAt }).from(reversalRequests).where(eq(reversalRequests.paymentId, p.id)).orderBy(desc(reversalRequests.createdAt)).limit(1)
        : [];
    const creditedAt = moved?.at ?? p.creditedAt;
    return paymentSteps(
      {
        status: p.status,
        method: p.method,
        createdAt: p.createdAt,
        paidAt: p.paidAt,
        // A typed claim has an amount too, but nobody confirmed it: only the provider fills in this one.
        amountKnown: p.amountReceived !== null || (p.method === 'c2b' && !!p.providerReceipt),
        failureReason: p.failureReason,
        typedAccount: p.accountReference,
        held: !!p.heldAgainstId && p.status === 'pending_approval',
        hasCustomer: !!holder,
        reseller: !!p.resellerId,
        creditedAt,
        movedAt: moved?.at ?? null,
        reversedAt: back?.at ?? back?.made ?? null,
        service: holder && creditedAt && p.status === 'success' ? await this.service(tx, holder, moved ? { decisionId: moved.id } : { paymentId: p.id }, creditedAt) : null,
      },
      staff,
    );
  }

  private async service(tx: Tx, customerId: string, line: { paymentId?: string; decisionId?: string }, creditedAt: Date): Promise<PaymentFacts['service']> {
    const [c] = await tx.select().from(customers).where(eq(customers.id, customerId));
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.customerId, customerId));
    // The ledger line's own time: a package bought in the same moment has exactly the same one.
    const [credit] = await tx
      .select({ at: customerCredits.createdAt })
      .from(customerCredits)
      .where(and(eq(customerCredits.customerId, customerId), line.decisionId ? eq(customerCredits.decisionId, line.decisionId) : and(eq(customerCredits.paymentId, line.paymentId!), eq(customerCredits.kind, 'payment'))));
    const since = credit?.at ?? creditedAt;
    const [bought] = await tx
      .select({ at: customerCredits.createdAt })
      .from(customerCredits)
      .where(and(eq(customerCredits.customerId, customerId), eq(customerCredits.kind, 'invoice_settlement'), gte(customerCredits.createdAt, since)))
      .orderBy(asc(customerCredits.createdAt))
      .limit(1);
    const now = new Date();
    const live = !!sub && sub.status === 'active' && !!sub.expiresAt && sub.expiresAt > now;
    // The newest word about each line since the purchase: a retry that worked replaces the failure.
    const commands = bought
      ? await tx
          .selectDistinctOn([accessCommands.targetId], { status: accessCommands.status, at: accessCommands.createdAt, appliedAt: accessCommands.appliedAt, error: accessCommands.lastError })
          .from(accessCommands)
          .where(and(eq(accessCommands.customerId, customerId), eq(accessCommands.action, 'restore'), gte(accessCommands.createdAt, sql`${bought.at}::timestamptz - interval '1 second'`)))
          .orderBy(accessCommands.targetId, desc(accessCommands.createdAt))
      : [];
    return {
      onHold: c && staffMustLift(c) ? c.suspensionReason : null,
      boughtAt: bought?.at ?? null,
      hasPackage: !!sub && sub.status !== 'cancelled',
      live,
      paused: sub?.status === 'paused',
      expiresAt: sub?.expiresAt ?? null,
      missingKes: !bought && !live && sub ? Math.max(0, (await this.nextPrice(tx, customerId, sub.planId)) - (await this.billing.balance(tx, customerId))) : 0,
      commands,
    };
  }

  /** What the customer is asked to pay now: open bills, or else the package's price. */
  private async nextPrice(tx: Tx, customerId: string, planId: string): Promise<number> {
    const [open] = await tx
      .select({ n: sql<number>`coalesce(sum(${invoices.amount}), 0)::int` })
      .from(invoices)
      .where(and(eq(invoices.customerId, customerId), inArray(invoices.status, ['open'])));
    if (open.n > 0) return open.n;
    const [plan] = await tx.select({ price: plans.price }).from(plans).where(eq(plans.id, planId));
    return plan?.price ?? 0;
  }
}
