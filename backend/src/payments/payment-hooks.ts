import { Injectable, Logger } from '@nestjs/common';
import type { Tx } from '../database/database.service';
import type { payments } from '../database/schema';

export type CreditedPayment = typeof payments.$inferSelect;
export type PaymentCreditedHook = (tx: Tx, payment: CreditedPayment) => Promise<void>;

/**
 * Extension point for modules that react to a payment being credited
 * (referral qualification, campaign conversions...). Hooks run inside the
 * crediting transaction; a failing hook is logged and does not block the credit.
 */
@Injectable()
export class PaymentHooks {
  private readonly logger = new Logger(PaymentHooks.name);
  private readonly hooks: { name: string; fn: PaymentCreditedHook }[] = [];

  onCredited(name: string, fn: PaymentCreditedHook): void {
    this.hooks.push({ name, fn });
  }

  async emitCredited(tx: Tx, payment: CreditedPayment): Promise<void> {
    for (const h of this.hooks) {
      try {
        await tx.transaction((sp) => h.fn(sp, payment));
      } catch (err) {
        this.logger.error({ err, hook: h.name, paymentId: payment.id }, 'Payment hook failed');
      }
    }
  }
}
