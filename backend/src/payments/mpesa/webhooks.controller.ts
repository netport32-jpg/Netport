import { Body, Controller, HttpCode, Logger, Param, Post, Req } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../../common/decorators';
import { env } from '../../config/env';
import { MpesaCallbacksService, type C2bBody, type StkCallbackBody } from './callbacks.service';
import { PlatformPaymentsService } from '../../platform/platform-payments.service';

const ACCEPTED = { ResultCode: 0, ResultDesc: 'Accepted' };

/**
 * Daraja callback receivers. Paths deliberately avoid "mpesa"/"safaricom"/"query",
 * which Daraja rejects in callback URLs. Responses are always "Accepted" so Safaricom
 * doesn't retry; the outcome is recorded in mpesa_callbacks for reconciliation.
 *
 * IP policy:
 * - `MPESA_CALLBACK_IP_ALLOWLIST` empty → accept + warn once per process (pilot / log-only).
 * - Non-empty → fail closed: non-allowlisted IPs are ignored (still HTTP 200 Accepted).
 */
@SkipThrottle()
@Public()
@Controller('webhooks/lnm')
export class MpesaWebhooksController {
  private readonly logger = new Logger(MpesaWebhooksController.name);
  private readonly allowlist = env.MPESA_CALLBACK_IP_ALLOWLIST;
  private loggedOpenAllowlist = false;

  constructor(
    private readonly callbacks: MpesaCallbacksService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private allowed(req: Request): boolean {
    const ip = (req.ip ?? '').replace(/^::ffff:/, '');
    if (this.allowlist.length === 0) {
      if (!this.loggedOpenAllowlist) {
        this.loggedOpenAllowlist = true;
        this.logger.warn(
          'MPESA_CALLBACK_IP_ALLOWLIST is empty — accepting callbacks from any IP (pilot/log-only). Set Safaricom source IPs for production.',
        );
      }
      this.logger.debug({ ip }, 'M-Pesa callback accepted (allowlist empty)');
      return true;
    }
    const ok = this.allowlist.includes(ip);
    if (!ok) this.logger.warn({ ip }, 'Callback from non-allowlisted IP ignored (fail-closed)');
    return ok;
  }

  @Post('stk/:token')
  @HttpCode(200)
  async stk(@Param('token') token: string, @Body() body: StkCallbackBody, @Req() req: Request) {
    if (this.allowed(req)) await this.callbacks.handleStk(token, body, req.ip);
    return ACCEPTED;
  }

  /** ISP → NetPort SaaS / SMS credit STK (platform Till). */
  @Post('platform/stk/:token')
  @HttpCode(200)
  async platformStk(@Param('token') token: string, @Body() body: StkCallbackBody, @Req() req: Request) {
    if (this.allowed(req)) {
      try {
        const payments = this.moduleRef.get(PlatformPaymentsService, { strict: false });
        if (payments) await payments.handlePlatformStkCallback(token, body);
        else this.logger.warn('PlatformPaymentsService unavailable for platform STK callback');
      } catch (err) {
        this.logger.error({ err }, 'Platform STK callback failed');
      }
    }
    return ACCEPTED;
  }

  @Post('c2b/:token/validate')
  @HttpCode(200)
  async validate(@Param('token') token: string, @Body() body: C2bBody, @Req() req: Request) {
    if (this.allowed(req)) await this.callbacks.handleValidation(token, body, req.ip);
    return ACCEPTED;
  }

  @Post('c2b/:token/confirm')
  @HttpCode(200)
  async confirm(@Param('token') token: string, @Body() body: C2bBody, @Req() req: Request) {
    if (this.allowed(req)) await this.callbacks.handleConfirmation(token, body, req.ip);
    return ACCEPTED;
  }
}
