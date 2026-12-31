import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zPageQuery } from '../common/pagination';
import { zBody } from '../common/zod.pipe';
import { MessagingCreditsService } from './messaging-credits.service';

const estimateSchema = z
  .object({
    message: z.string().min(0).max(2000),
    recipientCount: z.coerce.number().int().min(0).max(50_000).default(1),
  })
  .strict();

const rechargeSchema = z
  .object({
    segmentsRequested: z.coerce.number().int().min(1).max(1_000_000).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const deliveryQuery = zPageQuery
  .extend({
    channel: z.enum(['sms', 'email']).optional(),
    status: z.enum(['queued', 'sent', 'failed', 'skipped_unpaid', 'skipped_byo', 'skipped_address', 'waiting']).optional(),
  })
  .strict();

@Controller('messaging')
export class MessagingCreditsController {
  constructor(private readonly credits: MessagingCreditsService) {}

  @RequirePermissions('billing.manage')
  @Get('credits')
  balance(@CurrentStaff() s: StaffPrincipal) {
    return this.credits.getBalance(s.tenantId);
  }

  @RequirePermissions('billing.manage')
  @Get('credits/ledger')
  ledger(@CurrentStaff() s: StaffPrincipal, @Query(zBody(zPageQuery.strict())) q: z.infer<typeof zPageQuery>) {
    return this.credits.listLedger(s.tenantId, q);
  }

  @RequirePermissions('settings.manage')
  @Get('delivery-logs')
  deliveryLogs(@CurrentStaff() s: StaffPrincipal, @Query(zBody(deliveryQuery)) q: z.infer<typeof deliveryQuery>) {
    return this.credits.listDeliveryLogs(s.tenantId, q);
  }

  @RequirePermissions('broadcasts.send')
  @Post('credits/estimate')
  estimate(@Body(zBody(estimateSchema)) b: z.infer<typeof estimateSchema>) {
    return this.credits.estimate(b.message, b.recipientCount);
  }

  @RequirePermissions('billing.manage')
  @Audit('messaging.recharge_request', 'tenant_message_balance')
  @Post('credits/recharge-request')
  recharge(@CurrentStaff() s: StaffPrincipal, @Body(zBody(rechargeSchema)) b: z.infer<typeof rechargeSchema>) {
    return this.credits.requestRecharge(s.tenantId, {
      segmentsRequested: b.segmentsRequested,
      note: b.note,
      staffName: s.name,
    });
  }
}
