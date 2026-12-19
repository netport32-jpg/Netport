import { Controller, Headers, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../common/decorators';
import { PlatformPaymentsService } from './platform-payments.service';

/**
 * Paystack events for NetPort's own account (ISPs paying NetPort). Signed with NetPort's secret
 * key; each event is checked again with Paystack's verify call before anything is marked paid.
 */
@SkipThrottle()
@Public()
@Controller('webhooks/paystack-platform')
export class PlatformPaystackWebhookController {
  constructor(private readonly payments: PlatformPaymentsService) {}

  @Post()
  @HttpCode(200)
  async receive(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-paystack-signature') signature?: string) {
    const r = await this.payments.handlePaystackWebhook({ rawBody: req.rawBody, legacySignature: signature });
    if (r === 'unauthorized') throw new UnauthorizedException();
    return { received: true };
  }
}
