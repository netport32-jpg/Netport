import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { Audit, CurrentOwner, CurrentStaff, Principals, Public, RequirePermissions, PlatformRoles } from '../common/decorators';
import { listOf } from '../common/pagination';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { TenantResolver } from '../tenancy/tenant-resolver.service';
import { StatusService } from './status.service';

const prefsSchema = z.object({ enabled: z.boolean(), historyDays: z.union([z.literal(7), z.literal(30), z.literal(90)]) }).strict();
const components = z.array(z.enum(['app', 'payments', 'routers', 'messages'])).max(4);
const severity = z.enum(['maintenance', 'minor', 'major']);
const postSchema = z
  .object({ title: z.string().trim().min(3).max(120), body: z.string().trim().min(3).max(2000), severity, components: components.min(1), startsAt: z.iso.datetime({ offset: true }).optional() })
  .strict();
const patchSchema = z
  .object({ title: z.string().trim().min(3).max(120), body: z.string().trim().min(3).max(2000), severity, components: components.min(1), resolved: z.boolean(), resolution: z.string().trim().max(2000).nullable() })
  .partial()
  .strict();

@Controller()
export class StatusController {
  constructor(
    private readonly status: StatusService,
    private readonly resolver: TenantResolver,
  ) {}

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'public, max-age=30')
  @Get('public/status/platform')
  platform() {
    return this.status.platformPage();
  }

  /** The ISP named by the host or X-Tenant-Slug. 404 unless the ISP turned the page on. */
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('public/status')
  async isp(@Req() req: Request) {
    return this.status.ispPage(await this.resolver.require(req));
  }

  @RequirePermissions('settings.manage')
  @Get('status-page/settings')
  settings(@CurrentStaff() s: StaffPrincipal) {
    return this.status.settings(s.tenantId);
  }

  @RequirePermissions('settings.manage')
  @Audit('status_page.update', 'tenant_settings')
  @Put('status-page/settings')
  save(@CurrentStaff() s: StaffPrincipal, @Body(zBody(prefsSchema)) b: z.infer<typeof prefsSchema>) {
    return this.status.saveSettings(s.tenantId, b);
  }

  @Principals('platform_owner')
  @Get('platform/status-posts')
  async posts() {
    return listOf(await this.status.listPosts());
  }

  @Principals('platform_owner')
  @Audit('status_post.create', 'status_post')
  @PlatformRoles('support')
  @Post('platform/status-posts')
  create(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(postSchema)) b: z.infer<typeof postSchema>) {
    return this.status.createPost(o.id, b);
  }

  @Principals('platform_owner')
  @Audit('status_post.update', 'status_post')
  @PlatformRoles('support')
  @Patch('platform/status-posts/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(patchSchema)) b: z.infer<typeof patchSchema>) {
    return this.status.updatePost(id, b);
  }
}
