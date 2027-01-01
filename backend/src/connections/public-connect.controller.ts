import { Body, Controller, Get, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { z } from 'zod';
import { runForTenant } from '../common/context';
import { Public } from '../common/decorators';
import { zBody } from '../common/zod.pipe';
import { CaptchaService } from '../auth/captcha.service';
import { safeOrigin } from '../payments/gateways/gateways.controller';
import { TenantResolver, type PublicTenant } from '../tenancy/tenant-resolver.service';
import { askSchema, checkoutSchema, emptySchema, paySchema } from './connections.dto';
import { ConnectionsService } from './connections.service';

/**
 * Asking to be connected, and the private tracking page. Nobody signs in: the random token in the
 * link is the only key, it opens one request of the ISP whose page this is, and answers under it
 * are never stored by browsers or proxies.
 */
@Public()
@Controller('public/connect')
export class PublicConnectController {
  constructor(
    private readonly tenants: TenantResolver,
    private readonly connections: ConnectionsService,
    private readonly captcha: CaptchaService,
  ) {}

  private async inTenant<T>(req: Request, fn: (tenant: PublicTenant) => Promise<T>): Promise<T> {
    const tenant = await this.tenants.require(req);
    return runForTenant(tenant.id, () => fn(tenant));
  }

  @Get()
  info(@Req() req: Request) {
    return this.inTenant(req, (t) => this.connections.info(t));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @Post()
  ask(@Req() req: Request, @Body(zBody(askSchema)) b: z.infer<typeof askSchema>) {
    const { captchaToken, ...ask } = b;
    return this.inTenant(req, async (t) => {
      await this.captcha.verify(req, captchaToken, 'new-request');
      return this.connections.ask(t, ask);
    });
  }

  /** The page asks again every few seconds while a payment is open, often from a shared address. */
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @Get(':token')
  track(@Req() req: Request, @Param('token') token: string) {
    return this.inTenant(req, () => this.connections.track(token));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post(':token/pay')
  pay(@Req() req: Request, @Param('token') token: string, @Body(zBody(paySchema)) b: z.infer<typeof paySchema>) {
    return this.inTenant(req, () => this.connections.pay(token, b));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post(':token/checkout')
  checkout(@Req() req: Request, @Param('token') token: string, @Body(zBody(checkoutSchema)) b: z.infer<typeof checkoutSchema>) {
    return this.inTenant(req, () => this.connections.checkout(token, { ...b, returnOrigin: safeOrigin(b.returnOrigin) }));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post(':token/login-link')
  loginLink(@Req() req: Request, @Param('token') token: string, @Body(zBody(emptySchema)) _b: z.infer<typeof emptySchema>) {
    return this.inTenant(req, () => this.connections.loginLink(token));
  }
}
