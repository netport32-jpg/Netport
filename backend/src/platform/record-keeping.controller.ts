import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentOwner, CurrentStaff, Principals, RequirePermissions, RequireStepUp } from '../common/decorators';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { POLICY_DOCUMENTS, RECORD_RULE_KEYS } from '../database/schema';
import { RecordKeepingService } from './record-keeping.service';
import { RetentionService } from './retention.service';

const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Say why in a few words').max(500) }).strict();
const ispHoldSchema = z.object({ tenantId: z.uuid(), reason: z.string().trim().min(5, 'Say why in a few words').max(500) }).strict();
const ruleSchema = z.object({ key: z.enum(RECORD_RULE_KEYS), enabled: z.boolean() }).strict();
const noticeSchema = z.object({ document: z.enum(POLICY_DOCUMENTS), appliesOn: z.iso.date(), summary: z.string().trim().min(20, 'Say what changes, in plain words').max(3000) }).strict();

/** NetPort's own records: how long they are kept, what must not be erased, and notices about policies. Owner only. */
@Principals('platform_owner')
@Controller('platform/records')
export class PlatformRecordsController {
  constructor(
    private readonly records: RecordKeepingService,
    private readonly retention: RetentionService,
  ) {}

  @Get('rules')
  async rules() {
    return { data: await this.retention.rules() };
  }

  @RequireStepUp()
  @Audit('records.rule_set', 'record_rule')
  @Put('rules')
  async setRule(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(ruleSchema)) b: z.infer<typeof ruleSchema>) {
    return { data: await this.retention.setRule(b.key, b.enabled, o) };
  }

  @Get('holds')
  holds() {
    return this.records.holds();
  }

  @Audit('records.isp_held', 'tenant')
  @HttpCode(200)
  @Post('holds')
  hold(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(ispHoldSchema)) b: z.infer<typeof ispHoldSchema>) {
    return this.records.holdIsp(b.tenantId, b.reason, o);
  }

  @RequireStepUp()
  @Audit('records.isp_released', 'legal_hold')
  @HttpCode(200)
  @Post('holds/:id/release')
  release(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(reasonSchema)) b: z.infer<typeof reasonSchema>) {
    return this.records.releaseIsp(id, b.reason, o);
  }

  @Get('notices')
  notices() {
    return this.records.notices();
  }

  @RequireStepUp()
  @Audit('policy.notice_sent', 'policy')
  @HttpCode(200)
  @Post('notices')
  notify(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(noticeSchema)) b: z.infer<typeof noticeSchema>) {
    return this.records.notify(b, o);
  }
}

/** An ISP keeps one customer's records during a dispute. Ending it can lead to erasing, so both need Manage settings. */
@Principals('staff')
@RequirePermissions('settings.manage')
@Controller('customers/:id/legal-hold')
export class CustomerHoldController {
  constructor(private readonly records: RecordKeepingService) {}

  @Get()
  async get(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return { hold: await this.records.customerHold(s.tenantId, id) };
  }

  @Audit('customer.legal_hold', 'customer')
  @HttpCode(200)
  @Post()
  async hold(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(reasonSchema)) b: z.infer<typeof reasonSchema>) {
    return { hold: await this.records.holdCustomer(s.tenantId, id, b.reason, s) };
  }

  @Audit('customer.legal_hold_ended', 'customer')
  @HttpCode(200)
  @Post('release')
  async release(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(reasonSchema)) b: z.infer<typeof reasonSchema>) {
    return { hold: await this.records.releaseCustomer(s.tenantId, id, b.reason, s) };
  }
}
