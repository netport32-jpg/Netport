import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { eq } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, Public, RequirePermissions, RequireStepUp } from '../../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../../common/principal';
import { zBody, zKes } from '../../common/zod.pipe';
import { badRequest, notFound } from '../../common/errors';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { payments } from '../../database/schema';
import { PaymentsService } from '../payments.service';
import { GATEWAY_IDS, OFFLINE_KIND_IDS } from './gateway-providers';
import { PayMethodsService } from '../pay-methods.service';
import { GatewaysService } from './gateways.service';

const zProvider = z.enum(GATEWAY_IDS);
const saveSchema = z
  .object({
    enabled: z.boolean().optional(),
    label: z.string().trim().max(60).nullable().optional(),
    secrets: z.record(z.string(), z.string().max(500)).optional(),
    config: z.record(z.string(), z.union([z.string().max(200), z.number(), z.null()])).optional(),
  })
  .strict();
const checkoutSchema = z
  .object({
    provider: zProvider,
    idempotencyKey: z.string().trim().min(8).max(80),
    planId: z.uuid().optional(),
    invoiceId: z.uuid().optional(),
    amount: zKes.refine((v) => v >= 1, 'Minimum KES 1').optional(),
    voucherCode: z.string().trim().min(2).max(40).optional(),
    /** Where the provider sends the customer back: the app's own origin. */
    returnOrigin: z.string().url().max(200),
  })
  .strict();

