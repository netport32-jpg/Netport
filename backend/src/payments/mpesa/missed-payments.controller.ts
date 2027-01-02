import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions, RequireStepUp } from '../../common/decorators';
import type { StaffPrincipal } from '../../common/principal';
import { zBody, zPhone } from '../../common/zod.pipe';
import { MissedPaymentsService } from './missed-payments.service';

const setSchema = z.object({ enabled: z.boolean(), nominatedNumber: zPhone.optional() }).strict();

/** Settings: ask M-Pesa for payments NetPort never heard about, per Paybill or Till. */
@Controller('payments/missed')
export class MissedPaymentsController {
  constructor(private readonly missed: MissedPaymentsService) {}

  @RequirePermissions('settings.payments')
  @Get()
  list() {
    return this.missed.list();
  }

  @RequirePermissions('settings.payments')
  @RequireStepUp()
  @Audit('collection_account.missed_payments', 'collection_account')
  @Put(':id')
  set(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(setSchema)) b: z.infer<typeof setSchema>) {
    return this.missed.set(s.tenantId, id, b);
  }

  @RequirePermissions('settings.payments')
  @Post(':id/check')
  @HttpCode(200)
  check(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.missed.checkNow(s.tenantId, id);
  }
}
