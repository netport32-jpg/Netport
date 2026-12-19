import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import { payments, tenantCollectionAccounts } from '../../database/schema';
import { decryptSecret } from '../../common/crypto';
import { PaymentLedger, type ConfirmOutcome, type PaymentRow } from '../payment-ledger.service';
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
  ) {}

  /** Applies a verified transaction to its payment. Caller holds the tenant transaction. */
  async apply(tx: Tx, payment: PaymentRow, t: PaystackTransaction): Promise<{ result: PaystackEventResult; notify: ConfirmOutcome | null }> {
    if (t.reference !== payment.checkoutRequestId) return { result: 'rejected', notify: null };
    if (t.status === 'success') {
      if (t.currency !== 'KES') {
        await this.ledger.event(tx, payment, 'paystack_currency_mismatch', payment.status, { currency: t.currency });
        return { result: 'rejected', notify: null };
      }
      const r = await this.ledger.confirm(tx, payment.id, {
        amountReceived: Math.round(t.amount),
        receipt: t.id ? `PSK${t.id}` : null,
        phone: t.phone?.replace(/^\+/, '') ?? undefined,
        paidAt: t.paidAt ?? new Date(),
        raw: { paystackTransactionId: t.id, gatewayResponse: t.message },
      });
      if (r.outcome === 'credited') return { result: 'accepted', notify: r };
      return { result: r.outcome === 'duplicate' ? 'duplicate' : 'rejected', notify: null };
    }
    if (t.status === 'failed' || t.status === 'abandoned' || t.status === 'reversed') {
      const updated = await this.ledger.fail(tx, payment.id, 'failed', t.message ?? `Paystack: ${t.status}`, { paystackStatus: t.status });
      return { result: updated?.status === 'failed' ? 'accepted' : 'duplicate', notify: null };
    }
    return { result: 'ignored', notify: null };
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
    if (!event.data || !['charge.success', 'charge.failed'].includes(event.event ?? '')) return 'ignored';
    const t = toTransaction(event.data);
    if (event.event === 'charge.failed' && t.status === 'success') return 'rejected';

    let notify: ConfirmOutcome | null = null;
    const result = await this.db.withTenant(account.tenantId, async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.checkoutRequestId, t.reference)).for('update');
      // RLS scopes the lookup; the payment must also belong to this exact account.
      if (!p || p.collectionAccountId !== account.id) return 'ignored' as const;
      const r = await this.apply(tx, p, t);
      notify = r.notify;
      return r.result;
    });
    if (notify) await this.ledger.notifyCredited(notify);
    return result;
  }
}
