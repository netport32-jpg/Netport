import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody } from '../common/zod.pipe';
import { CUSTOMER_SEGMENTS } from '../marketing/segments';
import { FEEDBACK_CATEGORIES, FEEDBACK_SUBJECTS, FeedbackService } from './feedback.service';

const requestListSchema = zPageQuery
  .extend({
    status: z.enum(['pending', 'submitted', 'expired']).optional(),
    subjectType: z.enum(FEEDBACK_SUBJECTS).optional(),
    customerId: z.uuid().optional(),
  })
  .strict();

const createRequestSchema = z
  .object({
    customerId: z.uuid().optional(),
    segment: z.enum(CUSTOMER_SEGMENTS).optional(),
    subjectType: z.enum(FEEDBACK_SUBJECTS),
    subjectId: z.string().trim().min(1).max(80).optional(),
    prompt: z.string().trim().min(5).max(300),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
    trigger: z.enum(['manual', 'periodic_nps']).default('manual'),
  })
  .strict()
  .refine((b) => !!b.customerId !== !!b.segment, 'Provide either customerId or segment');

const submitSchema = z
  .object({
    requestId: z.uuid().optional(),
    staffCode: z.string().trim().min(4).max(8).optional(),
    subjectType: z.enum(FEEDBACK_SUBJECTS),
    subjectId: z.string().trim().min(1).max(80).optional(),
    rating: z.number().int().min(1).max(5).optional(),
    npsScore: z.number().int().min(0).max(10).optional(),
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    comment: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((b) => b.rating !== undefined || b.npsScore !== undefined, 'Provide a rating or an NPS score');

const responseListSchema = zPageQuery
  .extend({
    subjectType: z.enum(FEEDBACK_SUBJECTS).optional(),
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    customerId: z.uuid().optional(),
  })
  .strict();

@Controller()
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @RequirePermissions('feedback.view')
  @Get('feedback/requests')
  listRequests(@Query(zBody(requestListSchema)) q: z.infer<typeof requestListSchema>) {
    return this.feedback.listRequests(q);
  }

  @RequirePermissions('feedback.request')
  @Audit('feedback.request', 'feedback_request')
  @Post('feedback/requests')
  createRequests(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createRequestSchema)) body: z.infer<typeof createRequestSchema>) {
    return this.feedback.createRequests(s, body);
  }

  @RequirePermissions('feedback.request')
  @Audit('feedback.remind', 'feedback_request')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('feedback/requests/reminders')
  reminders() {
    return this.feedback.sendReminders();
  }

  @RequirePermissions('feedback.view')
  @Get('feedback/responses')
  listResponses(@Query(zBody(responseListSchema)) q: z.infer<typeof responseListSchema>) {
    return this.feedback.listResponses(q);
  }

  @RequirePermissions('feedback.view')
  @Get('feedback/kpis')
  kpis() {
    return this.feedback.kpis();
  }

  @Principals('subscriber')
  @Get('me/feedback/requests')
  pending(@CurrentSubscriber() s: SubscriberPrincipal) {
    return this.feedback.pendingFor(s.id);
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('me/staff/search')
  searchStaff(@Query(zBody(z.object({ q: z.string().trim().max(60) }).strict())) q: { q: string }) {
    return this.feedback.searchStaff(q.q);
  }

  @Principals('subscriber')
  @Get('me/staff/recent')
  servedRecently(@CurrentSubscriber() s: SubscriberPrincipal) {
    return this.feedback.servedRecently(s.id);
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('me/staff/:code')
  staffByCode(@Param('code') code: string) {
    return this.feedback.staffByCode(code);
  }

  @Principals('subscriber')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/feedback')
  submit(@CurrentSubscriber() s: SubscriberPrincipal, @Body(zBody(submitSchema)) body: z.infer<typeof submitSchema>) {
    return this.feedback.submit(s, body);
  }
}
