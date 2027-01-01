import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import { payments, tenantCollectionAccounts } from '../../database/schema';
import { decryptSecret } from '../../common/crypto';
import { PaymentLedger, noNotices, splitAmount, type PaymentNotices, type PaymentRow } from '../payment-ledger.service';
import { GatewaysService } from '../gateways/gateways.service';
import { ReversalsService } from '../reversals.service';
import { verifyPaystackSignature } from './paystack-signature';
import { toTransaction, type PaystackTransaction } from './paystack.client';

/** `unauthorized` = unknown token or bad signature (HTTP 401); everything else is acknowledged. */
export type PaystackEventResult = 'accepted' | 'duplicate' | 'ignored' | 'rejected' | 'unauthorized';

/** Our charge reference: maps 1:1 to a payment row (stored in payments.checkout_request_id). */
export const paystackReference = (paymentId: string) => `np_${paymentId.replace(/-/g, '')}`;

/**
 * The only place a Paystack transaction becomes money on a customer's ledger. Used by the webhook
 * (charge.success) and by the verify fallback, both through PaymentLedger.confirm (credit-once).
 */
@Injectable()
export class PaystackSettlement {
  private readonly logger = new Logger(PaystackSettlement.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly reversals: ReversalsService,
    private readonly gateways: GatewaysService,
  ) {}

  /** Applies a verified transaction to its payment. Caller holds the tenant transaction. */
  async apply(tx: Tx, payment: PaymentRow, t: PaystackTransaction, n: PaymentNotices): Promise<PaystackEventResult> {
    if (t.reference !== payment.checkoutRequestId) return 'rejected';
    if (t.status === 'success') {
      if (t.currency !== 'KES') {
        await this.ledger.event(tx, payment, 'paystack_currency_mismatch', payment.status, { currency: t.currency });
        return 'rejected';
      }
      const { amount, cents } = splitAmount(t.amount);
      const r = await this.ledger.confirm(tx, payment.id, {
        amountReceived: amount,
        amountCents: cents,
        receipt: t.id ? `PSK${t.id}` : null,
        phone: t.phone?.replace(/^\+/, '') ?? undefined,
        paidAt: t.paidAt ?? new Date(),
        raw: { paystackTransactionId: t.id, gatewayResponse: t.message },
      });
      if (r.outcome === 'credited') {
        n.credited.push(r);
        return 'accepted';
      }
      return r.outcome === 'duplicate' ? 'duplicate' : 'rejected';
    }
    if (t.status === 'reversed' && payment.creditedAt) {
      const applied = await this.reversals.applyProviderReversal(tx, payment.id, { reference: `reversed:${t.reference}`, amount: null, reason: 'Reversed by Paystack' }, n);
      return applied ? 'accepted' : 'duplicate';
    }
    if (t.status === 'failed' || t.status === 'abandoned' || t.status === 'reversed') {
      const updated = await this.ledger.fail(tx, payment.id, 'failed', t.message ?? `Paystack: ${t.status}`, { paystackStatus: t.status });
      return updated?.status === 'failed' ? 'accepted' : 'duplicate';
    }
    return 'ignored';
  }

  /**
   * Webhook entry. The URL token names the collection account (and so the tenant and its secrets);
   * the signature proves Paystack sent it. Unknown token or bad signature → unauthorized (HTTP 401).
   */
  async handleWebhook(input: {
    token: string;
    rawBody: Buffer | undefined;
    signature?: string;
    legacySignature?: string;
  }): Promise<PaystackEventResult> {
    if (!input.rawBody?.length || !/^[A-Za-z0-9_-]{16,64}$/.test(input.token)) return 'unauthorized';
    const account = await this.db.asSystem(async (tx) => {
      const [a] = await tx.select().from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.webhookToken, input.token));
      return a;
    });
    if (!account || account.type !== 'paystack') return 'unauthorized';

    const check = verifyPaystackSignature({
      rawBody: input.rawBody,
      signatureHeader: input.signature,
      legacyHeader: input.legacySignature,
      webhookSecret: account.paystackWebhookSecretEnc ? decryptSecret(account.paystackWebhookSecretEnc, account.tenantId) : null,
      secretKey: account.paystackSecretKeyEnc ? decryptSecret(account.paystackSecretKeyEnc, account.tenantId) : null,
    });
    if (!check.ok) {
      this.logger.warn({ accountId: account.id, reason: check.reason }, 'Paystack webhook signature rejected');
      return 'unauthorized';
    }

    let event: { event?: string; data?: Record<string, unknown> };
    try {
      event = JSON.parse(input.rawBody.toString('utf8')) as typeof event;
    } catch {
      return 'rejected';
    }
    if (event.data && event.event === 'refund.processed') return this.applyRefund(account, event.data);
    if (!event.data || !['charge.success', 'charge.failed', 'charge.reversed'].includes(event.event ?? '')) return 'ignored';
    const t = toTransaction(event.data);
    if (event.event === 'charge.failed' && t.status === 'success') return 'rejected';

    const notices = noNotices();
    let page: string | null = null;
    const result = await this.db.withTenant(account.tenantId, async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.checkoutRequestId, t.reference)).for('update');
      // RLS scopes the lookup; the payment must also belong to this exact account.
      if (p?.method === 'checkout' && p.provider === 'paystack') page = p.id;
      if (!p || p.collectionAccountId !== account.id) return 'ignored' as const;
      return this.apply(tx, p, t, notices);
    });
    await this.ledger.deliver(account.tenantId, notices);
    // Paystack keeps one address per account, so payment pages are reported here too: ask about it with its own key.
    if (page) return (await this.gateways.verify(account.tenantId, page, true)) === 'final' ? 'accepted' : 'ignored';
    return result;
  }

  /** Money Paystack has sent back to the payer, in full or in part (signed event, checked by the caller). */
  private async applyRefund(account: typeof tenantCollectionAccounts.$inferSelect, d: Record<string, unknown>): Promise<PaystackEventResult> {
    const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
    const charge = text(d.transaction_reference);
    const reference = text(d.refund_reference) || text(d.id);
    const amount = Math.ceil(Number(text(d.amount)) / 100);
    if (!charge || !reference || !(amount > 0) || text(d.currency) !== 'KES') return 'ignored';
    const notices = noNotices();
    const applied = await this.db.withTenant(account.tenantId, async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.checkoutRequestId, charge));
      if (!p || p.collectionAccountId !== account.id) return null;
      return this.reversals.applyProviderReversal(tx, p.id, { reference, amount, reason: 'Refunded by Paystack' }, notices);
    });
    await this.ledger.deliver(account.tenantId, notices);
    return applied === null ? 'ignored' : applied ? 'accepted' : 'duplicate';
  }
}
