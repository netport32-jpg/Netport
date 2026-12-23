import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { PauseService } from '../billing/pause.service';

const daysSchema = z.object({ days: z.number().int().min(1).max(90) }).strict();

/** Pause and resume a home plan: the subscriber (when the ISP allows it) or staff. */
@Controller()
export class PauseController {
  constructor(private readonly pauses: PauseService) {}

  @Principals('subscriber')
  @Throttle({ default: { limit: 6, ttl: 3_600_000 } })
  @Audit('subscription.pause', 'customer')
  @HttpCode(200)
  @Post('me/subscription/pause')
  pauseMine(@CurrentSubscriber() sub: SubscriberPrincipal, @Body(zBody(daysSchema)) b: { days: number }) {
    return this.pauses.pause(sub.tenantId, sub.id, b.days, { type: 'subscriber', id: sub.id });
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: 6, ttl: 3_600_000 } })
  @Audit('subscription.resume', 'customer')
  @HttpCode(200)
  @Post('me/subscription/resume')
  resumeMine(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.pauses.resume(sub.tenantId, sub.id, { type: 'subscriber', id: sub.id });
  }

  @Principals('staff')
  @RequirePermissions('customers.suspend')
  @Audit('subscription.pause', 'customer')
  @HttpCode(200)
  @Post('customers/:id/pause')
  pause(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(daysSchema)) b: { days: number }) {
    return this.pauses.pause(s.tenantId, id, b.days, { type: 'staff', id: s.support ? null : s.id });
  }

  @Principals('staff')
  @RequirePermissions('customers.suspend')
  @Audit('subscription.resume', 'customer')
  @HttpCode(200)
  @Post('customers/:id/resume')
  resume(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.pauses.resume(s.tenantId, id, { type: 'staff', id: s.support ? null : s.id });
  }
}
