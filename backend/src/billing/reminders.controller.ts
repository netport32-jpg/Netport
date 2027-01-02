import { Body, Controller, Get, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { REMINDER_DAYS_AFTER, REMINDER_DAYS_BEFORE, RenewalRemindersService } from './renewal-reminders.service';

const hour = z.number().int().min(0).max(23);
const settingsSchema = z
  .object({
    before: z.array(z.literal(REMINDER_DAYS_BEFORE)).max(20),
    after: z.array(z.literal(REMINDER_DAYS_AFTER)).max(20),
    quiet: z.boolean(),
    quietFrom: hour,
    quietTo: hour,
  })
  .strict()
  .refine((b) => !b.quiet || b.quietFrom !== b.quietTo, { message: 'Quiet hours must start and end at different times', path: ['quietTo'] });

/** Settings → Messages: on which days customers are reminded to pay, and when nothing is sent. */
@Controller('reminders')
export class RemindersController {
  constructor(private readonly reminders: RenewalRemindersService) {}

  @RequirePermissions('settings.messages')
  @Get('settings')
  async settings(@CurrentStaff() s: StaffPrincipal) {
    return (await this.reminders.settings(s.tenantId)).prefs;
  }

  @RequirePermissions('settings.messages')
  @Audit('reminders.settings', 'tenant')
  @Put('settings')
  setSettings(@CurrentStaff() s: StaffPrincipal, @Body(zBody(settingsSchema)) b: z.infer<typeof settingsSchema>) {
    return this.reminders.setSettings(s.tenantId, b);
  }

  /** What is likely to go out in the next 24 hours, and its cost. */
  @RequirePermissions('settings.messages')
  @Get('planned')
  planned(@CurrentStaff() s: StaffPrincipal) {
    return this.reminders.planned(s.tenantId);
  }
}
