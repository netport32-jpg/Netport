import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Query, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Public } from '../common/decorators';
import { AppError, unauthorized } from '../common/errors';
import { zBody } from '../common/zod.pipe';
import { env } from '../config/env';
import { RouterKeysService } from '../network/router-keys.service';
import { RadiusService, type RadiusAttrs } from './radius.service';

const attrsSchema = z.record(z.string().max(64), z.unknown()).refine((o) => Object.keys(o).length <= 200, 'Too many attributes');
const batchSchema = z.object({ events: z.array(z.object({ attrs: attrsSchema, at: z.string().max(40).optional() }).strict()).min(1).max(250) }).strict();
const digest = (v: string) => createHash('sha256').update(v).digest();

const MAX_REPLAY_MS = 7 * 86_400_000;
/** Trusted only within the past week: a hub with a wrong clock must not write nonsense. */
export function eventAt(header: string | undefined, now = new Date()): Date {
  const t = header ? Date.parse(header) : NaN;
  return Number.isFinite(t) && t <= now.getTime() && t > now.getTime() - MAX_REPLAY_MS ? new Date(t) : now;
}

/**
 * Called only by NetPort hubs (FreeRADIUS rlm_rest), never by browsers. Authenticated by
 * HUB_API_TOKEN; exempt from the per-IP throttle because every login on a hub shares one IP.
 */
@Public()
@SkipThrottle()
@Controller('radius')
export class RadiusController {
  constructor(
    private readonly radius: RadiusService,
    private readonly keys: RouterKeysService,
  ) {}

  private assertHub(authz: string | undefined) {
    if (!env.HUB_API_TOKEN) throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'RADIUS_DISABLED', 'RADIUS API is not configured');
    const given = /^Bearer (.+)$/.exec(authz ?? '')?.[1] ?? '';
    // Compare digests: constant time regardless of input length.
    if (!timingSafeEqual(digest(given), digest(env.HUB_API_TOKEN))) throw unauthorized();
  }

  @Get('client')
  async client(@Headers('authorization') authz: string | undefined, @Query('ip') ip: string, @Query('proven') proven: string | undefined, @Res() res: Response) {
    this.assertHub(authz);
    const reply = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip ?? '') ? await this.radius.client(ip, typeof proven === 'string' ? proven : undefined) : null;
    if (!reply) {
      res.status(404).json({});
      return;
    }
    res.status(200).json(reply);
  }

  /** A hub that starts loads every router before it answers any: also the ones cancelled while it was off. */
  @Get('peers')
  peers(@Headers('authorization') authz: string | undefined) {
    this.assertHub(authz);
    return this.keys.listForHub();
  }

  @Post('authorize')
  @HttpCode(200)
  authorize(@Headers('authorization') authz: string | undefined, @Body(zBody(attrsSchema)) b: RadiusAttrs) {
    this.assertHub(authz);
    return this.radius.authorize(b);
  }

  /** Session updates a hub gathered over a few seconds. */
  @Post('accounting/batch')
  @HttpCode(200)
  accountingBatch(@Headers('authorization') authz: string | undefined, @Body(zBody(batchSchema)) b: z.infer<typeof batchSchema>) {
    this.assertHub(authz);
    return this.radius.accountingBatch(b.events.map((e) => ({ attrs: e.attrs, at: eventAt(e.at) })));
  }

  @Post('accounting')
  @HttpCode(204)
  async accounting(
    @Headers('authorization') authz: string | undefined,
    /** Set when a hub sends accounting it kept while NetPort was unreachable. */
    @Headers('x-netport-event-time') eventTime: string | undefined,
    @Body(zBody(attrsSchema)) b: RadiusAttrs,
  ) {
    this.assertHub(authz);
    await this.radius.accounting(b, eventAt(eventTime));
  }
}
