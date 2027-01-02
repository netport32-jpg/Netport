import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { desc, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequireStepUp } from '../../common/decorators';
import { offsetOf, paged, zPageQuery } from '../../common/pagination';
import type { StaffPrincipal } from '../../common/principal';
import { zBody, zPhone } from '../../common/zod.pipe';
import { DatabaseService } from '../../database/database.service';
import { smsInboundMessages, SMS_ROUTE_CLASSES, type SmsRouteClass } from '../../database/schema';
import { httpSmsSpecSchema } from './gateway-spec';
import { SmsGatewaysService } from './sms-gateways.service';

const zClasses = z
  .array(z.enum(SMS_ROUTE_CLASSES as [SmsRouteClass, ...SmsRouteClass[]]))
  .min(1, 'Pick at least one kind of message')
  .refine((c) => new Set(c).size === c.length, 'Each kind once');
const zConfig = z.record(z.string().regex(/^[A-Za-z0-9_]{1,40}$/), z.string().trim().max(300)).refine((c) => Object.keys(c).length <= 10, 'At most 10 values');
const zSecrets = z.record(z.string().regex(/^[A-Za-z0-9_]{1,40}$/), z.string().max(500)).refine((c) => Object.keys(c).length <= 10, 'At most 10 secrets');
const zSender = z.string().trim().max(20).nullable();
const zSenderStatus = z.enum(['registered', 'pending', 'not_registered', 'unknown']);

const connectionShape = {
  provider: z.string().trim().min(2).max(40),
  spec: httpSmsSpecSchema.nullable().optional(),
  config: zConfig.default({}),
  secrets: zSecrets.optional(),
  senderId: zSender.optional(),
};

const createSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    ...connectionShape,
    senderIdStatus: zSenderStatus.optional(),
    classes: zClasses.optional(),
    priority: z.number().int().min(0).max(1000).optional(),
  })
  .strict();

const connectionSchema = z.object(connectionShape).strict();

const settingsSchema = z
  .object({
    name: z.string().trim().min(2).max(60).optional(),
    senderIdStatus: zSenderStatus.optional(),
    classes: zClasses.optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const testSchema = z.object({ to: zPhone }).strict();
const previewSchema = z.object({ spec: httpSmsSpecSchema, config: zConfig.default({}) }).strict();

/** Settings → Messaging → SMS gateways (§18). */
@RequireAnyPermission('messages.gateways', 'settings.messages')
@Controller('sms-gateways')
export class SmsGatewaysController {
  constructor(
    private readonly gateways: SmsGatewaysService,
    private readonly db: DatabaseService,
  ) {}

  @Get('presets')
  presets() {
    return this.gateways.presets();
  }

  @Get()
  list() {
    return this.gateways.list();
  }

  /** Replies received (STOP/START/BAL/HELP) and what we did with them. */
  @Get('inbound')
  inbound(@Query(zBody(zPageQuery.strict())) q: { page: number; limit: number }) {
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(smsInboundMessages);
      const rows = await tx.select().from(smsInboundMessages).orderBy(desc(smsInboundMessages.createdAt)).limit(q.limit).offset(offsetOf(q));
      return paged(
        rows.map((r) => ({
          id: r.id,
          from: `${r.fromPhone.slice(0, 5)}***${r.fromPhone.slice(-3)}`,
          customerId: r.customerId,
          keyword: r.keyword,
          text: r.text,
          action: r.action,
          createdAt: r.createdAt.toISOString(),
        })),
        total,
        q,
      );
    });
  }

  @Post('preview')
  preview(@Body(zBody(previewSchema)) b: z.infer<typeof previewSchema>) {
    return this.gateways.preview(b.spec, b.config);
  }

  @RequireStepUp()
  @Audit('sms_gateway.create', 'sms_gateway')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) b: z.infer<typeof createSchema>) {
    return this.gateways.create(s, b);
  }

  /** Name, order, message kinds, on/off: no credentials, no step-up. */
  @Audit('sms_gateway.update', 'sms_gateway')
  @Patch(':id')
  update(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(settingsSchema)) b: z.infer<typeof settingsSchema>) {
    return this.gateways.update(s, id, b);
  }

  /** How it sends (provider, URL, keys, sender): needs step-up and a new test before it is used again. */
  @RequireStepUp()
  @Audit('sms_gateway.connection', 'sms_gateway')
  @Put(':id/connection')
  connection(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(connectionSchema)) b: z.infer<typeof connectionSchema>) {
    return this.gateways.update(s, id, b);
  }

  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @Audit('sms_gateway.test', 'sms_gateway')
  @Post(':id/test')
  test(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(testSchema)) b: z.infer<typeof testSchema>) {
    return this.gateways.test(s, id, b.to);
  }

  @RequireStepUp()
  @Audit('sms_gateway.delete', 'sms_gateway')
  @Delete(':id')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.gateways.remove(s, id);
  }
}
