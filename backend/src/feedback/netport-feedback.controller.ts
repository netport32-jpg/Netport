import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentOwner, CurrentStaff, PlatformRoles, Principals } from '../common/decorators';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { forbidden } from '../common/errors';
import { listOf } from '../common/pagination';
import { zBody } from '../common/zod.pipe';
import { NetportFeedbackService, type FeedbackInput } from './netport-feedback.service';

const kind = z.enum(['idea', 'problem', 'praise']);
const status = z.enum(['new', 'planned', 'in_progress', 'done', 'declined']);
const createSchema = z
  .object({
    kind,
    area: z.string().trim().min(2).max(40),
    title: z.string().trim().min(4).max(120),
    body: z.string().trim().min(10).max(4000),
    page: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

/** An ISP's own ideas and reports to NetPort (any staff member may write). */
@Principals('staff')
@Controller('netport-feedback')
export class NetportFeedbackController {
  constructor(private readonly feedback: NetportFeedbackService) {}

  @Get()
  async list(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.feedback.listOwn(s.tenantId));
  }

  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) b: FeedbackInput) {
    // NetPort's own support visiting an ISP must not write in the ISP's name.
    if (s.support) throw forbidden('Support visits cannot send feedback for the ISP', 'SUPPORT_NOT_ALLOWED');
    return this.feedback.create(s, b);
  }
}

/** NetPort reads every ISP's feedback, answers, and marks what is planned or done. */
@Principals('platform_owner')
@Controller('platform/feedback')
export class PlatformFeedbackController {
  constructor(private readonly feedback: NetportFeedbackService) {}

  @Get()
  list(@Query(zBody(z.object({ status: status.optional(), kind: kind.optional() }).strict())) q: { status?: z.infer<typeof status>; kind?: z.infer<typeof kind> }) {
    return this.feedback.listAll(q);
  }

  @PlatformRoles('support')
  @Audit('feedback.respond', 'platform_feedback')
  @Patch(':id')
  respond(
    @CurrentOwner() o: PlatformOwnerPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(z.object({ status: status.optional(), reply: z.string().trim().max(4000).nullable().optional() }).strict())) b: { status?: z.infer<typeof status>; reply?: string | null },
  ) {
    return this.feedback.respond(o, id, b);
  }
}
