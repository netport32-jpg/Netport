import { Body, Controller, Get, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, CurrentSubscriber, Principals } from '../common/decorators';
import type { SubscriberPrincipal } from '../common/principal';
import { offsetOf, paged, zPageQuery } from '../common/pagination';
import { zBody, zEmail, zKes } from '../common/zod.pipe';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { customerCredits, customers, invoices, subscriptions } from '../database/schema';
import { BillingService } from '../billing/billing.service';
import { PaymentsService } from '../payments/payments.service';
import { toInvoiceDto } from '../payments/payment.dto';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { PaymentRoutingService } from '../payments/payment-routing.service';
import { CustomersService } from './customers.service';
import { ConsentService } from '../messaging/consent.service';
import { toSelfDto } from './customer.dto';
import { CustomerLocationService } from './customer-location.service';
import { pointSchema } from './customer-location.controller';
import { LegalService } from '../tenancy/legal.service';
import { GatewaysService } from '../payments/gateways/gateways.service';

const profileSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    email: z.union([z.literal(''), zEmail]).optional(),
    /** Promotional messages opt-in (§7.4). */
    marketingConsent: z.boolean().optional(),
  })
  .strict();

const claimSchema = z
  .object({
    provider: z.enum(['mpesa', 'bank', 'other']),
    /** For 'other': which way to pay (offline method id). */
    methodId: z.uuid().optional(),
    reference: z
      .string()
      .trim()
      .min(6)
      .max(40)
      .regex(/^[A-Za-z0-9-]+$/, 'Use the transaction code exactly as on your receipt'),
    amount: zKes.refine((v) => v >= 1, 'Minimum KES 1'),
    paidAt: z.iso.datetime({ offset: true }).optional(),
    invoiceId: z.uuid().optional(),
    note: z.string().trim().max(200).optional(),
  })
  .strict()
  .refine((b) => b.provider !== 'mpesa' || /^[A-Z0-9]{10}$/i.test(b.reference), {
    path: ['reference'],
    message: 'M-Pesa codes are 10 letters and numbers, e.g. TKL3ABC12X',
  });

const invoiceListSchema = zPageQuery.extend({ status: z.enum(['open', 'paid', 'void']).optional() }).strict();

@Principals('subscriber')
@Controller('me')
export class MeController {
  constructor(
    private readonly db: DatabaseService,
    private readonly customers: CustomersService,
    private readonly billing: BillingService,
    private readonly payments: PaymentsService,
    private readonly settings: TenantSettingsService,
    private readonly routing: PaymentRoutingService,
    private readonly consent: ConsentService,
    private readonly locations: CustomerLocationService,
    private readonly legal: LegalService,
    private readonly gateways: GatewaysService,
  ) {}

  @Get()
  async me(@CurrentSubscriber() sub: SubscriberPrincipal) {
    const [c] = await this.db.tx((tx) => tx.select().from(customers).where(eq(customers.id, sub.id)));
    if (!c) throw notFound('Account', 'ACCOUNT_NOT_FOUND');
    return toSelfDto(c);
  }

