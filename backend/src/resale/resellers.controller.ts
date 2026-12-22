import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ClientThrottle } from '../common/throttle/client-throttle';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentReseller, CurrentStaff, Principals, Public, RequirePermissions } from '../common/decorators';
import type { ResellerPrincipal, StaffPrincipal } from '../common/principal';
import { forbidden } from '../common/errors';
import { zBody, zPassword } from '../common/zod.pipe';
import { respondWithSession } from '../auth/auth.controller';
import { TenantResolver } from '../tenancy/tenant-resolver.service';
import { AccessVouchersService } from './access-vouchers.service';
import { sellBody } from './access-vouchers.controller';
import { resellerBuySchema, resellerInputSchema, resellerPatchSchema, ResellersService } from './resellers.service';

const idem = z.string().trim().min(8).max(80);
const entryBody = z
  .object({ kind: z.enum(['topup', 'payout', 'adjustment']), amount: z.number().int().min(-10_000_000).max(10_000_000), note: z.string().trim().max(200).optional(), idempotencyKey: idem })
  .strict();
const pricesBody = z.object({ prices: z.array(z.object({ planId: z.uuid(), price: z.number().int().min(0).max(1_000_000).nullable() }).strict()).max(100) }).strict();
const pageQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), before: z.iso.datetime().optional() }).strict();
const loginBody = z.object({ phone: z.string().trim().min(9).max(16), password: z.string().min(1).max(128) }).strict();
const passwordBody = z.object({ currentPassword: z.string().min(1).max(128), newPassword: zPassword }).strict();

/** Resellers, ISP side (MASTER_PLAN §5.5). */
@Controller('resellers')
export class ResellersController {
  constructor(private readonly resellers: ResellersService) {}

  @RequirePermissions('resellers.view')
  @Get()
  list() {
    return this.resellers.list();
  }

  @RequirePermissions('resellers.view')
  @Get('report')
  report() {
    return this.resellers.report();
  }

  @RequirePermissions('resellers.view')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.resellers.get(id);
  }

  @RequirePermissions('resellers.view')
  @Get(':id/ledger')
  ledger(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(pageQuery)) q: z.infer<typeof pageQuery>) {
    return this.resellers.ledger(id, q.limit);
  }

  @RequirePermissions('resellers.manage')
  @Audit('reseller.create', 'reseller')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(resellerInputSchema)) b: z.input<typeof resellerInputSchema>) {
    return this.resellers.create(s, b);
  }

  @RequirePermissions('resellers.manage')
  @Audit('reseller.update', 'reseller')
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(resellerPatchSchema)) b: z.input<typeof resellerPatchSchema>) {
    return this.resellers.update(id, b);
  }

  @RequirePermissions('resellers.manage')
  @Audit('reseller.password_reset', 'reseller')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':id/reset-password')
  @HttpCode(200)
  resetPassword(@Param('id', ParseUUIDPipe) id: string) {
    return this.resellers.resetPassword(id);
  }

  /** Cash top-up, payout or correction on the wallet. */
  @RequirePermissions('resellers.manage')
  @Audit('reseller.wallet_entry', 'reseller')
  @Post(':id/entries')
  @HttpCode(200)
  entry(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(entryBody)) b: z.infer<typeof entryBody>) {
    return this.resellers.postEntry(s, id, b);
  }

  @RequirePermissions('resellers.manage')
  @Audit('reseller.prices', 'reseller')
  @Put(':id/prices')
  prices(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(pricesBody)) b: z.infer<typeof pricesBody>) {
    return this.resellers.setPrices(id, b.prices);
  }
}

/** Reseller sign-in (refresh cookie lives under /auth like every other login). */
@Controller('auth/reseller')
export class ResellerAuthController {
  constructor(
    private readonly resellers: ResellersService,
    private readonly tenants: TenantResolver,
  ) {}

  @Public()
  @ClientThrottle(10, 200)
  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body(zBody(loginBody)) b: z.infer<typeof loginBody>) {
    const tenant = await this.tenants.require(req);
    return respondWithSession(res, await this.resellers.login(tenant, b.phone, b.password));
  }
}

/**
 * The reseller's own app (§5.5): stock, buy, sell by SMS, sales, wallet. Every query is
 * scoped to the signed-in reseller; a one-time password must be changed before anything else.
 */
@Principals('reseller')
@Controller('reseller')
export class ResellerAppController {
  constructor(
    private readonly resellers: ResellersService,
    private readonly vouchers: AccessVouchersService,
  ) {}

  private async active(p: ResellerPrincipal) {
    const r = await this.resellers.resellerRow(p.tenantId, p.id);
    if (r.passwordMustChange) throw forbidden('Choose your own password first.', 'PASSWORD_CHANGE_REQUIRED');
    return r;
  }

  @Get('me')
  me(@CurrentReseller() p: ResellerPrincipal) {
    return this.resellers.me(p.tenantId, p.id);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password')
  @HttpCode(200)
  async password(@CurrentReseller() p: ResellerPrincipal, @Body(zBody(passwordBody)) b: z.infer<typeof passwordBody>) {
    await this.resellers.changePassword(p.tenantId, p.id, b.currentPassword, b.newPassword, p.sessionId);
    return { success: true };
  }

  @Get('ledger')
  async ledger(@CurrentReseller() p: ResellerPrincipal, @Query(zBody(pageQuery)) q: z.infer<typeof pageQuery>) {
    await this.active(p);
    return this.resellers.ledger(p.id, q.limit);
  }

  @Get('batches')
  async batches(@CurrentReseller() p: ResellerPrincipal, @Query(zBody(pageQuery)) q: z.infer<typeof pageQuery>) {
    await this.active(p);
    return this.vouchers.listBatches({ resellerId: p.id, limit: q.limit, before: q.before });
  }

  @Get('batches/:id/codes')
  async codes(@CurrentReseller() p: ResellerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.active(p);
    return this.vouchers.codes(id, { resellerId: p.id, markPrinted: true });
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('batches')
  async buy(@CurrentReseller() p: ResellerPrincipal, @Body(zBody(resellerBuySchema)) b: z.infer<typeof resellerBuySchema>) {
    await this.active(p);
    const r = await this.resellers.buy(p.tenantId, p.id, b);
    return { batch: await this.vouchers.batch(r.batchId, { resellerId: p.id }), balance: r.balance };
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('sell')
  @HttpCode(200)
  async sell(@CurrentReseller() p: ResellerPrincipal, @Body(zBody(sellBody)) b: z.infer<typeof sellBody>) {
    const r = await this.active(p);
    const catalog = await this.resellers.me(p.tenantId, p.id).then((m) => m.catalog);
    if (!catalog.some((c) => c.planId === b.planId)) throw forbidden('This package is not available to resellers.', 'PACKAGE_NOT_AVAILABLE');
    return this.vouchers.sell(p.tenantId, { planId: b.planId, phone: b.phone, saleKey: b.idempotencyKey }, { type: 'reseller', id: p.id }, r);
  }

  @Get('sales')
  async sales(@CurrentReseller() p: ResellerPrincipal, @Query(zBody(pageQuery)) q: z.infer<typeof pageQuery>) {
    await this.active(p);
    return this.resellers.sales(p.tenantId, p.id, q);
  }

  /** Lost card: an unsold code from their own stock stops working (no refund: the ISP decides those). */
  @Post('vouchers/:id/void')
  @HttpCode(200)
  async voidCode(@CurrentReseller() p: ResellerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.active(p);
    return this.vouchers.voidCode(id, {}, { type: 'reseller', id: p.id }, { resellerId: p.id });
  }
}
