import { Body, Controller, Get, HttpCode, Module, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentPrincipal, CurrentStaff, Principals, RequirePermissions } from '../common/decorators';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { WhatsNewService } from './whats-new.service';

@Controller('whats-new')
export class WhatsNewController {
  constructor(private readonly news: WhatsNewService) {}

  @Principals('staff', 'platform_owner')
  @Get()
  list(@CurrentPrincipal() p: StaffPrincipal | PlatformOwnerPrincipal) {
    return this.news.list(p);
  }

  @Principals('staff', 'platform_owner')
  @HttpCode(200)
  @Post('seen')
  seen(@CurrentPrincipal() p: StaffPrincipal | PlatformOwnerPrincipal) {
    return this.news.markSeen(p);
  }

  @RequirePermissions('settings.manage')
  @Audit('whats_new.digest', 'tenant_settings')
  @Put('digest')
  digest(@CurrentStaff() s: StaffPrincipal, @Body(zBody(z.object({ enabled: z.boolean() }).strict())) b: { enabled: boolean }) {
    return this.news.setDigest(s.tenantId, b.enabled);
  }
}

@Module({ controllers: [WhatsNewController], providers: [WhatsNewService], exports: [WhatsNewService] })
export class WhatsNewModule {}
