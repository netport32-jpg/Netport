import type { PackageChannel } from '../database/schema';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PackageCatalogService } from '../plans/package-catalog.service';
import { PaymentRoutingService, stkAccountOf } from './payment-routing.service';
import { and, desc, eq, gt, gte, ilike, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, invoices, offlinePayMethods, payments, tenants, voucherRedemptions, type PaymentProvider, type PaymentStatus } from '../database/schema';
import { AppError, badRequest, conflict, forbidden, notFound, tooMany } from '../common/errors';
import type { Principal, StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { offsetOf, paged } from '../common/pagination';
import { csvRow } from '../common/csv';
import { BillingService } from '../billing/billing.service';
import { TenantSettingsService, asDarajaAccount, callbackUrlsFor, type DarajaAccountRow } from '../tenancy/tenant-settings.service';
import { decryptSecret } from '../common/crypto';
import { PaystackClient, PaystackError } from './paystack/paystack.client';
import { PaystackSettlement, paystackReference } from './paystack/paystack-settlement.service';
import { GatewaysService } from './gateways/gateways.service';
import { GatewayError, gatewayInfo } from './gateways/gateway-providers';
import { standInEmail, withPayerEmail } from './payer-email';
import type { GatewayProvider } from '../database/schema';
import type { CollectionAccountRow } from './payment-routing.service';
import { QUEUES, QueueService } from '../queues/queue.service';
import { DarajaClient, DarajaError } from './mpesa/daraja.client';
import { CredentialsUnavailableError, DarajaCredentialResolver } from './mpesa/credentials';
import { PaymentLedger, noNotices, type ConfirmOutcome } from './payment-ledger.service';
import { PaymentMatching } from './payment-matching.service';
import { toPaymentDto, type PaymentDto } from './payment.dto';
import { heldBy, paymentHolder } from './income';
import { AlertsService } from '../alerts/alerts.service';

/**
 * Daraja drops callbacks it cannot deliver, so every push is reconciled with STK Query at
 * 45s, 2m, 5m and 15m, then expired at 16m. A late callback or C2B confirmation still credits.
 */
export const STK_QUERY_DELAYS_MS = [45_000, 120_000, 300_000, 900_000];
export const STK_EXPIRY_MS = 16 * 60_000;
/** Online checkout: time to fill in a card form, plus checks while the customer pays. */
export const CHECKOUT_EXPIRY_MS = 2 * 3_600_000;
const CHECKOUT_CHECK_DELAYS_MS = [60_000, 180_000, 480_000, 900_000, 1_800_000, 3_600_000, 6_000_000];
/** How long the callback gets before "paid" from a status query is enough to credit. */
const CALLBACK_WAIT_MS = 90_000;
/** A prompt that expired while M-Pesa was down is asked about again, for a day. */
export const STK_RECHECK_WINDOW_MS = 24 * 3_600_000;
export const STK_RECHECK_MAX_QUERIES = 16;

export interface InitiateInput {
  idempotencyKey: string;
  planId?: string;
  invoiceId?: string;
  /** Alone: a top-up. With a package or invoice: what the customer chose to pay instead of all that is left. */
  amount?: number;
  phone?: string;
  voucherCode?: string;
  /** Staff only: initiate an STK prompt on a customer's behalf. */
  customerId?: string;
  /** Router the purchase is made through (hotspot portal); picks that router's collection account. */
  nasId?: string;
}

export interface ClaimInput {
  provider: 'mpesa' | 'bank' | 'other';
  methodId?: string;
  reference: string;
  amount: number;
  paidAt?: string;
  invoiceId?: string;
  note?: string;
}

export interface ListPaymentsQuery {
  page: number;
  limit: number;
  status?: PaymentStatus;
  method?: string;
  customerId?: string;
  search?: string;
  from?: string;
  to?: string;
}

const ACTIVE_TENANT_STATUSES = ['trial', 'active', 'past_due'];

/** Unpaid prompts one phone may get in ten minutes: enough for mistakes, useless for harassment. */
const MAX_UNPAID_PROMPTS = 5;

async function assertPromptsAllowed(tx: Tx, tenantId: string, phone: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stk:${tenantId}:${phone}`}, 0))`);
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(payments)
    .where(and(eq(payments.tenantId, tenantId), eq(payments.phone, phone), eq(payments.method, 'stk'), ne(payments.status, 'success'), gt(payments.createdAt, sql`now() - interval '10 minutes'`)));
  if (n >= MAX_UNPAID_PROMPTS) throw tooMany('This phone has had several payment prompts already. Wait a few minutes, then try again.', 600);
}

