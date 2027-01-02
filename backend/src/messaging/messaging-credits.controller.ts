import { Body, Controller, Get, Header, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { MAX_RESEND, MESSAGE_RESULTS, MessageLogService } from './message-log.service';
import { MessagingCreditsService } from './messaging-credits.service';
import { WalletWarningsService } from './wallet-warnings.service';

const estimateSchema = z
  .object({
    message: z.string().min(0).max(2000),
    recipientCount: z.coerce.number().int().min(0).max(50_000).default(1),
  })
  .strict();

const zDay = z.iso.date();
const messageFilters = {
  search: z.string().trim().min(2).max(80).optional(),
  type: z.enum(['code', 'notice', 'broadcast', 'offer', 'team', 'other']).optional(),
  channel: z.enum(['sms', 'email']).optional(),
  result: z.enum([...MESSAGE_RESULTS, 'problem']).optional(),
  status: z.enum(['queued', 'sent', 'failed', 'unknown', 'skipped_unpaid', 'skipped_byo', 'skipped_address', 'skipped_demo', 'waiting']).optional(),
  from: zDay.optional(),
  to: zDay.optional(),
};
const messageQuery = zPageQuery.extend(messageFilters).strict();
const exportQuery = z.object(messageFilters).strict();
const resendSchema = z.object({ ids: z.array(z.uuid()).min(1).max(MAX_RESEND) }).strict();
const settingsSchema = z
  .object({
    senderId: z.string().trim().max(20).nullable().optional(),
    platformFallback: z.boolean().optional(),
  })
  .strict();

const warningsSchema = z
  .object({
    lowBalanceKes: z.number().optional(),
    /** Null: one warning is enough. */
    urgentBalanceKes: z.number().nullable().optional(),
    staffIds: z.array(z.uuid()).max(20).optional(),
    sms: z.boolean().optional(),
  })
  .strict();

@Controller('messaging')
export class MessagingCreditsController {
  constructor(
    private readonly credits: MessagingCreditsService,
    private readonly messages: MessageLogService,
    private readonly warnings: WalletWarningsService,
  ) {}

  @RequireAnyPermission('messages.wallet', 'billing.manage')
  @Get('credits')
  async balance(@CurrentStaff() s: StaffPrincipal) {
    const [balance, used] = await Promise.all([this.warnings.balance(s.tenantId), this.credits.usedThisMonth(s.tenantId)]);
    return { ...balance, usedThisMonthKes: used.usedKes, sentThisMonth: used.messages };
  }

  @RequireAnyPermission('messages.wallet', 'billing.manage')
  @Get('credits/ledger')
  ledger(@CurrentStaff() s: StaffPrincipal, @Query(zBody(zPageQuery.strict())) q: z.infer<typeof zPageQuery>) {
    return this.credits.listLedger(s.tenantId, q);
  }

  /** When and how this ISP is told that messages run low: for whoever tops up. */
  @RequirePermissions('messages.wallet')
  @Get('warnings')
  warningSettings(@CurrentStaff() s: StaffPrincipal) {
    return this.warnings.settings(s.tenantId);
  }

  @RequirePermissions('messages.wallet')
  @Audit('messaging.warnings', 'tenant')
  @Patch('warnings')
  saveWarnings(@CurrentStaff() s: StaffPrincipal, @Body(zBody(warningsSchema)) b: z.infer<typeof warningsSchema>) {
    return this.warnings.save(s.tenantId, b);
  }

  @RequirePermissions('messages.view')
  @Get('delivery-logs')
  deliveryLogs(@CurrentStaff() s: StaffPrincipal, @Query(zBody(messageQuery)) q: z.infer<typeof messageQuery>) {
    return this.messages.list(s.tenantId, q);
  }

  @RequirePermissions('messages.view')
  @Audit('messaging.export', 'message')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="messages.csv"')
  @Get('delivery-logs/export.csv')
  export(@CurrentStaff() s: StaffPrincipal, @Query(zBody(exportQuery)) q: z.infer<typeof exportQuery>) {
    return this.messages.exportCsv(s.tenantId, q);
  }

  /** What sending these again costs, and which cannot be: shown before anything goes out. */
  @RequirePermissions('messages.resend')
  @Post('resend/preview')
  previewResend(@CurrentStaff() s: StaffPrincipal, @Body(zBody(resendSchema)) b: z.infer<typeof resendSchema>) {
    return this.messages.previewResend(s, b.ids);
  }

  @RequirePermissions('messages.resend')
  @Audit('messaging.resend', 'message')
  @Post('resend')
  resend(@CurrentStaff() s: StaffPrincipal, @Body(zBody(resendSchema)) b: z.infer<typeof resendSchema>) {
    return this.messages.resend(s, b.ids);
  }

  @RequireAnyPermission('messages.gateways', 'settings.messages')
  @Get('settings')
  settings(@CurrentStaff() s: StaffPrincipal) {
    return this.messages.settings(s.tenantId);
  }

  @RequireAnyPermission('messages.gateways', 'settings.messages')
  @Audit('messaging.settings', 'tenant')
  @Patch('settings')
  updateSettings(@CurrentStaff() s: StaffPrincipal, @Body(zBody(settingsSchema)) b: z.infer<typeof settingsSchema>) {
    return this.messages.updateSettings(s.tenantId, b);
  }

  /** For compose screens: how many parts one message is, and what it all costs. */
  @RequirePermissions('broadcasts.send')
  @Post('credits/estimate')
  async estimate(@CurrentStaff() s: StaffPrincipal, @Body(zBody(estimateSchema)) b: z.infer<typeof estimateSchema>) {
    const e = this.credits.estimate(b.message, b.recipientCount);
    const c = await this.credits.cost(s.tenantId, e.segments, b.recipientCount);
    return { ...e, eachKes: c.eachKes, costKes: c.totalKes, balanceKes: c.balanceKes, balanceWarning: c.balanceWarning };
  }
}