const offlineSchema = z
  .object({
    kind: z.enum(OFFLINE_KIND_IDS),
    label: z.string().trim().max(60).nullable().optional(),
    number: z.string().trim().min(2).max(200),
    accountName: z.string().trim().max(120).nullable().optional(),
    reference: z.string().trim().max(80).nullable().optional(),
    instructions: z.string().trim().max(600).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

/** Only an origin, and https unless it is a local dev host. */
export function safeOrigin(raw: string): string {
  try {
    const u = new URL(raw);
    const local = ['localhost', '127.0.0.1'].includes(u.hostname) || u.hostname.endsWith('.localhost');
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u.origin;
  } catch {
    /* fall through */
  }
  return env.PUBLIC_APP_URL.replace(/\/$/, '');
}

@Controller()
export class GatewaysController {
  constructor(
    private readonly gateways: GatewaysService,
    private readonly paymentsSvc: PaymentsService,
    private readonly payMethods: PayMethodsService,
    private readonly db: DatabaseService,
  ) {}

  // ---------- ISP settings ----------

  @RequirePermissions('settings.payments')
  @Get('tenant/payment-gateways')
  async list(@CurrentStaff() s: StaffPrincipal) {
    return { catalog: this.gateways.catalog(), gateways: await this.gateways.list(s.tenantId) };
  }

  @RequirePermissions('settings.payments')
  @RequireStepUp()
  @Audit('payment_gateway.save', 'payment_gateway')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Put('tenant/payment-gateways/:provider')
  save(@CurrentStaff() s: StaffPrincipal, @Param('provider') provider: string, @Body(zBody(saveSchema)) body: z.infer<typeof saveSchema>) {
    return this.gateways.save(s.tenantId, zProvider.parse(provider), body);
  }

  @RequirePermissions('settings.payments')
  @Audit('payment_gateway.toggle', 'payment_gateway')
  @Patch('tenant/payment-gateways/:provider')
  toggle(@CurrentStaff() s: StaffPrincipal, @Param('provider') provider: string, @Body(zBody(z.object({ enabled: z.boolean() }).strict())) b: { enabled: boolean }) {
    return this.gateways.setEnabled(s.tenantId, zProvider.parse(provider), b.enabled);
  }

  /** M-Pesa prompts with the same Paystack key, so it is typed in once. */
  @RequirePermissions('settings.payments')
  @RequireStepUp()
  @Audit('payment_gateway.paystack_prompt', 'payment_gateway')
  @Patch('tenant/payment-gateways/paystack/prompt')
  paystackPrompt(@CurrentStaff() s: StaffPrincipal, @Body(zBody(z.object({ enabled: z.boolean() }).strict())) b: { enabled: boolean }) {
    return this.gateways.setPaystackPrompt(s.tenantId, b.enabled);
  }

  @RequirePermissions('settings.payments')
  @RequireStepUp()
  @Audit('payment_gateway.remove', 'payment_gateway')
  @Delete('tenant/payment-gateways/:provider')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('provider') provider: string) {
    return this.gateways.remove(s.tenantId, zProvider.parse(provider));
  }

  @RequirePermissions('settings.payments')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('tenant/payment-gateways/:provider/test')
  test(@CurrentStaff() s: StaffPrincipal, @Param('provider') provider: string) {
    return this.gateways.test(s.tenantId, zProvider.parse(provider));
  }

  /** What customers see, and why anything is hidden. */
  @RequirePermissions('settings.payments')
  @Get('tenant/pay-methods/shown')
  async shown(@CurrentStaff() s: StaffPrincipal) {
    return { methods: await this.payMethods.shownToCustomers(s.tenantId) };
  }

  // ---------- Pay outside the app ----------

  @RequirePermissions('settings.payments')
  @Get('tenant/pay-methods')
  async listOffline(@CurrentStaff() s: StaffPrincipal) {
    return { catalog: this.gateways.offlineCatalog(), methods: await this.gateways.listOffline(s.tenantId) };
  }

  @RequirePermissions('settings.payments')
  @Audit('pay_method.create', 'pay_method')
  @Post('tenant/pay-methods')
  createOffline(@CurrentStaff() s: StaffPrincipal, @Body(zBody(offlineSchema)) b: z.infer<typeof offlineSchema>) {
    return this.gateways.saveOffline(s.tenantId, null, b);
  }

  @RequirePermissions('settings.payments')
  @Audit('pay_method.update', 'pay_method')
  @Put('tenant/pay-methods/:id')
  updateOffline(@CurrentStaff() s: StaffPrincipal, @Param('id', new ParseUUIDPipe()) id: string, @Body(zBody(offlineSchema)) b: z.infer<typeof offlineSchema>) {
    return this.gateways.saveOffline(s.tenantId, id, b);
  }

  @RequirePermissions('settings.payments')
  @Audit('pay_method.remove', 'pay_method')
  @Delete('tenant/pay-methods/:id')
  removeOffline(@CurrentStaff() s: StaffPrincipal, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.gateways.removeOffline(s.tenantId, id);
  }

  // ---------- Customer checkout ----------

  /** Creates the payment and returns `checkoutUrl`; the app sends the customer there. */
  @Principals('subscriber')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('payments/checkout')
  checkout(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(checkoutSchema)) b: z.infer<typeof checkoutSchema>) {
    if (!b.planId && !b.invoiceId && !b.amount) throw badRequest('AMOUNT_REQUIRED', 'Provide planId, invoiceId or amount');
    const { provider, returnOrigin, ...input } = b;
    return this.paymentsSvc.initiate(sub, input, { gateway: { provider: provider, returnOrigin: safeOrigin(returnOrigin) } });
  }

  /**
   * The page the provider returns to asks here. Anyone with the payment id may trigger a check:
   * it only asks the provider, and answers with the status alone.
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('public/checkout/:id/verify')
  async verify(@Param('id', new ParseUUIDPipe()) id: string) {
    const p = await this.db.asSystem(async (tx) => (await tx.select({ tenantId: payments.tenantId, method: payments.method }).from(payments).where(eq(payments.id, id)))[0]);
    if (!p || p.method !== 'checkout') throw notFound('Payment', 'PAYMENT_NOT_FOUND');
    await this.paymentsSvc.verifyCheckout(p.tenantId, id);
    const after = await this.db.asSystem(async (tx) => (await tx.select({ status: payments.status, amount: payments.amount }).from(payments).where(eq(payments.id, id)))[0]);
    return { status: after?.status ?? 'pending', amount: after?.amount ?? null };
  }

  // ---------- Provider notifications ----------

  @SkipThrottle()
  @Public()
  @Post('webhooks/gateways/:token')
  @HttpCode(200)
  async webhookPost(@Param('token') token: string, @Body() body: unknown, @Query() q: Record<string, unknown>) {
    const named = await this.gateways.webhook(token, body, q);
    for (const id of named?.prompts ?? []) await this.paymentsSvc.queryStk(named!.tenantId, id);
    return { received: true };
  }

  /** Pesapal IPN (GET) expects its ids echoed back with status 200. */
  @SkipThrottle()
  @Public()
  @Get('webhooks/gateways/:token')
  async webhookGet(@Param('token') token: string, @Query() q: Record<string, unknown>, @Req() _req: Request) {
    await this.gateways.webhook(token, {}, q);
    return { orderNotificationType: q.OrderNotificationType ?? 'IPNCHANGE', orderTrackingId: q.OrderTrackingId ?? null, orderMerchantReference: q.OrderMerchantReference ?? null, status: 200 };
  }
}
