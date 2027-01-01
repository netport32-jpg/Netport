import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env';
import { Public } from '../../common/decorators';
import { DeliveryResultsService } from './delivery-results.service';
import { InboundSmsService } from './inbound-sms.service';
import { SmsGatewaysService } from './sms-gateways.service';

type Payload = Record<string, unknown>;

/** Providers post JSON or forms, some use GET (Vonage): accept both, body wins. */
const merge = (query: Payload, body: unknown): Payload => ({ ...query, ...(body && typeof body === 'object' && !Array.isArray(body) ? (body as Payload) : {}) });

/**
 * Inbound SMS and delivery reports from ISP gateways (§18). The unguessable token in the URL
 * identifies the gateway (providers don't sign these callbacks). Unknown tokens get 404,
 * everything else 200 so providers stop retrying.
 */
@Public()
@Throttle({ default: { limit: 300, ttl: 60_000 } })
@Controller('webhooks/sms')
export class SmsWebhooksController {
  constructor(
    private readonly gateways: SmsGatewaysService,
    private readonly inbound: InboundSmsService,
    private readonly results: DeliveryResultsService,
  ) {}

  /** NetPort's shared sender (platform Africa's Talking posts forms): STOP/START only. */
  @Post('platform/:token')
  @HttpCode(200)
  async platform(@Param('token') token: string, @Query() q: Payload, @Body() body: unknown) {
    this.assertPlatformToken(token);
    return this.inbound.handlePlatformInbound(merge(q, body));
  }

  /** Delivery reports for NetPort's own Africa's Talking account; the same token as for replies. */
  @Post('platform/:token/dlr')
  @HttpCode(200)
  platformDlr(@Param('token') token: string, @Query() q: Payload, @Body() body: unknown) {
    this.assertPlatformToken(token);
    return this.results.platformReport(merge(q, body));
  }

  private assertPlatformToken(token: string) {
    const expected = Buffer.from(env.SMS_INBOUND_TOKEN ?? '');
    const given = Buffer.from(token);
    if (!expected.length || given.length !== expected.length || !timingSafeEqual(given, expected)) throw new NotFoundException();
  }

  // Replies and delivery reports: POST (JSON or form) for most providers, GET for Vonage's default.
  @Post(':token/inbound')
  @HttpCode(200)
  receive(@Param('token') token: string, @Query() q: Payload, @Body() body: unknown) {
    return this.onInbound(token, merge(q, body));
  }

  @Get(':token/inbound')
  receiveGet(@Param('token') token: string, @Query() q: Payload) {
    return this.onInbound(token, q);
  }

  @Post(':token/dlr')
  @HttpCode(200)
  dlr(@Param('token') token: string, @Query() q: Payload, @Body() body: unknown) {
    return this.onDlr(token, merge(q, body));
  }

  @Get(':token/dlr')
  dlrGet(@Param('token') token: string, @Query() q: Payload) {
    return this.onDlr(token, q);
  }

  private async onInbound(token: string, payload: Payload) {
    const gw = await this.gateways.byWebhookToken(token);
    if (!gw) throw new NotFoundException();
    return this.inbound.handleInbound(gw, payload);
  }

  private async onDlr(token: string, payload: Payload) {
    const gw = await this.gateways.byWebhookToken(token);
    if (!gw) throw new NotFoundException();
    return this.inbound.handleDlr(gw, payload);
  }
}
