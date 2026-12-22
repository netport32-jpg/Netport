import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { MESSAGE_EVENT_KEYS, MESSAGE_TEMPLATE_VARS, SYSTEM_MESSAGE_EVENT_KEYS } from './default-message-templates';
import { TemplatesService } from './templates.service';

const patchSchema = z
  .object({
    body: z.string().trim().min(3).max(500).optional(),
    active: z.boolean().optional(),
    name: z.string().trim().min(2).max(80).optional(),
  })
  .strict()
  .refine((v) => v.body !== undefined || v.active !== undefined || v.name !== undefined, 'Provide body, name, and/or active');

const createSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    body: z.string().trim().min(3).max(500),
    channel: z.enum(['sms', 'in_app']).default('in_app'),
    /** Custom templates are always `broadcast`; system keys are seeded and edited in place. */
    eventKey: z.literal('broadcast').default('broadcast'),
  })
  .strict();

const previewSchema = z
  .object({
    body: z.string().trim().min(3).max(500),
    vars: z
      .object({
        name: z.string().max(80).optional(),
        plan: z.string().max(80).optional(),
        amount: z.string().max(40).optional(),
        account: z.string().max(40).optional(),
        paybill: z.string().max(20).optional(),
        due_date: z.string().max(40).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

@Controller('message-templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @RequireAnyPermission('broadcasts.send', 'templates.manage')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal) {
    return this.templates.list(s);
  }

  @RequireAnyPermission('broadcasts.send', 'templates.manage')
  @Get('meta')
  meta() {
    return {
      eventKeys: MESSAGE_EVENT_KEYS,
      systemEventKeys: SYSTEM_MESSAGE_EVENT_KEYS,
      vars: MESSAGE_TEMPLATE_VARS,
    };
  }

  @RequireAnyPermission('templates.manage', 'campaigns.manage', 'broadcasts.send')
  @Post('preview')
  preview(@Body(zBody(previewSchema)) body: z.infer<typeof previewSchema>) {
    return this.templates.preview(body.body, body.vars ?? {});
  }

  @RequirePermissions('templates.manage')
  @Audit('message_template.create', 'message_template')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(createSchema)) body: z.infer<typeof createSchema>) {
    return this.templates.create(s, body);
  }

  @RequirePermissions('templates.manage')
  @Audit('message_template.update', 'message_template')
  @Patch(':id')
  update(
    @CurrentStaff() s: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(patchSchema)) body: z.infer<typeof patchSchema>,
  ) {
    return this.templates.update(s, id, body);
  }

  @RequirePermissions('templates.manage')
  @Audit('message_template.delete', 'message_template')
  @Delete(':id')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.remove(s, id);
  }
}
