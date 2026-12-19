import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody, zKes, zPatch } from '../common/zod.pipe';
import { VouchersService } from './vouchers.service';

const voucherFields = {
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{3,32}$/, 'Use 3-32 letters, numbers, dashes or underscores'),
  type: z.enum(['full', 'percent', 'fixed']),
  value: zKes.optional(),
  eligiblePlanIds: z.array(z.uuid()).max(50).optional(),
  assignmentScope: z.enum(['public', 'users', 'segment']),
  assignedUserIds: z.array(z.uuid()).max(5000).optional(),
  segment: z.enum(['all', 'active', 'expiring', 'suspended']).nullable().optional(),
  maxRedemptions: z.number().int().min(1).max(1_000_000).nullable().optional(),
  maxPerUser: z.number().int().min(1).max(100).optional(),
  validFrom: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }),
  isActive: z.boolean().optional(),
};
const createSchema = z.object(voucherFields).strict();
const patchSchema = zPatch(z.object(voucherFields));

const listSchema = zPageQuery
  .extend({
    search: z.string().trim().min(1).max(40).optional(),
    isActive: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();

const redemptionListSchema = zPageQuery
  .extend({
    voucherId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    status: z.enum(['reserved', 'applied', 'expired', 'reverted']).optional(),
  })
  .strict();

const quoteSchema = z.object({ code: z.string().trim().min(2).max(40), planId: z.uuid() }).strict();

@Controller()
export class VouchersController {
  constructor(private readonly vouchers: VouchersService) {}

  @RequirePermissions('vouchers.view')
  @Get('vouchers/kpis')
  kpis() {
    return this.vouchers.kpis();
  }

  @RequirePermissions('vouchers.view')
  @Get('vouchers/redemptions')
  redemptions(@Query(zBody(redemptionListSchema)) q: z.infer<typeof redemptionListSchema>) {
    return this.vouchers.listRedemptions(q);
  }

  @RequirePermissions('vouchers.view')
  @Get('vouchers')
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.vouchers.list(q);
  }

  @RequirePermissions('vouchers.manage')
  @Audit('voucher.create', 'voucher')
  @Post('vouchers')
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) body: z.infer<typeof createSchema>) {
    return this.vouchers.create(s, body);
  }

  @RequirePermissions('vouchers.manage')
  @Audit('voucher.update', 'voucher')
  @Patch('vouchers/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchSchema)) body: z.infer<typeof patchSchema>) {
    return this.vouchers.update(id, body);
  }

  @RequirePermissions('vouchers.manage')
  @Audit('voucher.toggle', 'voucher')
  @Post('vouchers/:id/toggle')
  toggle(@Param('id', ParseUUIDPipe) id: string) {
    return this.vouchers.toggle(id);
  }

  @RequirePermissions('vouchers.manage')
  @Audit('voucher.delete', 'voucher')
  @Delete('vouchers/:id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.vouchers.remove(id);
  }

  @Principals('subscriber')
  @Get('me/vouchers')
  mine(@CurrentSubscriber() s: SubscriberPrincipal) {
    return this.vouchers.forCustomer(s);
  }

  /** Throttled: codes must not be guessable by brute force. */
  @Principals('subscriber')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/vouchers/quote')
  quote(@CurrentSubscriber() s: SubscriberPrincipal, @Body(zBody(quoteSchema)) body: z.infer<typeof quoteSchema>) {
    return this.vouchers.quote(s, body.code, body.planId);
  }
}
