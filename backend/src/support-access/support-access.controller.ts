import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentOwner, CurrentStaff, Principals, RequirePermissions, RequireStepUp, PlatformRoles } from '../common/decorators';
import { listOf } from '../common/pagination';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { SupportAccessService } from './support-access.service';

const level = z.enum(['view', 'fix']).default('view');
const hours = z.number().int().min(1).max(24).default(2);
const grantBody = z.object({ hours, level, reason: z.string().trim().max(300).optional() }).strict();
const approveBody = z.object({ hours, level }).strict();
const askBody = z.object({ tenantId: z.uuid(), reason: z.string().trim().min(10, 'Say what you need to look at').max(300), level }).strict();

@Principals('staff')
@Controller('support-access')
export class SupportAccessController {
  constructor(private readonly support: SupportAccessService) {}

  @Get('active')
  active(@CurrentStaff() s: StaffPrincipal) {
    return this.support.active(s.tenantId);
  }

  @RequirePermissions('settings.manage')
  @Get()
  async list(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.support.list(s.tenantId));
  }

  @RequirePermissions('settings.manage')
  @RequireStepUp()
  @Audit('support_access.grant', 'support_access')
  @Post()
  grant(@CurrentStaff() s: StaffPrincipal, @Body(zBody(grantBody)) b: z.infer<typeof grantBody>) {
    return this.support.grant(s, b);
  }

  @RequirePermissions('settings.manage')
  @RequireStepUp()
  @Audit('support_access.approve', 'support_access')
  @Post(':id/approve')
  approve(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(approveBody)) b: z.infer<typeof approveBody>) {
    return this.support.approve(s, id, b);
  }

  @RequirePermissions('settings.manage')
  @Audit('support_access.decline', 'support_access')
  @Post(':id/decline')
  decline(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.decline(s, id);
  }

  @RequirePermissions('settings.manage')
  @Audit('support_access.end', 'support_access')
  @Post(':id/end')
  end(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.endByIsp(s, id);
  }

  /** Called by the support person's own tab. */
  @HttpCode(200)
  @Post('session/leave')
  leave(@CurrentStaff() s: StaffPrincipal) {
    return this.support.leave(s);
  }
}

@Principals('platform_owner')
@Controller('platform/support-access')
export class PlatformSupportAccessController {
  constructor(private readonly support: SupportAccessService) {}

  @Get()
  async list(@Query(zBody(z.object({ tenantId: z.uuid().optional() }).strict())) q: { tenantId?: string }) {
    return listOf(await this.support.list(q.tenantId));
  }

  @Audit('support_access.request', 'support_access')
  @PlatformRoles('support')
  @Post()
  request(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(askBody)) b: z.infer<typeof askBody>) {
    return this.support.request(o, b);
  }

  @RequireStepUp()
  @Audit('support_access.incident_open', 'support_access')
  @PlatformRoles('support')
  @Post('incident')
  incident(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(askBody)) b: z.infer<typeof askBody>) {
    return this.support.openForIncident(o, b);
  }

  @RequireStepUp()
  @Audit('support_access.enter', 'support_access')
  @PlatformRoles('support')
  @Post(':id/session')
  session(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.openSession(o, id);
  }

  @Audit('support_access.end', 'support_access')
  @PlatformRoles('support')
  @Post(':id/end')
  end(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.support.endByPlatform(o, id);
  }
}