export const phoneNotConfirmed = () => forbidden('Confirm this phone number with the code we send by SMS.', 'PHONE_NOT_CONFIRMED');

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly billing: BillingService,
    private readonly ledger: PaymentLedger,
    private readonly settings: TenantSettingsService,
    private readonly daraja: DarajaClient,
    private readonly creds: DarajaCredentialResolver,
    private readonly queue: QueueService,
    private readonly alerts: AlertsService,
    private readonly routing: PaymentRoutingService,
    private readonly paystack: PaystackClient,
    private readonly catalog: PackageCatalogService,
    private readonly paystackSettlement: PaystackSettlement,
    private readonly gateways: GatewaysService,
    private readonly matching: PaymentMatching,
  ) {}

  async assertTenantCanCollect(tx: Tx, tenantId: string) {
    const [t] = await tx.select({ status: tenants.status }).from(tenants).where(eq(tenants.id, tenantId));
    if (!t || !ACTIVE_TENANT_STATUSES.includes(t.status)) {
      throw forbidden('This ISP account is suspended. Payments are temporarily unavailable.', 'TENANT_SUSPENDED');
    }
  }

  // ------------------------------------------------------------------ STK

  /** `channel`: where a subscriber is buying (app by default; the captive portal passes 'portal'). */
  async initiate(
    principal: SubscriberPrincipal | StaffPrincipal,
    input: InitiateInput,
    opts: { channel?: PackageChannel; phoneVerified?: boolean; gateway?: { provider: GatewayProvider; returnOrigin: string } } = {},
  ): Promise<PaymentDto> {
    const tenantId = principal.tenantId;
    if (opts.gateway) await this.gateways.assertEnabled(tenantId, opts.gateway.provider);
    let customerId: string;
    if (principal.type === 'subscriber') {
      if (input.customerId && input.customerId !== principal.id) throw forbidden();
      customerId = principal.id;
    } else {
      if (!input.customerId) throw badRequest('CUSTOMER_REQUIRED', 'customerId is required');
      if (!principal.permissions.has('customers.edit')) throw forbidden('Missing permission customers.edit', 'MISSING_PERMISSION');
      customerId = input.customerId;
    }
    const idempotencyKey = `${principal.type}:${principal.id}:${input.idempotencyKey}`;

    const prepared = await this.db.tx(async (tx) => {
      const [existing] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.tenantId, tenantId), eq(payments.idempotencyKey, idempotencyKey)));
      if (existing) return { kind: 'existing' as const, payment: existing };

      await this.assertTenantCanCollect(tx, tenantId);
      const [customer] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.tenantId, tenantId), isNull(customers.deletedAt)));
      if (!customer) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');

      let invoice: typeof invoices.$inferSelect | null = null;
      if (input.invoiceId) {
        [invoice] = await tx
          .select()
          .from(invoices)
          .where(and(eq(invoices.id, input.invoiceId), eq(invoices.customerId, customerId), eq(invoices.status, 'open')));
        if (!invoice) throw notFound('Open invoice', 'INVOICE_NOT_FOUND');
      } else if (input.planId) {
        // Subscribers buy only what their catalogue offers; staff may assign any package.
        if (principal.type === 'subscriber') await this.catalog.assertPurchasable(tx, { channel: opts.channel ?? 'app', customerId, nasId: input.nasId ?? null }, input.planId);
        invoice = await this.billing.ensureInvoiceForPlan(tx, { tenantId, customerId, planId: input.planId, voucherCode: input.voucherCode });
      } else if (!input.amount) {
        throw badRequest('AMOUNT_REQUIRED', 'Provide planId, invoiceId or amount');
      }

      let amount: number;
      if (invoice) {
        ({ invoice, amount } = await this.billing.toPay(tx, customerId, invoice));
        if (amount === 0) {
          // On the captive portal the M-Pesa prompt is what proves the phone. Nothing to pay means no
          // prompt: without a code from that phone, anyone could type its number and use its credit.
          if (opts.channel === 'portal' && !opts.phoneVerified) throw phoneNotConfirmed();
          // Fully covered by credit or a 100% voucher: settle without M-Pesa.
          const [p] = await tx
            .insert(payments)
            .values({
              tenantId,
              customerId,
              invoiceId: invoice.id,
              provider: invoice.amount === 0 ? 'voucher' : 'credit',
              method: invoice.amount === 0 ? 'voucher' : 'credit',
              status: 'success',
              amount: invoice.amount,
              amountReceived: 0,
              idempotencyKey,
              description: invoice.description,
              paidAt: new Date(),
              submittedByType: principal.type,
              submittedById: principal.id,
            })
            .returning();
          await this.billing.settle(tx, tenantId, customerId);
          if (invoice.voucherRedemptionId && invoice.amount === 0) {
            await tx
              .update(voucherRedemptions)
              .set({ paymentId: p.id, status: 'applied' })
              .where(eq(voucherRedemptions.id, invoice.voucherRedemptionId));
          }
          return { kind: 'settled' as const, payment: p };
        }
        // Part of it may be paid now: it waits as credit until the full price is there.
        amount = input.amount ?? amount;
      } else {
        amount = input.amount!;
      }

      if (opts.gateway) {
        const made = await tx
          .insert(payments)
          .values({
            tenantId,
            customerId,
            invoiceId: invoice?.id ?? null,
            nasId: input.nasId ?? null,
            provider: opts.gateway.provider,
            method: 'checkout',
            status: 'pending',
            amount,
            phone: customer.phone,
            accountReference: customer.accountNumber,
            idempotencyKey,
            description: invoice?.description ?? 'Account top-up',
            expiresAt: new Date(Date.now() + CHECKOUT_EXPIRY_MS),
            submittedByType: principal.type,
            submittedById: principal.id,
          })
          .onConflictDoNothing()
          .returning();
        if (!made[0]) {
          const [again] = await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.idempotencyKey, idempotencyKey)));
          if (again) return { kind: 'existing' as const, payment: again };
          throw conflict('PAYMENT_CONFLICT', 'Could not create payment');
        }
        await this.ledger.event(tx, made[0], 'created', 'pending', { amount, gateway: opts.gateway.provider });
        const [t] = await tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
        return { kind: 'checkout' as const, payment: made[0], customer, ispName: t?.name ?? 'Internet', ispSlug: t?.slug ?? '' };
      }

      const route = await this.routing.resolve(tx, tenantId, { customerId, nasId: input.nasId });
      const account = stkAccountOf(route);

      const phone = input.phone ?? customer.phone;
      await assertPromptsAllowed(tx, tenantId, phone);

      const inserted = await tx
        .insert(payments)
        .values({
          tenantId,
          customerId,
          invoiceId: invoice?.id ?? null,
          collectionAccountId: account.id,
          nasId: route.nasId,
          routeSource: route.source,
          provider: account.type === 'paystack' ? 'paystack' : 'mpesa',
          method: 'stk',
          status: 'pending',
          amount,
          phone,
          accountReference: customer.accountNumber,
          idempotencyKey,
          description: invoice?.description ?? 'Account top-up',
          expiresAt: new Date(Date.now() + STK_EXPIRY_MS),
          submittedByType: principal.type,
          submittedById: principal.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!inserted[0]) {
        const [again] = await tx
          .select()
          .from(payments)
          .where(and(eq(payments.tenantId, tenantId), eq(payments.idempotencyKey, idempotencyKey)));
        if (again) return { kind: 'existing' as const, payment: again };
        throw conflict('PAYMENT_CONFLICT', 'Could not create payment');
      }
      await this.ledger.event(tx, inserted[0], 'created', 'pending', { amount });
      return { kind: 'stk' as const, payment: inserted[0], account, customer };
    });

    if (prepared.kind === 'checkout') return this.openCheckout(tenantId, prepared, opts.gateway!);
    if (prepared.kind !== 'stk') {
      const url = (prepared.payment.raw as { checkoutUrl?: string } | null)?.checkoutUrl;
      return toPaymentDto(prepared.payment, prepared.payment.status === 'processing' && url ? { checkoutUrl: url } : undefined);
    }
    const { payment, account, customer } = prepared;

    try {
      const sent =
        account.type === 'paystack'
          ? await this.pushPaystack(account, payment, customer)
          : await this.pushDaraja(asDarajaAccount(account), payment);
      const updated = await this.db.withTenant(tenantId, async (tx) => {
        const [u] = await tx
          .update(payments)
          .set({ status: 'processing', checkoutRequestId: sent.reference, merchantRequestId: sent.merchantRequestId })
          .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')))
          .returning();
        if (u) await this.ledger.event(tx, payment, 'stk_sent', 'processing', { checkoutRequestId: sent.reference, rail: account.type });
        return u;
      });
      await this.scheduleStkFollowUps(tenantId, payment.id);
      return toPaymentDto(updated ?? payment, { customerMessage: sent.customerMessage });
    } catch (err) {
      const message =
        err instanceof DarajaError || err instanceof CredentialsUnavailableError || err instanceof PaystackError || err instanceof AppError
          ? err.message
          : 'Could not reach M-Pesa';
      this.logger.warn({ paymentId: payment.id, err: message }, 'STK push failed');
      void this.alerts.noteStkFailure(`push:${message}`, tenantId);
      await this.db.withTenant(tenantId, (tx) => this.ledger.fail(tx, payment.id, 'failed', message));
      if (err instanceof PaystackError) await this.tellIspItFailed(tenantId, 'Paystack', message);
      throw new AppError(HttpStatus.BAD_GATEWAY, 'MPESA_REQUEST_FAILED', `M-Pesa request failed: ${message}`);
    }
  }

  private async openCheckout(
    tenantId: string,
    prepared: { payment: typeof payments.$inferSelect; customer: typeof customers.$inferSelect; ispName: string; ispSlug: string },
    gateway: { provider: GatewayProvider; returnOrigin: string },
  ): Promise<PaymentDto> {
    const { payment, customer } = prepared;
    try {
      const res = await this.gateways.start(tenantId, gateway.provider, {
        paymentId: payment.id,
        amountKes: payment.amount,
        email: customer.email,
        accountNumber: customer.accountNumber,
        ispSlug: prepared.ispSlug,
        phone: customer.phone,
        name: customer.fullName,
        description: payment.description || 'Internet',
        ispName: prepared.ispName,
        returnOrigin: gateway.returnOrigin,
      });
      const updated = await this.db.withTenant(tenantId, async (tx) => {
        const [u] = await tx
          .update(payments)
          .set({ status: 'processing', checkoutRequestId: res.providerRef, raw: { checkoutUrl: res.url, ...(res.charged ? { charged: res.charged } : {}) } })
          .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')))
          .returning();
        if (u) await this.ledger.event(tx, payment, 'checkout_opened', 'processing', { gateway: gateway.provider, providerRef: res.providerRef });
        return u;
      });
      try {
        for (const [i, delay] of CHECKOUT_CHECK_DELAYS_MS.entries()) {
          await this.queue.add(QUEUES.payments, 'stk-query', { tenantId, paymentId: payment.id, attempt: i + 1 }, { jobId: `ckq-${payment.id}-${i + 1}`, delay });
        }
        await this.queue.add(QUEUES.payments, 'stk-expire', { tenantId, paymentId: payment.id }, { jobId: `ckx-${payment.id}`, delay: CHECKOUT_EXPIRY_MS });
      } catch (err) {
        this.logger.error({ err, paymentId: payment.id }, 'Failed to schedule checkout checks');
      }
      return toPaymentDto(updated ?? payment, { checkoutUrl: res.url });
    } catch (err) {
      const message = err instanceof GatewayError || err instanceof AppError ? err.message : 'Could not reach the payment provider';
      this.logger.warn({ paymentId: payment.id, gateway: gateway.provider, err: message }, 'Checkout start failed');
      await this.db.withTenant(tenantId, (tx) => this.ledger.fail(tx, payment.id, 'failed', message));
      if (err instanceof AppError) throw new AppError(HttpStatus.BAD_GATEWAY, 'GATEWAY_REQUEST_FAILED', message);
      const name = gatewayInfo(gateway.provider).name;
      await this.tellIspItFailed(tenantId, name, message);
      // The provider's own words are about keys and settings: staff see them, customers get a way forward.
      throw new AppError(HttpStatus.BAD_GATEWAY, 'GATEWAY_REQUEST_FAILED', `${name} is not working right now. Nothing was taken and your bill is the same. Please pay another way.`);
    }
  }

  /** One email a day for each way to pay that stops working. */
  private async tellIspItFailed(tenantId: string, name: string, reason: string) {
    const n = noNotices();
    n.isp.push({
      key: `pay-failed-${tenantId}-${name.toLowerCase()}-${new Date().toISOString().slice(0, 10)}`,
      subject: `A customer could not pay with ${name}`,
      text: `A customer tried to pay with ${name} and it did not work. They were shown your other ways to pay.\n\nWhat ${name} said: ${reason}\n\nOpen Settings, then Payments, and press Test next to ${name}. If the key is wrong, save the right one. If you no longer use it, switch it off.`,
    });
    await this.ledger.deliver(tenantId, n);
  }

  /** Return page and status checks: ask the provider now (subscriber or public, by payment id). */
  verifyCheckout(tenantId: string, paymentId: string) {
    return this.gateways.verify(tenantId, paymentId);
  }

  /** Rail: the ISP's own Paybill/Till through Daraja. */
  private async pushDaraja(account: DarajaAccountRow, payment: typeof payments.$inferSelect) {
    const isTill = account.type === 'till';
    const res = await this.daraja.stkPush(this.creds.resolve(account), {
      businessShortCode: account.shortcode,
      partyB: isTill ? (account.tillNumber ?? account.shortcode) : account.shortcode,
      transactionType: isTill ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
      amount: payment.amount,
      phone: payment.phone!,
      accountReference: payment.accountReference ?? 'NETPORT',
      description: 'Internet',
      callbackUrl: callbackUrlsFor(account.webhookToken).stk,
    });
    return { reference: res.checkoutRequestId, merchantRequestId: res.merchantRequestId, customerMessage: res.customerMessage };
  }

  /** Rail: M-Pesa prompt through the ISP's own Paystack account (settles to the ISP's bank). */
  private async pushPaystack(
    account: CollectionAccountRow,
    payment: typeof payments.$inferSelect,
    customer: Pick<typeof customers.$inferSelect, 'email' | 'accountNumber'>,
  ) {
    if (!account.paystackSecretKeyEnc) throw new PaystackError('Paystack secret key is not configured');
    const [t] = await this.db.withTenant(account.tenantId, (tx) => tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, account.tenantId)));
    const reference = paystackReference(payment.id);
    const charge = {
      secretKey: decryptSecret(account.paystackSecretKeyEnc, account.tenantId),
      amount: payment.amount,
      phone: payment.phone!,
      reference,
      metadata: { paymentId: payment.id, accountNumber: customer.accountNumber },
    };
    const res = await withPayerEmail(customer.email, standInEmail(customer.accountNumber, t?.slug ?? ''), (email) => this.paystack.chargeMpesa({ ...charge, email }));
    return { reference, merchantRequestId: null, customerMessage: res.displayText ?? 'Check your phone to approve the M-Pesa prompt.' };
  }

  async scheduleStkFollowUps(tenantId: string, paymentId: string) {
    try {
      for (const [i, delay] of STK_QUERY_DELAYS_MS.entries()) {
        await this.queue.add(QUEUES.payments, 'stk-query', { tenantId, paymentId, attempt: i + 1 }, { jobId: `stkq-${paymentId}-${i + 1}`, delay });
      }
      await this.queue.add(QUEUES.payments, 'stk-expire', { tenantId, paymentId }, { jobId: `stkx-${paymentId}`, delay: STK_EXPIRY_MS });
    } catch (err) {
      // The periodic sweep picks up anything whose follow-ups failed to enqueue.
      this.logger.error({ err, paymentId }, 'Failed to schedule STK follow-ups');
    }
  }

  /** Worker: poll Daraja for a processing STK payment; `recheck` also asks about an expired one. */
  async queryStk(tenantId: string, paymentId: string, recheck = false): Promise<'final' | 'pending'> {
    const payment = await this.db.withTenant(tenantId, async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId));
      return p;
    });
    if (payment?.method === 'checkout') return this.gateways.verify(tenantId, paymentId);
    const open = payment?.status === 'processing' || (recheck && payment?.status === 'expired');
    if (!payment || !open || !payment.checkoutRequestId || !payment.collectionAccountId) return 'final';
    const row = await this.settings.getCollectionRow(tenantId, payment.collectionAccountId);
    if (row.type === 'paystack') return this.verifyPaystack(tenantId, payment, row);
    const account = asDarajaAccount(row);
    let result;
    try {
      result = await this.daraja.stkQuery(this.creds.resolve(account), account.shortcode, payment.checkoutRequestId);
    } catch (err) {
      await this.db.withTenant(tenantId, (tx) =>
        tx.update(payments).set({ queryAttempts: sql`${payments.queryAttempts} + 1` }).where(eq(payments.id, paymentId)),
      );
      this.logger.warn({ paymentId, err: (err as Error).message }, 'STK query error');
      void this.alerts.noteStkFailure(`query:${(err as Error).message}`, tenantId);
      return 'pending';
    }
    await this.db.withTenant(tenantId, (tx) =>
      tx.update(payments).set({ queryAttempts: sql`${payments.queryAttempts} + 1` }).where(eq(payments.id, paymentId)),
    );
    if (result.resultCode === null) return 'pending';
    if (result.resultCode === '0') {
      // The callback carries the M-Pesa code, so it gets a head start. After that Safaricom's own
      // answer is proof enough: the customer paid and must not wait for a callback that was lost.
      // A callback or C2B confirmation that still arrives only adds its code.
      const credit = Date.now() - payment.createdAt.getTime() >= CALLBACK_WAIT_MS;
      const outcome = await this.db.withTenant(tenantId, async (tx) => {
        const p = await this.ledger.lock(tx, paymentId);
        if (!p) return null;
        await this.ledger.event(tx, p, 'query_success', p.status, { resultDesc: result.resultDesc });
        return credit ? this.ledger.confirm(tx, paymentId, { amountReceived: p.amount, raw: { confirmedBy: 'stk_query' } }) : null;
      });
      if (outcome) await this.ledger.notifyCredited(outcome);
      return credit ? 'final' : 'pending';
    }
    const status = result.resultCode === '1032' ? 'cancelled' : 'failed';
    await this.db.withTenant(tenantId, async (tx) => {
      await this.ledger.fail(tx, paymentId, status, result.resultDesc || `Result ${result.resultCode}`);
      // Answered: stop asking about an expired prompt.
      if (payment.status === 'expired') await tx.update(payments).set({ queryAttempts: STK_RECHECK_MAX_QUERIES }).where(eq(payments.id, paymentId));
    });
    return 'final';
  }

  /** Worker: ask Paystack for the outcome when the webhook hasn't arrived (it settles here too). */
  private async verifyPaystack(tenantId: string, payment: typeof payments.$inferSelect, account: CollectionAccountRow): Promise<'final' | 'pending'> {
    const bump = () =>
      this.db.withTenant(tenantId, (tx) => tx.update(payments).set({ queryAttempts: sql`${payments.queryAttempts} + 1` }).where(eq(payments.id, payment.id)));
    let t;
    try {
      if (!account.paystackSecretKeyEnc) throw new PaystackError('Paystack secret key is not configured');
      t = await this.paystack.verify(decryptSecret(account.paystackSecretKeyEnc, tenantId), payment.checkoutRequestId!);
    } catch (err) {
      await bump();
      this.logger.warn({ paymentId: payment.id, err: (err as Error).message }, 'Paystack verify error');
      return 'pending';
    }
    await bump();
    const notices = noNotices();
    const result = await this.db.withTenant(tenantId, async (tx) => {
      const p = await this.ledger.lock(tx, payment.id);
      return p ? this.paystackSettlement.apply(tx, p, t, notices) : 'ignored';
    });
    await this.ledger.deliver(tenantId, notices);
    return result === 'ignored' ? 'pending' : 'final';
  }

  /** Worker: STK not completed in 10 minutes. A later success callback is still credited once. */
  async expireStk(tenantId: string, paymentId: string) {
    await this.db.withTenant(tenantId, async (tx) => {
      const [p] = await tx.select({ method: payments.method }).from(payments).where(eq(payments.id, paymentId));
      await this.ledger.fail(tx, paymentId, 'expired', p?.method === 'checkout' ? 'Not paid within 2 hours' : 'No confirmation from M-Pesa within 10 minutes');
    });
  }

  // ------------------------------------------------------------------ Claims & manual

  /** Subscriber reports a Paybill/Till or bank payment made outside the app. Staff approve it. */
  async claim(sub: SubscriberPrincipal, input: ClaimInput): Promise<PaymentDto> {
    const reference = input.reference.trim().toUpperCase();
    const provider = input.provider === 'other' ? ('manual' as const) : input.provider;
    return this.db.tx(async (tx) => {
      await this.assertTenantCanCollect(tx, sub.tenantId);
      let via: string | null = null;
      if (input.provider === 'other') {
        const [m] = input.methodId ? await tx.select({ label: offlinePayMethods.label }).from(offlinePayMethods).where(eq(offlinePayMethods.id, input.methodId)) : [];
        if (!m) throw badRequest('PAY_METHOD_REQUIRED', 'Choose how you paid');
        via = m.label;
      }
      const [existing] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.tenantId, sub.tenantId), eq(payments.provider, provider), eq(payments.providerReceipt, reference)))
        .for('update');
      if (existing) {
        if (existing.customerId === sub.id) return toPaymentDto(existing);
        if (!existing.customerId && existing.status === 'pending_approval') {
          const [u] = await tx
            .update(payments)
            .set({ raw: { ...(existing.raw ?? {}), claimedByCustomerId: sub.id, claimNote: input.note ?? null } })
            .where(eq(payments.id, existing.id))
            .returning();
          await this.ledger.event(tx, existing, 'claimed', existing.status, { customerId: sub.id });
          return toPaymentDto({ ...u, customerId: null });
        }
        throw conflict('REFERENCE_ALREADY_USED', 'This transaction reference has already been recorded');
      }
      // Sent twice by the same customer. Someone else's claim with this code is no obstacle: it proves nothing.
      const [mine] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.customerId, sub.id), eq(payments.provider, provider), eq(payments.claimedReference, reference)))
        .orderBy(desc(payments.createdAt))
        .limit(1);
      if (mine) return toPaymentDto(mine);
      if (input.invoiceId) {
        const [inv] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.id, input.invoiceId), eq(invoices.customerId, sub.id)));
        if (!inv) throw notFound('Invoice', 'INVOICE_NOT_FOUND');
      }
      const [p] = await tx
        .insert(payments)
        .values({
          tenantId: sub.tenantId,
          customerId: sub.id,
          invoiceId: input.invoiceId ?? null,
          provider,
          method: 'claim',
          status: 'pending_approval',
          amount: input.amount,
          claimedReference: reference,
          accountReference: sub.accountNumber,
          description: `${via ? `Paid via ${via}` : 'Customer payment claim'}${input.note ? `: ${input.note.slice(0, 120)}` : ''}`,
          paidAt: input.paidAt ? new Date(input.paidAt) : null,
          submittedByType: 'subscriber',
          submittedById: sub.id,
        })
        .returning();
      await this.ledger.event(tx, p, 'claim_submitted', 'pending_approval', { reference });
      return toPaymentDto(p);
    });
  }

  /** The code is already on a payment, or the same customer's payment with it is waiting for approval. */
  private async assertUnusedReference(tx: Tx, tenantId: string, customerId: string, provider: PaymentProvider, reference: string) {
    const [dup] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.provider, provider),
          or(
            eq(payments.providerReceipt, reference),
            and(eq(payments.claimedReference, reference), eq(payments.customerId, customerId), eq(payments.status, 'pending_approval')),
          ),
        ),
      )
      .limit(1);
    if (dup) throw conflict('REFERENCE_ALREADY_USED', 'This transaction reference has already been recorded');
  }

  /** Staff records a cash/bank/M-Pesa payment. It needs approval (owner may self-approve). */
  async recordManual(
    staff: StaffPrincipal,
    input: { customerId: string; amount: number; provider: 'mpesa' | 'bank' | 'manual'; reference?: string; note?: string; paidAt?: string },
  ): Promise<PaymentDto> {
    return this.db.tx(async (tx) => {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt)));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const reference = input.reference?.trim().toUpperCase() || null;
      if (reference) await this.assertUnusedReference(tx, staff.tenantId, input.customerId, input.provider, reference);
      const [p] = await tx
        .insert(payments)
        .values({
          tenantId: staff.tenantId,
          customerId: input.customerId,
          provider: input.provider,
          method: 'manual',
          status: 'pending_approval',
          amount: input.amount,
          claimedReference: reference,
          description: input.note?.slice(0, 200) || 'Manual payment',
          paidAt: input.paidAt ? new Date(input.paidAt) : new Date(),
          submittedByType: 'staff',
          submittedById: staff.id,
        })
        .returning();
      await this.ledger.event(tx, p, 'manual_recorded', 'pending_approval', { by: staff.id });
      return toPaymentDto(p);
    });
  }

  /**
   * A payment recorded by another system through the API. Without `credit` it waits for a staff
   * member to approve it, like a manual payment; with `credit` (scope payments:credit) it is
   * credited at once. `idempotencyKey` makes retries safe: the same key returns the same payment.
   */
  async recordFromApi(
    tenantId: string,
    key: { id: string; name: string },
    input: { customerId: string; amount: number; provider: 'mpesa' | 'bank' | 'manual'; reference?: string; note?: string; paidAt?: string; idempotencyKey?: string },
    credit: boolean,
  ): Promise<PaymentDto & { replayed?: boolean }> {
    const idem = input.idempotencyKey ? `api:${key.id}:${input.idempotencyKey}` : null;
    const result = await this.db.tx(async (tx) => {
      if (idem) {
        const [prev] = await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.idempotencyKey, idem)));
        if (prev) return { kind: 'replay' as const, p: prev };
      }
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt)));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const reference = input.reference?.trim().toUpperCase() || null;
      if (reference) await this.assertUnusedReference(tx, tenantId, input.customerId, input.provider, reference);
      const [p] = await tx
        .insert(payments)
        .values({
          tenantId,
          customerId: input.customerId,
          provider: input.provider,
          method: 'manual',
          status: 'pending_approval',
          amount: input.amount,
          claimedReference: reference,
          idempotencyKey: idem,
          description: input.note?.slice(0, 200) || `Recorded through the API (${key.name})`,
          paidAt: input.paidAt ? new Date(input.paidAt) : new Date(),
          submittedByType: 'system',
          raw: { apiKeyId: key.id, apiKeyName: key.name },
        })
        .returning();
      await this.ledger.event(tx, p, 'manual_recorded', 'pending_approval', { by: `api:${key.name}` });
      if (!credit) return { kind: 'recorded' as const, p };
      const r = await this.ledger.confirm(tx, p.id, { amountReceived: input.amount, customerId: input.customerId, vouched: true });
      if (r.outcome !== 'credited') throw conflict('PAYMENT_NOT_CREDITABLE', r.outcome === 'not_creditable' ? r.reason : 'Already credited');
      return { kind: 'credited' as const, r };
    });
    if (result.kind === 'replay') return { ...toPaymentDto(result.p), replayed: true };
    if (result.kind === 'credited') {
      await this.ledger.notifyCredited(result.r);
      return toPaymentDto(result.r.payment);
    }
    return toPaymentDto(result.p);
  }

  /**
   * Gives a waiting payment to its customer. When the customer already has an equal credit without a
   * code, it is refused until staff say: the same money (`sameAs`, nothing is credited), or separate.
   */
  async approve(staff: StaffPrincipal, paymentId: string, input: { amount?: number; customerId?: string; note?: string; sameAs?: string; separateFrom?: string[] }): Promise<PaymentDto> {
    const notices = noNotices();
    const result = await this.db.tx(async (tx): Promise<ConfirmOutcome | { outcome: 'same'; payment: typeof payments.$inferSelect }> => {
      // Earlier payments are locked before the waiting one, as when a code arrives.
      const named = new Map<string, typeof payments.$inferSelect | undefined>();
      for (const id of [...new Set([...(input.sameAs ? [input.sameAs] : []), ...(input.separateFrom ?? [])])].sort()) named.set(id, await this.ledger.lock(tx, id));
      const first = input.sameAs ? named.get(input.sameAs) : undefined;
      const p = await this.ledger.lock(tx, paymentId);
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (p.status !== 'pending_approval') throw conflict('PAYMENT_NOT_PENDING', `Payment is ${p.status}`);
      if (p.heldAgainstId) throw conflict('PAYMENT_HELD', 'This payment may be a repeat. Decide on it under Possible repeats');
      if (p.submittedByType === 'staff' && p.submittedById === staff.id && !staff.isOwner) {
        throw forbidden('A different staff member must approve a payment you recorded', 'MAKER_CHECKER');
      }
      const claimedBy = (p.raw as { claimedByCustomerId?: string } | null)?.claimedByCustomerId;
      const customerId = input.customerId ?? p.customerId ?? claimedBy;
      if (!customerId) throw badRequest('CUSTOMER_REQUIRED', 'Choose the customer this payment belongs to');
      const [c] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));
      if (!c) throw notFound('Customer', 'CUSTOMER_NOT_FOUND');
      const amount = input.amount ?? p.amountReceived ?? p.amount;
      const code = p.providerReceipt ? null : p.claimedReference;
      // A typed code that is on a credited payment answers the question by itself.
      if (!code || !(await this.ledger.byCode(tx, p.tenantId, p.provider, code, p.id))?.creditedAt) {
        await this.ledger.lockCustomer(tx, customerId);
        const before = await this.matching.saidSeparate(tx, p.id);
        const equals = await this.matching.codelessEquals(tx, customerId, { ...p, amount, at: p.paidAt ?? p.createdAt }, before);
        if (input.sameAs) {
          if (!first || !equals.some((e) => e.id === first.id)) throw conflict('REPEAT_CHANGED', 'The earlier payment has changed. Look at it again.');
          return { outcome: 'same', payment: await this.matching.sameMoney(tx, first, p, staff.id, input.note ?? null, notices) };
        }
        const open = equals.find((e) => !input.separateFrom?.includes(e.id));
        if (open) this.matching.askStaff(open);
        if (equals.length) {
          if (!before.length) await this.matching.decide(tx, p, 'held_separate', equals[0].id, staff.id, input.note ?? null);
          await this.ledger.event(tx, p, 'not_a_repeat', p.status, { of: equals.map((e) => e.id), by: staff.id });
        }
      } else if (input.sameAs) throw conflict('PAYMENT_ALREADY_RECORDED', 'This code is already on a credited payment. Nothing was credited again');
      const r = await this.ledger.confirm(tx, p.id, {
        amountReceived: amount,
        customerId,
        approvedById: staff.id,
        raw: input.note ? { approvalNote: input.note } : undefined,
      });
      if (r.outcome === 'not_creditable') throw conflict('PAYMENT_NOT_CREDITABLE', r.reason);
      return r;
    });
    await this.ledger.deliver(staff.tenantId, notices);
    if (result.outcome === 'same') return toPaymentDto(result.payment);
    // After saving: a claim whose payment was already credited stays closed.
    if (result.outcome !== 'credited') throw conflict('PAYMENT_ALREADY_RECORDED', 'This code is already on a credited payment. Nothing was credited again');
    await this.ledger.notifyCredited(result);
    return toPaymentDto(result.payment);
  }

  async reject(staff: StaffPrincipal, paymentId: string, reason: string): Promise<PaymentDto> {
    return this.db.tx(async (tx) => {
      const p = await this.ledger.lock(tx, paymentId);
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (p.status !== 'pending_approval') throw conflict('PAYMENT_NOT_PENDING', `Payment is ${p.status}`);
      if (p.heldAgainstId) throw conflict('PAYMENT_HELD', 'This money was received. Decide on it under Possible repeats');
      const [u] = await tx
        .update(payments)
        .set({ status: 'failed', failureReason: reason, approvedById: staff.id, approvedAt: new Date() })
        .where(eq(payments.id, p.id))
        .returning();
      await this.ledger.event(tx, p, 'rejected', 'failed', { reason, by: staff.id });
      return toPaymentDto(u);
    });
  }

  // ------------------------------------------------------------------ Reads

  async get(principal: Principal, id: string): Promise<PaymentDto> {
    return this.db.tx(async (tx) => {
      const [p] = await tx.select().from(payments).where(eq(payments.id, id));
      if (!p) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (principal.type === 'subscriber' && p.customerId !== principal.id) throw notFound('Payment', 'PAYMENT_NOT_FOUND');
      if (principal.type === 'staff' && !principal.permissions.has('payments.view')) throw forbidden('Missing permission payments.view', 'MISSING_PERMISSION');
      if (principal.type === 'subscriber' && p.status === 'duplicate' && p.duplicateOfId) {
        // The customer's money is on the other record: their payment screen should say it arrived.
        const [first] = await tx.select({ creditedAt: payments.creditedAt, customerId: payments.customerId }).from(payments).where(eq(payments.id, p.duplicateOfId));
        if (first?.creditedAt && first.customerId === principal.id) return toPaymentDto({ ...p, status: 'success' });
      }
      return toPaymentDto(p);
    });
  }

  private filters(q: Omit<ListPaymentsQuery, 'page' | 'limit'>): SQL | undefined {
    const conds: SQL[] = [];
    if (q.status) conds.push(eq(payments.status, q.status));
    if (q.method) conds.push(eq(payments.method, q.method as typeof payments.$inferSelect.method));
    if (q.customerId) conds.push(heldBy(q.customerId, 'payments'));
    if (q.from) conds.push(gte(payments.createdAt, new Date(q.from)));
    if (q.to) conds.push(lte(payments.createdAt, new Date(q.to)));
    if (q.search) {
      const s = `%${q.search.trim()}%`;
      conds.push(or(ilike(payments.providerReceipt, s), ilike(payments.claimedReference, s), ilike(payments.accountReference, s), ilike(payments.phone, s), ilike(payments.payerName, s))!);
    }
    return conds.length ? and(...conds) : undefined;
  }

  /** Each payment is shown with the customer who has its money now. */
  async list(q: ListPaymentsQuery) {
    const paidFor = alias(customers, 'paid_for');
    return this.db.tx(async (tx) => {
      const where = this.filters(q);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(payments).where(where);
      const rows = await tx
        .select({ p: payments, holderId: customers.id, customerName: customers.fullName, accountNumber: customers.accountNumber, paidForName: paidFor.fullName, paidForAccount: paidFor.accountNumber })
        .from(payments)
        .leftJoin(customers, eq(customers.id, paymentHolder('payments')))
        .leftJoin(paidFor, eq(paidFor.id, payments.customerId))
        .where(where)
        .orderBy(desc(payments.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => ({
          ...toPaymentDto(r.p),
          customerId: r.holderId ?? r.p.customerId,
          customerName: r.customerName,
          customerAccountNumber: r.accountNumber,
          movedFrom: r.holderId && r.p.customerId && r.holderId !== r.p.customerId ? { name: r.paidForName, accountNumber: r.paidForAccount } : null,
        })),
        total,
        q,
      );
    });
  }

  /**
   * Unmatched Till/C2B (and similar) awaiting staff allocation: no customer yet,
   * still pending_approval (or pending C2B that never matched).
   */
  async listSuspense(q: { page: number; limit: number; search?: string }) {
    return this.db.tx(async (tx) => {
      const conds: SQL[] = [
        isNull(payments.customerId),
        or(
          eq(payments.status, 'pending_approval'),
          and(eq(payments.status, 'pending'), eq(payments.method, 'c2b')),
        )!,
      ];
      if (q.search) {
        const s = `%${q.search.trim()}%`;
        conds.push(or(ilike(payments.providerReceipt, s), ilike(payments.claimedReference, s), ilike(payments.accountReference, s), ilike(payments.phone, s), ilike(payments.payerName, s))!);
      }
      const where = and(...conds);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(payments).where(where);
      const rows = await tx
        .select()
        .from(payments)
        .where(where)
        .orderBy(desc(payments.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((p) => ({ ...toPaymentDto(p), customerName: null, customerAccountNumber: null })),
        total,
        q,
      );
    });
  }

  async listForCustomer(customerId: string, q: { page: number; limit: number }) {
    return this.db.tx(async (tx) => {
      const where = and(heldBy(customerId, 'payments'), inArray(payments.status, ['pending', 'processing', 'pending_approval', 'success', 'failed', 'cancelled', 'expired', 'reversed']));
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(payments).where(where);
      const rows = await tx.select().from(payments).where(where).orderBy(desc(payments.createdAt)).limit(q.limit).offset(offsetOf(q));
      // Money moved here was paid by, or for, somebody else: their number and name stay private.
      return paged(rows.map((p) => (p.customerId === customerId ? toPaymentDto(p) : { ...toPaymentDto(p), customerId, phone: null, payerName: null, accountReference: null })), total, q);
    });
  }

  async exportCsv(q: Omit<ListPaymentsQuery, 'page' | 'limit'>): Promise<string> {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select({ p: payments, customerName: customers.fullName, accountNumber: customers.accountNumber })
        .from(payments)
        .leftJoin(customers, eq(customers.id, paymentHolder('payments')))
        .where(this.filters(q))
        .orderBy(desc(payments.createdAt))
        .limit(50_000);
      const header = ['created_at', 'paid_at', 'status', 'method', 'provider', 'receipt', 'amount', 'amount_received', 'account', 'customer', 'phone', 'description', 'claimed_code', 'amount_exact'];
      const lines = rows.map(({ p, customerName, accountNumber }) =>
        csvRow([p.createdAt.toISOString(), p.paidAt?.toISOString(), p.status, p.method, p.provider, p.providerReceipt, p.amount, p.amountReceived, accountNumber ?? p.accountReference, customerName, p.phone, p.description, p.claimedReference, p.amountReceivedCents === null ? null : p.amountReceivedCents / 100]),
      );
      return [header.join(','), ...lines].join('\n');
    });
  }
}
