import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, Principals, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import type { MessageEventKey, WhatsappTemplateLanguage } from '../database/schema';
import { WaTemplatesService } from './wa-templates.service';

/** Messages → Message templates → WhatsApp tab. */
@Principals('staff')
@Controller('whatsapp/templates')
export class WaTemplatesController {
  constructor(private readonly templates: WaTemplatesService) {}

  @RequireAnyPermission('templates.manage', 'broadcasts.send')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal) {
    return this.templates.list(s.tenantId);
  }

  @RequirePermissions('templates.manage')
  @Audit('wa_template.save', 'whatsapp_template')
  @Put()
  upsert(
    @CurrentStaff() s: StaffPrincipal,
    @Body(zBody(z.object({ eventKey: z.string().max(60), language: z.enum(['en', 'sw']), body: z.string().trim().min(10).max(1024), params: z.array(z.string().max(20)).max(10) }).strict()))
    b: { eventKey: MessageEventKey; language: WhatsappTemplateLanguage; body: string; params: string[] },
  ) {
    return this.templates.upsert(s.tenantId, b);
  }

  @RequirePermissions('templates.manage')
  @Audit('wa_template.submit', 'whatsapp_template')
  @HttpCode(200)
  @Post(':id/submit')
  submit(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.submit(s.tenantId, id);
  }

  @RequirePermissions('templates.manage')
  @Audit('wa_template.twilio_sid', 'whatsapp_template')
  @HttpCode(200)
  @Post(':id/twilio-sid')
  twilio(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(z.object({ sid: z.string().trim().regex(/^HX[0-9a-f]{32}$/i, 'A Content SID starts with HX') }).strict())) b: { sid: string }) {
    return this.templates.setTwilioSid(s.tenantId, id, b.sid);
  }

  @RequirePermissions('templates.manage')
  @Audit('wa_template.whatsapp_first', 'tenant_settings')
  @Put('whatsapp-first')
  whatsappFirst(@CurrentStaff() s: StaffPrincipal, @Body(zBody(z.object({ enabled: z.boolean() }).strict())) b: { enabled: boolean }) {
    return this.templates.setWhatsappFirst(s.tenantId, b.enabled);
  }

  @RequirePermissions('templates.manage')
  @HttpCode(200)
  @Post('refresh')
  refresh(@CurrentStaff() s: StaffPrincipal) {
    return this.templates.refresh(s.tenantId);
  }

  @RequirePermissions('templates.manage')
  @Audit('wa_template.delete', 'whatsapp_template')
  @Delete(':id')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.templates.remove(s.tenantId, id);
  }
}
