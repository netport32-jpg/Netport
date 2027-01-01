import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody } from '../common/zod.pipe';
import { BroadcastsService } from './broadcasts.service';

/** Missing (older apps): 'promo' is an offer, everything else a service notice. */
const kind = z.enum(['offer', 'notice']).optional();

const sendSchema = z
  .object({
    kind,
    type: z.enum(['expiry', 'payment', 'outage', 'promo', 'system']),
    title: z.string().trim().min(3).max(80),
    body: z.string().trim().min(1).max(500),
    segment: z.enum(['all', 'active', 'expiring', 'suspended']),
    channels: z
      .array(z.enum(['in_app', 'sms']))
      .min(1)
      .max(2)
      .refine((c) => new Set(c).size === c.length, 'Channels must be unique')
      .default(['in_app']),
    templateId: z.uuid().nullable().optional(),
  })
  .strict();

const listSchema = zPageQuery.strict();
const audienceSchema = z
  .object({
    kind,
    segment: z.enum(['all', 'active', 'expiring', 'suspended']),
    type: z.enum(['expiry', 'payment', 'outage', 'promo', 'system']),
    message: z.string().trim().max(700).optional(),
  })
  .strict();

@Controller('broadcasts')
export class BroadcastsController {
  constructor(private readonly broadcasts: BroadcastsService) {}

  @RequirePermissions('broadcasts.send')
  @Get()
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.broadcasts.list(q);
  }

  /** Reach, consent exclusions and SMS cost before sending. */
  @RequirePermissions('broadcasts.send')
  @Get('audience')
  audience(@CurrentStaff() s: StaffPrincipal, @Query(zBody(audienceSchema)) q: z.infer<typeof audienceSchema>) {
    return this.broadcasts.audience(s, q.segment, q.type, q.message, q.kind);
  }

  @RequirePermissions('broadcasts.send')
  @Audit('broadcast.send', 'broadcast')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post()
  send(@CurrentStaff() s: StaffPrincipal, @Body(zBody(sendSchema)) body: z.infer<typeof sendSchema>) {
    return this.broadcasts.send(s, body);
  }
}
