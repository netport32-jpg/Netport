import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import { customers, mpesaCallbacks, payments, tenantCollectionAccounts } from '../../database/schema';
import { AlertsService } from '../../alerts/alerts.service';
import { AuditService } from '../../audit/audit.service';
import { PaymentLedger, type ConfirmOutcome } from '../payment-ledger.service';
import { ResellersService } from '../../resale/resellers.service';

type CallbackResult = 'accepted' | 'duplicate' | 'rejected' | 'error';
type AccountRow = typeof tenantCollectionAccounts.$inferSelect;

const RETRY_MAX_ATTEMPTS = 12;
const RETRY_WINDOW_MS = 3 * 86_400_000;

export interface StkCallbackBody {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number | string;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: { Name: string; Value?: string | number }[] };
    };
  };
}

export interface C2bBody {
  TransactionType?: string;
  TransID?: string;
  TransTime?: string;
  TransAmount?: string | number;
  BusinessShortCode?: string | number;
  BillRefNumber?: string;
  InvoiceNumber?: string;
  OrgAccountBalance?: string;
  ThirdPartyTransID?: string;
  MSISDN?: string | number;
  FirstName?: string;
  MiddleName?: string;
  LastName?: string;
}

/** Daraja timestamps (YYYYMMDDHHmmss) are East Africa Time (UTC+3, no DST). */
export function parseDarajaTime(v: string | number | undefined): Date | undefined {
  const s = v === undefined ? '' : String(v);
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (!m) return undefined;
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+03:00`);
}

export const normalizeAccountRef = (s: string | undefined) => (s ?? '').replace(/\s+/g, '').toUpperCase();

/**
 * Processes inbound Daraja callbacks. Every callback is persisted to mpesa_callbacks
 * first; the tenant is bound by the per-account webhook token in the URL, and all
 * matching happens inside that tenant's RLS scope, so a callback for tenant A can
 * never touch tenant B's payments.
 */
@Injectable()
export class MpesaCallbacksService {
  private readonly logger = new Logger(MpesaCallbacksService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: PaymentLedger,
    private readonly audit: AuditService,
    private readonly resellers: ResellersService,
    private readonly alerts: AlertsService,
  ) {}

  private anomalies = { since: 0, count: 0 };

  /**
   * A call with a token we never issued: someone guessing, or an old address. Nothing it sent is
   * kept, and only the first few a minute are recorded, so it cannot fill the database.
   */
  private async noteWebhookAnomaly(kind: string, token: string, ip?: string, reason?: string) {
    if (Date.now() - this.anomalies.since > 60_000) this.anomalies = { since: Date.now(), count: 0 };
    if (++this.anomalies.count > 20) return;
    await this.audit.record({
      action: 'security.webhook_anomaly',
      targetType: 'mpesa_callback',
      scope: 'platform',
      metadata: { kind, tokenPrefix: token.slice(0, 6), ip: ip ?? null, reason: reason ?? 'unknown_token' },
    });
  }

  private async accountForToken(token: string): Promise<AccountRow | undefined> {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return undefined;
    const [a] = await this.db.asSystem((tx) =>
      tx.select().from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.webhookToken, token)).limit(1),
    );
    return a;
  }

  private async log(
    kind: 'stk' | 'c2b_validation' | 'c2b_confirmation',
    token: string,
    payload: object,
    ip: string | undefined,
    extra: { tenantId?: string; accountId?: string; checkoutRequestId?: string; transId?: string; shortcode?: string },
  ): Promise<string> {
    const [row] = await this.db.asSystem((tx) =>
      tx
        .insert(mpesaCallbacks)
        .values({
          kind,
          webhookToken: token.slice(0, 6) + '…',
          payload: payload as Record<string, unknown>,
          sourceIp: ip ?? null,
          tenantId: extra.tenantId ?? null,
          accountId: extra.accountId ?? null,
          checkoutRequestId: extra.checkoutRequestId ?? null,
          transId: extra.transId ?? null,
          shortcode: extra.shortcode ?? null,
        })
        .returning({ id: mpesaCallbacks.id }),
    );
    return row.id;
  }

  private async finish(id: string, result: CallbackResult, error?: string) {
    await this.db.asSystem((tx) =>
      tx.update(mpesaCallbacks).set({ result, error: error ?? null, processedAt: new Date() }).where(eq(mpesaCallbacks.id, id)),
    );
  }

  // ---------------------------------------------------------------- STK

  async handleStk(token: string, body: StkCallbackBody, ip?: string): Promise<CallbackResult> {
    const cb = body?.Body?.stkCallback;
    const account = await this.accountForToken(token);
    // Paystack accounts are paid by signed Paystack events only, never by an M-Pesa callback.
    if (!account || account.type === 'paystack') {
      await this.noteWebhookAnomaly('stk', token, ip, account ? 'wrong_provider' : 'unknown_token');
      return 'rejected';
    }
    const logId = await this.log('stk', token, body ?? {}, ip, { tenantId: account.tenantId, accountId: account.id, checkoutRequestId: cb?.CheckoutRequestID });
    if (!cb?.CheckoutRequestID) return this.done(logId, 'rejected', 'Missing CheckoutRequestID');
    return this.applyStk(account, body, logId);
  }

  private async applyStk(account: AccountRow, body: StkCallbackBody, logId: string): Promise<CallbackResult> {
    const cb = body.Body!.stkCallback!;
    try {
      let notify: ConfirmOutcome | null = null;
      const result = await this.db.withTenant(account.tenantId, async (tx): Promise<CallbackResult> => {
        const [p] = await tx.select().from(payments).where(eq(payments.checkoutRequestId, cb.CheckoutRequestID!)).for('update');
        // RLS scopes the lookup to this tenant: a CheckoutRequestID from another tenant is invisible here.
        if (!p || p.collectionAccountId !== account.id) return 'rejected';
        const code = String(cb.ResultCode ?? '');
        if (code === '0') {
          const meta = Object.fromEntries((cb.CallbackMetadata?.Item ?? []).map((i) => [i.Name, i.Value]));
          const amount = Math.round(Number(meta.Amount));
          const receipt = meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber).toUpperCase() : null;
          const r = await this.ledger.confirm(tx, p.id, {
            amountReceived: amount,
            receipt,
            phone: meta.PhoneNumber ? String(meta.PhoneNumber) : undefined,
            paidAt: parseDarajaTime(meta.TransactionDate),
            raw: { stkResultDesc: cb.ResultDesc },
          });
          if (r.outcome === 'credited') {
            notify = r;
            return 'accepted';
          }
          // Credited earlier from a status query, which carries no receipt: add it now.
          if (r.outcome === 'duplicate' && receipt && r.payment.creditedAt && !r.payment.providerReceipt) {
            await this.attachReceipt(tx, r.payment.id, account.tenantId, receipt);
          }
          return r.outcome === 'duplicate' ? 'duplicate' : 'rejected';
        }
        const status = code === '1032' ? 'cancelled' : 'failed';
        const updated = await this.ledger.fail(tx, p.id, status, cb.ResultDesc ?? `Result ${code}`, { stkResultCode: code });
        return updated && updated.status === status ? 'accepted' : 'duplicate';
      });
      if (notify) await this.ledger.notifyCredited(notify);
      return this.done(logId, result, result === 'rejected' ? 'Payment not found for this account' : undefined);
    } catch (err) {
      this.logger.error({ err, logId }, 'STK callback processing failed');
      return this.done(logId, 'error', (err as Error).message);
    }
  }

  // ---------------------------------------------------------------- C2B

  async handleValidation(token: string, body: C2bBody, ip?: string): Promise<CallbackResult> {
    const account = await this.accountForToken(token);
    if (!account) {
      await this.noteWebhookAnomaly('c2b_validation', token, ip, 'unknown_token');
      return 'rejected';
    }
    const logId = await this.log('c2b_validation', token, body ?? {}, ip, {
      tenantId: account.tenantId,
      transId: body?.TransID,
      shortcode: body?.BusinessShortCode ? String(body.BusinessShortCode) : undefined,
    });
    // We always accept: rejecting at validation sends the customer's money back, and an
    // unknown account number is better handled by staff allocation than a bounced payment.
    return this.done(logId, 'accepted');
  }

  async handleConfirmation(token: string, body: C2bBody, ip?: string): Promise<CallbackResult> {
    const account = await this.accountForToken(token);
    const shortcode = body?.BusinessShortCode !== undefined ? String(body.BusinessShortCode) : '';
    const transId = body?.TransID ? String(body.TransID).toUpperCase() : '';
    if (!account) {
      await this.noteWebhookAnomaly('c2b_confirmation', token, ip, 'unknown_token');
      return 'rejected';
    }
    const logId = await this.log('c2b_confirmation', token, body ?? {}, ip, { tenantId: account.tenantId, accountId: account.id, transId, shortcode });
    return this.applyConfirmation(account, body, logId);
  }

  private async applyConfirmation(account: AccountRow, body: C2bBody, logId: string): Promise<CallbackResult> {
    const shortcode = body?.BusinessShortCode !== undefined ? String(body.BusinessShortCode) : '';
    const transId = body?.TransID ? String(body.TransID).toUpperCase() : '';
    if (shortcode !== account.shortcode && shortcode !== account.tillNumber) {
      return this.done(logId, 'rejected', `Shortcode ${shortcode} does not belong to this account`);
    }
    const amount = Math.round(Number(body.TransAmount));
    if (!transId || !Number.isFinite(amount) || amount <= 0) return this.done(logId, 'rejected', 'Invalid TransID or amount');

    try {
      let notify: ConfirmOutcome | null = null;
      const result = await this.db.withTenant(account.tenantId, async (tx): Promise<CallbackResult> => {
        const [dup] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.tenantId, account.tenantId), eq(payments.provider, 'mpesa'), eq(payments.providerReceipt, transId)));
        if (dup) return 'duplicate';

        const ref = normalizeAccountRef(body.BillRefNumber);
        const paidAt = parseDarajaTime(body.TransTime) ?? new Date();
        const payerName = [body.FirstName, body.MiddleName, body.LastName].filter(Boolean).join(' ') || null;
        const msisdn = body.MSISDN ? String(body.MSISDN) : null;

        // An STK payment on a paybill with C2B URLs also produces a confirmation.
        // Attach the receipt to that STK payment instead of creating a second credit.
        if (ref) {
          const [stk] = await tx
            .select()
            .from(payments)
            .where(
              and(
                eq(payments.collectionAccountId, account.id),
                eq(payments.method, 'stk'),
                isNull(payments.providerReceipt),
                eq(payments.amount, amount),
                sql`upper(${payments.accountReference}) = ${ref}`,
                gte(payments.createdAt, new Date(paidAt.getTime() - 30 * 60_000)),
              ),
            )
            .orderBy(desc(payments.createdAt))
            .limit(1)
            .for('update');
          if (stk) {
            if (stk.creditedAt) {
              await tx.update(payments).set({ providerReceipt: transId }).where(eq(payments.id, stk.id));
              return 'duplicate';
            }
            const r = await this.ledger.confirm(tx, stk.id, { amountReceived: amount, receipt: transId, payerName, paidAt, raw: { c2b: true } });
            if (r.outcome === 'credited') notify = r;
            return r.outcome === 'credited' ? 'accepted' : 'duplicate';
          }
        }

        const [customer] = ref
          ? await tx
              .select({ id: customers.id })
              .from(customers)
              .where(and(sql`upper(${customers.accountNumber}) = ${ref}`, isNull(customers.deletedAt)))
              .limit(1)
          : [];
        // Till confirmations carry no reliable account reference, so they always wait for staff allocation.
        const paybillAuto = account.type === 'paybill' && account.collectionMode !== 'instructions_only';
        // R-0001 style refs are reseller wallet top-ups (§5.5).
        if (!customer && ref && paybillAuto) {
          const topup = await this.resellers.creditFromC2B(tx, { tenantId: account.tenantId, ref, amount, receipt: transId, collectionAccountId: account.id, phone: msisdn, payerName, paidAt, raw: { c2b: body } });
          if (topup) return 'accepted';
        }
        const autoCredit = !!customer && paybillAuto;
        const [p] = await tx
          .insert(payments)
          .values({
            tenantId: account.tenantId,
            customerId: customer?.id ?? null,
            collectionAccountId: account.id,
            provider: 'mpesa',
            method: 'c2b',
            status: 'pending_approval',
            amount,
            amountReceived: amount,
            providerReceipt: transId,
            phone: msisdn,
            payerName,
            accountReference: body.BillRefNumber?.slice(0, 40) ?? null,
            description: customer ? 'M-Pesa Paybill/Till payment' : `Unmatched M-Pesa payment (ref "${(body.BillRefNumber ?? '').slice(0, 30)}")`,
            paidAt,
            submittedByType: 'system',
            raw: { c2b: body },
          })
          .onConflictDoNothing()
          .returning();
        if (!p) return 'duplicate';
        await this.ledger.event(tx, p, 'c2b_received', 'pending_approval', { matched: !!customer });
        if (autoCredit) {
          const r = await this.ledger.confirm(tx, p.id, { amountReceived: amount, receipt: transId });
          if (r.outcome === 'credited') notify = r;
        }
        return 'accepted';
      });
      if (notify) await this.ledger.notifyCredited(notify);
      return this.done(logId, result);
    } catch (err) {
      this.logger.error({ err, logId }, 'C2B confirmation processing failed');
      return this.done(logId, 'error', (err as Error).message);
    }
  }

  /** Records the M-Pesa code on a payment that was credited without one, unless it is already taken. */
  private async attachReceipt(tx: Tx, paymentId: string, tenantId: string, receipt: string) {
    const [other] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.provider, 'mpesa'), eq(payments.providerReceipt, receipt), ne(payments.id, paymentId)));
    if (!other) await tx.update(payments).set({ providerReceipt: receipt }).where(eq(payments.id, paymentId));
  }

  // ---------------------------------------------------------------- Recovery

  /**
   * Callbacks that were stored but not finished (a database error, a restart in the middle).
   * Safaricom was already told "Accepted" and will not send them again, so without this the
   * customer has paid and stays offline. Crediting is idempotent, so a repeat is harmless.
   */
  async retryUnfinished(now = new Date()): Promise<{ retried: number; recovered: number }> {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select()
        .from(mpesaCallbacks)
        .where(
          and(
            inArray(mpesaCallbacks.result, ['received', 'error']),
            inArray(mpesaCallbacks.kind, ['stk', 'c2b_confirmation']),
            isNotNull(mpesaCallbacks.accountId),
            lt(mpesaCallbacks.attempts, RETRY_MAX_ATTEMPTS),
            lt(mpesaCallbacks.createdAt, new Date(now.getTime() - 60_000)),
            gte(mpesaCallbacks.createdAt, new Date(now.getTime() - RETRY_WINDOW_MS)),
          ),
        )
        .orderBy(mpesaCallbacks.createdAt)
        .limit(200),
    );
    let recovered = 0;
    const abandoned: typeof rows = [];
    for (const row of rows) {
      const account = await this.db.asSystem(async (tx) => {
        await tx.update(mpesaCallbacks).set({ attempts: row.attempts + 1 }).where(eq(mpesaCallbacks.id, row.id));
        const [a] = await tx.select().from(tenantCollectionAccounts).where(eq(tenantCollectionAccounts.id, row.accountId!));
        return a;
      });
      if (!account) {
        await this.done(row.id, 'rejected', 'Collection account no longer exists');
        continue;
      }
      const result =
        row.kind === 'stk'
          ? await this.applyStk(account, row.payload, row.id)
          : await this.applyConfirmation(account, row.payload, row.id);
      if (result === 'accepted') recovered++;
      if (result === 'error' && row.attempts + 1 >= RETRY_MAX_ATTEMPTS) abandoned.push(row);
    }
    if (abandoned.length) {
      await this.alerts.notify({
        kind: 'payments.callback_abandoned',
        title: `${abandoned.length} M-Pesa payment message(s) could not be processed`,
        body: `NetPort tried ${RETRY_MAX_ATTEMPTS} times and has stopped. A customer may have paid without being credited. Look up these rows in mpesa_callbacks, fix the cause, then set attempts back to 0 within ${RETRY_WINDOW_MS / 86_400_000} days of the payment to try again.`,
        severity: 'critical',
        everyTime: true,
        metadata: { callbackIds: abandoned.map((r) => r.id), tenantIds: [...new Set(abandoned.map((r) => r.tenantId))] },
      });
    }
    if (rows.length) this.logger.warn({ retried: rows.length, recovered }, 'Processed unfinished M-Pesa callbacks');
    return { retried: rows.length, recovered };
  }

  private async done(logId: string, result: CallbackResult, error?: string): Promise<CallbackResult> {
    await this.finish(logId, result, error).catch((err) => this.logger.error({ err }, 'Failed to update callback log'));
    if (result === 'rejected' || result === 'error') this.logger.warn({ logId, result, error }, 'M-Pesa callback not applied');
    return result;
  }
}
