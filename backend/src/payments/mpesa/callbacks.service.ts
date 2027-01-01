import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../../database/database.service';
import { mpesaCallbacks, payments, tenantCollectionAccounts } from '../../database/schema';
import { AlertsService } from '../../alerts/alerts.service';
import { AuditService } from '../../audit/audit.service';
import { PaymentLedger, noNotices, splitAmount, type PaymentNotices, type PaymentRow } from '../payment-ledger.service';
import { PaymentMatching, normalizeAccountRef, type ReportedPayment } from '../payment-matching.service';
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
  /** Set when NetPort asked M-Pesa for payments it never heard about, instead of being told. */
  AskedByNetPort?: true;
}

/** Those answers say "Z" (UTC) but may be Kenyan time, three hours later than the real moment. */
const ASKED_CLOCK_MS = 3 * 3_600_000;

/** Daraja timestamps (YYYYMMDDHHmmss) are East Africa Time (UTC+3, no DST). */
export function parseDarajaTime(v: string | number | undefined): Date | undefined {
  const s = v === undefined ? '' : String(v);
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
  if (!m) return undefined;
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+03:00`);
}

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
    private readonly matching: PaymentMatching,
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
      const notices = noNotices();
      const result = await this.db.withTenant(account.tenantId, async (tx): Promise<CallbackResult> => {
        const [p] = await tx.select().from(payments).where(eq(payments.checkoutRequestId, cb.CheckoutRequestID!)).for('update');
        // RLS scopes the lookup to this tenant: a CheckoutRequestID from another tenant is invisible here.
        if (!p || p.collectionAccountId !== account.id) return 'rejected';
        const code = String(cb.ResultCode ?? '');
        if (code === '0') {
          const meta = Object.fromEntries((cb.CallbackMetadata?.Item ?? []).map((i) => [i.Name, i.Value]));
          const { amount, cents } = splitAmount(meta.Amount);
          const receipt = meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber).toUpperCase() : null;
          const r = await this.ledger.confirm(tx, p.id, {
            amountReceived: amount,
            amountCents: cents,
            receipt,
            phone: meta.PhoneNumber ? String(meta.PhoneNumber) : undefined,
            paidAt: parseDarajaTime(meta.TransactionDate),
            raw: { stkResultDesc: cb.ResultDesc },
          });
          if (r.outcome === 'credited') {
            notices.credited.push(r);
            return 'accepted';
          }
          if (r.outcome === 'duplicate' && receipt && r.payment.creditedAt && r.payment.providerReceipt !== receipt) {
            // Credited earlier from a status query, which carries no code: add it now.
            if (!r.payment.providerReceipt) await this.matching.addCode(tx, r.payment, receipt, cents, notices);
            else if (await this.creditSeparately(tx, r.payment, { code: receipt, amount, cents, paidAt: parseDarajaTime(meta.TransactionDate) }, notices)) return 'accepted';
          }
          return r.outcome === 'duplicate' ? 'duplicate' : 'rejected';
        }
        const status = code === '1032' ? 'cancelled' : 'failed';
        const updated = await this.ledger.fail(tx, p.id, status, cb.ResultDesc ?? `Result ${code}`, { stkResultCode: code });
        return updated && updated.status === status ? 'accepted' : 'duplicate';
      });
      await this.ledger.deliver(account.tenantId, notices);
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

  /**
   * A payment M-Pesa listed when asked. It takes the same way as a message from M-Pesa, so each code
   * is credited once and a message that still arrives later changes nothing.
   */
  async handleAsked(account: AccountRow & { shortcode: string }, body: C2bBody): Promise<CallbackResult> {
    const asked: C2bBody = { ...body, BusinessShortCode: account.shortcode, AskedByNetPort: true };
    const logId = await this.log('c2b_confirmation', 'asked', asked, undefined, { tenantId: account.tenantId, accountId: account.id, transId: body.TransID, shortcode: account.shortcode });
    return this.applyConfirmation(account, asked, logId);
  }

  private async applyConfirmation(account: AccountRow, body: C2bBody, logId: string): Promise<CallbackResult> {
    const shortcode = body?.BusinessShortCode !== undefined ? String(body.BusinessShortCode) : '';
    const transId = body?.TransID ? String(body.TransID).toUpperCase() : '';
    if (shortcode !== account.shortcode && shortcode !== account.tillNumber) {
      return this.done(logId, 'rejected', `Shortcode ${shortcode} does not belong to this account`);
    }
    const { amount, cents } = splitAmount(body.TransAmount);
    if (!transId || !Number.isFinite(cents) || cents <= 0) return this.done(logId, 'rejected', 'Invalid TransID or amount');

    try {
      const notices = noNotices();
      const result = await this.db.withTenant(account.tenantId, async (tx): Promise<CallbackResult> => {
        const ref = normalizeAccountRef(body.BillRefNumber);
        const paidAt = parseDarajaTime(body.TransTime) ?? new Date();
        const payerName = [body.FirstName, body.MiddleName, body.LastName].filter(Boolean).join(' ') || null;
        const msisdn = body.MSISDN ? String(body.MSISDN) : null;
        const earliest = body.AskedByNetPort ? new Date(paidAt.getTime() - ASKED_CLOCK_MS) : paidAt;
        const reported: ReportedPayment = { tenantId: account.tenantId, provider: 'mpesa', code: transId, amount, cents, paidAt, earliest, collectionAccountId: account.id };
        const customerId = await this.matching.customerByRef(tx, ref);

        const known = await this.ledger.byCode(tx, account.tenantId, 'mpesa', transId);
        if (known) {
          await this.matching.heardAgain(tx, known, reported, customerId, notices);
          return 'duplicate';
        }

        // The account number names the payer; without one, a single customer who claimed this code does.
        const claims = await this.ledger.waitingClaims(tx, account.tenantId, 'mpesa', transId);
        const claim = customerId ? (claims.find((c) => c.customerId === customerId) ?? null) : this.matching.soleClaim(claims);
        const payerId = customerId ?? claim?.customerId ?? null;

        const details = {
          method: 'c2b' as const,
          phone: msisdn,
          payerName,
          accountReference: body.BillRefNumber?.slice(0, 40) ?? null,
          submittedByType: 'system' as const,
          raw: { c2b: body },
        };
        if (account.type === 'till') {
          const prompt = await this.matching.tillPrompt(tx, reported, { customerId: payerId, phone: msisdn });
          if (prompt && 'one' in prompt) {
            await this.matching.addCode(tx, prompt.one, transId, cents, notices);
            return 'duplicate';
          }
          if (prompt) {
            const held = await this.matching.hold(tx, prompt.ask, reported, { ...details, customerId: prompt.customerId, description: 'Till payment, may be a repeat' });
            return held ? 'accepted' : 'duplicate';
          }
        }

        // Asked for later, it may be a payment that was already credited without its code: always a question for staff.
        const rule = !payerId || amount <= 0 ? 'off' : body.AskedByNetPort ? 'on' : await this.matching.repeatCheck(tx, account.tenantId);
        const first = rule !== 'off' ? await this.matching.codelessTwin(tx, payerId!, reported) : undefined;
        if (first && rule === 'on') {
          const held = await this.matching.hold(tx, first, reported, { ...details, description: 'M-Pesa payment, may be a repeat' });
          return held ? 'accepted' : 'duplicate';
        }
        if (first) await this.ledger.event(tx, first, 'would_hold', null, { code: transId, amount });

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
                ne(payments.status, 'duplicate'),
                isNull(payments.providerReceipt),
                eq(payments.amount, amount),
                sql`upper(${payments.accountReference}) = ${ref}`,
                gte(payments.createdAt, new Date(earliest.getTime() - 30 * 60_000)),
              ),
            )
            .orderBy(desc(payments.createdAt))
            .limit(1)
            .for('update');
          if (stk?.creditedAt) {
            await this.matching.addCode(tx, stk, transId, cents, notices);
            return 'duplicate';
          }
          if (stk) {
            const r = await this.ledger.confirm(tx, stk.id, { amountReceived: amount, amountCents: cents, receipt: transId, payerName, paidAt, raw: { c2b: true } });
            if (r.outcome === 'credited') notices.credited.push(r);
            return r.outcome === 'credited' ? 'accepted' : 'duplicate';
          }
        }

        if (claim && amount > 0) {
          // The real payment confirms the claim, with its real amount.
          await tx.update(payments).set({ collectionAccountId: account.id }).where(eq(payments.id, claim.id));
          const r = await this.ledger.confirm(tx, claim.id, { amountReceived: amount, amountCents: cents, receipt: transId, phone: msisdn, payerName, paidAt, raw: { c2b: body } });
          if (r.outcome === 'credited') notices.credited.push(r);
          return r.outcome === 'credited' ? 'accepted' : 'duplicate';
        }

        // Till confirmations carry no reliable account reference, so they always wait for staff allocation.
        const paybillAuto = account.type === 'paybill' && account.collectionMode !== 'instructions_only';
        // R-0001 style refs are reseller wallet top-ups (§5.5).
        if (!customerId && ref && paybillAuto && amount > 0) {
          const topup = await this.resellers.creditFromC2B(tx, { tenantId: account.tenantId, ref, amount, cents, receipt: transId, collectionAccountId: account.id, phone: msisdn, payerName, paidAt, raw: { c2b: body } });
          if (topup) return 'accepted';
        }
        const autoCredit = !!customerId && paybillAuto;
        if (customerId) await this.ledger.lockCustomer(tx, customerId);
        const [p] = await tx
          .insert(payments)
          .values({
            ...details,
            tenantId: account.tenantId,
            customerId,
            collectionAccountId: account.id,
            provider: 'mpesa',
            status: 'pending_approval',
            amount,
            amountReceived: amount,
            amountReceivedCents: cents,
            providerReceipt: transId,
            description: customerId ? 'M-Pesa Paybill/Till payment' : `Unmatched M-Pesa payment (ref "${(body.BillRefNumber ?? '').slice(0, 30)}")`,
            paidAt,
          })
          .onConflictDoNothing()
          .returning();
        if (!p) return 'duplicate';
        await this.ledger.event(tx, p, 'c2b_received', 'pending_approval', { matched: !!customerId });
        if (autoCredit) {
          const r = await this.ledger.confirm(tx, p.id, { amountReceived: amount, receipt: transId });
          if (r.outcome === 'credited') notices.credited.push(r);
        }
        return 'accepted';
      });
      await this.ledger.deliver(account.tenantId, notices);
      return this.done(logId, result);
    } catch (err) {
      this.logger.error({ err, logId }, 'C2B confirmation processing failed');
      return this.done(logId, 'error', (err as Error).message);
    }
  }

  /**
   * The message for a prompt names a code that its payment does not have: an equal Paybill payment
   * was matched to that prompt before. Both are real, so this one is credited too.
   */
  private async creditSeparately(tx: Tx, prompt: PaymentRow, m: { code: string; amount: number; cents: number; paidAt?: Date }, n: PaymentNotices): Promise<boolean> {
    if (!prompt.customerId || m.amount <= 0) return false;
    let p = await this.ledger.byCode(tx, prompt.tenantId, 'mpesa', m.code);
    if (p?.creditedAt) return false;
    if (!p) {
      await this.ledger.lockCustomer(tx, prompt.customerId);
      [p] = await tx
        .insert(payments)
        .values({
          tenantId: prompt.tenantId,
          customerId: prompt.customerId,
          collectionAccountId: prompt.collectionAccountId,
          provider: 'mpesa',
          method: 'c2b',
          status: 'pending_approval',
          amount: m.amount,
          amountReceived: m.amount,
          amountReceivedCents: m.cents,
          providerReceipt: m.code,
          phone: prompt.phone,
          accountReference: prompt.accountReference,
          description: 'M-Pesa payment',
          paidAt: m.paidAt ?? new Date(),
          submittedByType: 'system',
          raw: { separateFrom: prompt.id },
        })
        .returning();
      await this.ledger.event(tx, p, 'separate_payment', 'pending_approval', { prompt: prompt.id, code: m.code });
    }
    const r = await this.ledger.confirm(tx, p.id, { amountReceived: m.amount, amountCents: m.cents, receipt: m.code, customerId: prompt.customerId });
    if (r.outcome === 'credited') n.credited.push(r);
    return r.outcome === 'credited';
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
