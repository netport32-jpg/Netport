import { Injectable, Logger } from '@nestjs/common';
import type { Tx } from '../database/database.service';
import type { payments } from '../database/schema';
import { WebhookEvents } from '../developer/webhook-events';

export type CreditedPayment = typeof payments.$inferSelect;
export type PaymentCreditedHook = (tx: Tx, payment: CreditedPayment) => Promise<void>;
/** All of a credited payment was taken back: an approved refund, an undone statement import or the provider's own reversal. */
export type PaymentReversedHook = PaymentCreditedHook;

/**
 * Extension point for modules that react to a payment being credited
 * (referral qualification, campaign conversions...). Hooks run inside the
 * crediting transaction; a failing hook is logged and does not block the credit.
 */
@Injectable()
export class PaymentHooks {
  private readonly logger = new Logger(PaymentHooks.name);
  private readonly hooks: { name: string; fn: PaymentCreditedHook }[] = [];
  private readonly reversedHooks: { name: string; fn: PaymentReversedHook }[] = [];

  constructor(webhooks: WebhookEvents) {
    // ISPs' own systems hear about every credited payment (developer webhooks).
    this.onCredited('webhooks', (tx, p) =>
      webhooks.emit(tx, p.tenantId, 'payment.received', {
        id: p.id,
        customer_id: p.customerId,
        invoice_id: p.invoiceId,
        amount: p.amountReceived ?? p.amount,
        currency: p.currency,
        provider: p.provider,
        method: p.method,
        receipt: p.providerReceipt,
        phone: p.phone,
        payer_name: p.payerName,
        paid_at: (p.paidAt ?? p.creditedAt ?? new Date()).toISOString(),
      }),
    );
  }

  onCredited(name: string, fn: PaymentCreditedHook): void {
    this.hooks.push({ name, fn });
  }

  onReversed(name: string, fn: PaymentReversedHook): void {
    this.reversedHooks.push({ name, fn });
  }

  emitCredited(tx: Tx, payment: CreditedPayment): Promise<void> {
    return this.emit(this.hooks, tx, payment);
  }

  /** Inside the reversing transaction. Never for a partial refund. */
  emitReversed(tx: Tx, payment: CreditedPayment): Promise<void> {
    return this.emit(this.reversedHooks, tx, payment);
  }

  private async emit(hooks: { name: string; fn: PaymentCreditedHook }[], tx: Tx, payment: CreditedPayment): Promise<void> {
    for (const h of hooks) {
      try {
        await tx.transaction((sp) => h.fn(sp, payment));
      } catch (err) {
        this.logger.error({ err, hook: h.name, paymentId: payment.id }, 'Payment hook failed');
      }
    }
  }
}
