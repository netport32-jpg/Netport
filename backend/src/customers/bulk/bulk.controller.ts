import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CurrentStaff, RequirePermissions, RequireStepUp } from '../../common/decorators';
import { zPageQuery } from '../../common/pagination';
import type { StaffPrincipal } from '../../common/principal';
import { zBody } from '../../common/zod.pipe';
import { SUSPENSION_REASONS } from '../../database/schema';
import { MAX_EXTEND_DAYS } from '../control/extensions';
import { BULK_MAX } from './bulk-rules';
import { BulkChangesService } from './bulk.service';

/** The same filters as the customers list. */
export const customerFilters = {
  search: z.string().trim().max(80).optional(),
  status: z.enum(['pending', 'active', 'suspended', 'expired']).optional(),
  planId: z.uuid().optional(),
  area: z.string().trim().min(1).max(120).optional(),
  /** When the paid time ends: over, within 7 days, or after that. */
  expiry: z.enum(['ended', 'week', 'later']).optional(),
};
const filterSchema = z.object(customerFilters).strict();
const who = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(BULK_MAX) }).strict(),
  z.object({ filter: filterSchema, exclude: z.array(z.uuid()).max(BULK_MAX).optional() }).strict(),
]);
const plain = (max: number, min: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((t) => !/\{\{.*?\}\}/.test(t), 'Everyone gets the same text, so {{name}} and other {{values}} cannot be used here');
const params = z.union([
  z.object({ action: z.literal('plan'), planId: z.uuid(), when: z.enum(['now', 'next_renewal']) }).strict(),
  z.object({ action: z.literal('area'), area: z.string().trim().min(1, 'Type the area').max(120) }).strict(),
  z.object({ action: z.literal('expiry'), mode: z.literal('add'), days: z.number().int().min(1).max(MAX_EXTEND_DAYS) }).strict(),
  z.object({ action: z.literal('expiry'), mode: z.literal('until'), until: z.string().datetime() }).strict(),
  z.object({ action: z.literal('suspend'), why: z.enum(SUSPENSION_REASONS) }).strict(),
  z.object({ action: z.literal('reactivate') }).strict(),
  z
    .object({ action: z.literal('message'), title: plain(80, 3), body: plain(480, 5), inApp: z.boolean(), sms: z.boolean() })
    .strict()
    .refine((m) => m.inApp || m.sms, 'Choose the app, SMS or both'),
]);
const previewSchema = z.object({ who, params }).strict();
const createSchema = z
  .object({ who, params, requestKey: z.uuid(), fingerprint: z.string().length(32), reason: z.string().trim().min(3, 'Say why, in a few words').max(200) })
  .strict();
const decisionSchema = z.object({ note: z.string().trim().max(300).optional() }).strict();

/** Changing many customers at once: preview, confirm, approve, undo. */
@Controller('customer-changes')
@RequirePermissions('customers.bulk')
export class BulkChangesController {
  constructor(private readonly bulk: BulkChangesService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('preview')
  @HttpCode(200)
  preview(@CurrentStaff() s: StaffPrincipal, @Body(zBody(previewSchema)) b: z.infer<typeof previewSchema>) {
    return this.bulk.preview(s, b);
  }

  @RequireStepUp()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) b: z.infer<typeof createSchema>) {
    return this.bulk.create(s, b);
  }

  @Get()
  list(@Query(zBody(zPageQuery)) q: z.infer<typeof zPageQuery>) {
    return this.bulk.list(q);
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.detail(id);
  }

  @RequireStepUp()
  @Post(':id/approve')
  @HttpCode(200)
  approve(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(decisionSchema)) b: z.infer<typeof decisionSchema>) {
    return this.bulk.decide(s, id, true, b.note);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(decisionSchema)) b: z.infer<typeof decisionSchema>) {
    return this.bulk.decide(s, id, false, b.note);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.cancel(s, id);
  }

  @RequireStepUp()
  @Post(':id/undo')
  @HttpCode(200)
  undo(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.undo(s, id);
  }
}
