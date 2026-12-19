import { Controller, Headers, HttpCode, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../../common/decorators';
import { PaystackSettlement } from './paystack-settlement.service';

/**
 * Paystack event receiver, one URL per ISP Paystack account. Authenticity comes from the HMAC
 * signature (not the source IP). 200 for anything verified (so Paystack stops retrying), 401 otherwise.
 */
@SkipThrottle()
@Public()
@Controller('webhooks/paystack')
export class PaystackWebhooksController {
  constructor(private readonly settlement: PaystackSettlement) {}

  @Post(':token')
  @HttpCode(200)
  async receive(
    @Param('token') token: string,
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('paystack-signature') signature?: string,
    @Headers('x-paystack-signature') legacySignature?: string,
  ) {
    const result = await this.settlement.handleWebhook({ token, rawBody: req.rawBody, signature, legacySignature });
    if (result === 'unauthorized') throw new UnauthorizedException();
    return { received: true };
  }
}
