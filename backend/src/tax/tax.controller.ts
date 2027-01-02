import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, Public, RequirePermissions, RequireStepUp } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { listOf } from '../common/pagination';
import { zBody } from '../common/zod.pipe';
import { TaxAccess } from './tax-access.service';
import { TaxSellers } from './tax-sellers.service';
import { TaxSender } from './tax-sender.service';
import { byHandSchema, connectSchema, detailsSchema, docsSchema, linesSchema, modeSchema, periodSchema, pinSchema, retrySchema, stepSchema } from './tax.schemas';

/**
 * Settings → Tax & eTIMS of one ISP. While NetPort keeps it hidden nobody holds `tax.view`
 * (principal.loader.ts) and the guard answers as for an address that does not exist.
 */
@Principals('staff')
@RequirePermissions('tax.view')
@Controller('tax')
export class TaxController {
  constructor(private readonly sellers: TaxSellers) {}

  @Get()
  overview(@CurrentStaff() s: StaffPrincipal) {
    return this.sellers.overview(s.tenantId);
  }

  @RequirePermissions('tax.manage')
  @Audit('tax.details_saved', 'tax_seller')
  @Put('details')
  details(@CurrentStaff() s: StaffPrincipal, @Body(zBody(detailsSchema)) b: z.infer<typeof detailsSchema>) {
    return this.sellers.saveDetails(s.tenantId, b);
  }

  @RequirePermissions('tax.manage')
  @Audit('tax.step_ticked', 'tax_seller')
  @Put('steps')
  step(@CurrentStaff() s: StaffPrincipal, @Body(zBody(stepSchema)) b: z.infer<typeof stepSchema>) {
    return this.sellers.saveStep(s.tenantId, b.step, b.done, s.name);
  }

  @Get('lines')
  async lines(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.sellers.lines(await this.sellers.of(s.tenantId)));
  }

  @RequirePermissions('tax.manage')
  @Audit('tax.codes_confirmed', 'tax_seller')
  @Put('lines')
  async saveLines(@CurrentStaff() s: StaffPrincipal, @Body(zBody(linesSchema)) b: z.infer<typeof linesSchema>) {
    return listOf(await this.sellers.saveLines(s.tenantId, b.lines, s.name));
  }

  /** The key is checked with the provider, kept encrypted and never shown again. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('tax.manage')
  @RequireStepUp()
  @Audit('tax.connected', 'tax_seller')
  @Put('connection')
  connect(@CurrentStaff() s: StaffPrincipal, @Body(zBody(connectSchema)) b: z.infer<typeof connectSchema>) {
    return this.sellers.connect(s.tenantId, b.environment, b.apiKey);
  }

  @RequirePermissions('tax.manage')
  @RequireStepUp()
  @Audit('tax.disconnected', 'tax_seller')
  @Delete('connection')
  disconnect(@CurrentStaff() s: StaffPrincipal) {
    return this.sellers.disconnect(s.tenantId);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('tax.manage')
  @Audit('tax.test_sent', 'tax_document')
  @HttpCode(200)
  @Post('test')
  test(@CurrentStaff() s: StaffPrincipal) {
    return this.sellers.sendTest(s.tenantId);
  }

  @RequirePermissions('tax.manage')
  @RequireStepUp()
  @Audit('tax.mode_set', 'tax_seller')
  @Put('mode')
  mode(@CurrentStaff() s: StaffPrincipal, @Body(zBody(modeSchema)) b: z.infer<typeof modeSchema>) {
    return this.sellers.setMode(s.tenantId, b.mode, b.startDate);
  }

  @Get('documents')
  documents(@CurrentStaff() s: StaffPrincipal, @Query(zBody(docsSchema)) q: z.infer<typeof docsSchema>) {
    return this.sellers.documents(s.tenantId, q);
  }

  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Audit('tax.exported', 'tax_document')
  @Get('documents.csv')
  csv(@CurrentStaff() s: StaffPrincipal, @Query(zBody(periodSchema)) q: z.infer<typeof periodSchema>) {
    return this.sellers.csv(s.tenantId, q.from, q.to);
  }

  @Get('documents/:id')
  document(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.sellers.document(s.tenantId, id);
  }

  @RequirePermissions('tax.manage')
  @Audit('tax.sent_again', 'tax_document')
  @HttpCode(200)
  @Post('documents/:id/retry')
  retry(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(retrySchema)) b: z.infer<typeof retrySchema>) {
    return this.sellers.retry(s.tenantId, id, b.buyerPin);
  }

  @RequirePermissions('tax.manage')
  @Audit('tax.entered_by_hand', 'tax_document')
  @HttpCode(200)
  @Post('documents/:id/by-hand')
  byHand(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(byHandSchema)) b: z.infer<typeof byHandSchema>) {
    return this.sellers.enterByHand(s.tenantId, id, { kraNumber: b.kraNumber, issuedAt: new Date(`${b.issuedOn}T09:00:00Z`) });
  }

  @Get('days')
  async days(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.sellers.days(s.tenantId));
  }

  @Get('customers/:id')
  customer(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.sellers.customerView(s.tenantId, id);
  }

  @RequirePermissions('tax.manage')
  @Audit('tax.customer_pin_saved', 'customer')
  @Put('customers/:id/pin')
  customerPin(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(pinSchema)) b: z.infer<typeof pinSchema>) {
    return this.sellers.saveCustomerPin(s.tenantId, id, b.kraPin);
  }

  /** Tax invoices NetPort gave this ISP for its own bills. Empty until NetPort offers them. */
  @RequirePermissions('billing.manage')
  @Get('from-netport')
  async fromNetport(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.sellers.fromNetport(s.tenantId));
  }
}

/** The customer's own tax invoices and KRA PIN. "Not available" is all they hear until their ISP issues them. */
@Principals('subscriber')
@Controller('me/tax')
export class MeTaxController {
  constructor(
    private readonly sellers: TaxSellers,
    private readonly access: TaxAccess,
  ) {}

  @Get()
  async mine(@CurrentSubscriber() c: SubscriberPrincipal) {
    return (await this.access.isOpen(c.tenantId)) ? this.sellers.customerView(c.tenantId, c.id) : { available: false, kraPin: null, invoices: [] };
  }

  @Audit('tax.customer_pin_saved', 'customer')
  @Put('pin')
  async pin(@CurrentSubscriber() c: SubscriberPrincipal, @Body(zBody(pinSchema)) b: z.infer<typeof pinSchema>) {
    await this.access.assertOpen(c.tenantId);
    return this.sellers.saveCustomerPin(c.tenantId, c.id, b.kraPin);
  }
}

/**
 * The provider tells us that a document changed. We believe nothing in the message: it only makes us
 * ask the provider sooner. The address holds a secret that only the provider was given.
 */
@SkipThrottle()
@Public()
@Controller('webhooks/tax')
export class TaxWebhookController {
  constructor(private readonly sender: TaxSender) {}

  @HttpCode(200)
  @Post(':token')
  async receive(@Param('token') token: string, @Body() body: unknown) {
    const number = (body as { data?: { trader_invoice_number?: unknown } } | null)?.data?.trader_invoice_number;
    if (/^[0-9a-f]{64}$/.test(token) && typeof number === 'string' && number.length <= 60) await this.sender.hint(token, number);
    return { received: true };
  }
}