  @Patch()
  async updateMe(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(profileSchema)) b: z.infer<typeof profileSchema>) {
    const c = await this.db.tx(async (tx) => {
      if (b.marketingConsent !== undefined) await this.consent.set(tx, sub.tenantId, sub.id, b.marketingConsent, 'app', { type: 'customer', id: sub.id });
      const patch = { ...(b.fullName ? { fullName: b.fullName } : {}), ...(b.email !== undefined ? { email: b.email || null } : {}) };
      const [row] = Object.keys(patch).length
        ? await tx.update(customers).set(patch).where(eq(customers.id, sub.id)).returning()
        : await tx.select().from(customers).where(eq(customers.id, sub.id));
      return row;
    });
    return toSelfDto(c);
  }

  /**
   * "Share my home location" in the app: helps the ISP find the home and group outage reports by
   * area. A point set by the technician or staff is kept (saved: false).
   */
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Audit('subscriber.location_shared', 'customer')
  @Post('location')
  shareLocation(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(pointSchema)) b: z.infer<typeof pointSchema>) {
    return this.locations.setBySubscriber(sub.id, b);
  }

  /** `null` when the customer has never chosen a plan. */
  /** Whether the ISP asks this subscriber to accept (new) terms before using the app. */
  @Get('terms')
  terms(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.legal.statusFor(sub.tenantId, sub.id);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audit('subscriber.terms_accepted', 'customer')
  @Post('terms/accept')
  acceptTerms(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(z.object({ version: z.number().int().min(1) }).strict())) b: { version: number }) {
    return this.legal.accept(sub.tenantId, sub.id, b.version);
  }

  @Get('subscription')
  async subscription(@CurrentSubscriber() sub: SubscriberPrincipal) {
    const s = await this.db.tx((tx) => this.customers.subscriptionFor(tx, sub.id));
    return { subscription: s };
  }

  @Patch('subscription')
  async setAutoRenew(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(z.object({ autoRenew: z.boolean() }).strict())) b: { autoRenew: boolean }) {
    await this.db.tx((tx) => tx.update(subscriptions).set({ autoRenew: b.autoRenew }).where(eq(subscriptions.customerId, sub.id)));
    return this.subscription(sub);
  }

  /** What switching to `planId` costs now and when it takes effect. */
  @Get('plan-change/quote')
  planChangeQuote(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(z.object({ planId: z.uuid() }).strict())) q: { planId: string }) {
    return this.customers.quotePlanChangeFor(sub.tenantId, sub.id, q.planId);
  }

  @Audit('subscriber.plan_change_cancel', 'customer')
  @Post('plan-change/cancel')
  cancelPlanChange(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.customers.cancelPlanChange(sub.tenantId, sub.id, 'subscriber');
  }

  @Get('invoices')
  async invoices(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(invoiceListSchema)) q: z.infer<typeof invoiceListSchema>) {
    return this.db.tx(async (tx) => {
      const where = and(eq(invoices.customerId, sub.id), q.status ? eq(invoices.status, q.status) : undefined);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(invoices).where(where);
      const rows = await tx.select().from(invoices).where(where).orderBy(desc(invoices.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(rows.map(toInvoiceDto), total, q);
    });
  }

  @Get('payments')
  listPayments(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(zPageQuery.strict())) q: { page: number; limit: number }) {
    return this.payments.listForCustomer(sub.id, q);
  }

  @Get('credit')
  async credit(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.db.tx(async (tx) => {
      const entries = await tx
        .select()
        .from(customerCredits)
        .where(eq(customerCredits.customerId, sub.id))
        .orderBy(desc(customerCredits.createdAt))
        .limit(50);
      const money = await this.billing.amountDue(tx, sub.id);
      return {
        balance: money.credit,
        amountDue: money.due,
        entries: entries.map((e) => ({ id: e.id, amount: e.amount, kind: e.kind, note: e.note, createdAt: e.createdAt.toISOString() })),
      };
    });
  }

  /**
   * How this ISP collects money: Paybill/Till details (with the customer's account
   * number as the reference), whether STK prompts are available, and bank options.
   */
  @Get('payment-instructions')
  async paymentInstructions(@CurrentSubscriber() sub: SubscriberPrincipal) {
    // Same routing as STK, so the Paybill shown is the one this subscriber's router collects into.
    const { account } = await this.db.tx((tx) => this.routing.resolve(tx, sub.tenantId, { customerId: sub.id }));
    const banks = (await this.settings.listBankAccounts(sub.tenantId, true)).map((b) => ({ ...b, reference: sub.accountNumber }));
    const money = await this.db.tx((tx) => this.billing.amountDue(tx, sub.id));
    return {
      accountNumber: sub.accountNumber,
      amountDue: money.due,
      // What is left for a package after older debts; below zero when they owe. The pay screen takes
      // it off the package price, so it shows exactly what the prompt will ask for.
      creditBalance: money.available,
      mpesa: account
        ? {
            type: account.type,
            displayName: account.displayName,
            paybill: account.type === 'paybill' ? account.shortcode : null,
            tillNumber: account.type === 'till' ? (account.tillNumber ?? account.shortcode) : null,
            accountReference: account.type === 'paybill' ? sub.accountNumber : null,
            collectionMode: account.collectionMode,
            stkEnabled: account.collectionMode === 'stk_live',
            autoConfirm: account.collectionMode !== 'instructions_only',
          }
        : null,
      banks,
      gateways: await this.gateways.enabledFor(sub.tenantId),
      otherMethods: await this.gateways.offlineFor(sub.tenantId, sub.accountNumber),
    };
  }

  /** Report a Paybill/Till or bank payment made outside the app; staff verify it. */
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Audit('payment.claim', 'payment')
  @Post('payments/claim')
  claim(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(claimSchema)) b: z.infer<typeof claimSchema>) {
    return this.payments.claim(sub, b);
  }
}
