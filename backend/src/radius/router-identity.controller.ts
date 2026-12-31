import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentOwner, CurrentStaff, PlatformRoles, Principals, RequirePermissions, RequireStepUp } from '../common/decorators';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { RouterKeysService } from '../network/router-keys.service';
import { RouterIdentityService } from './router-identity.service';

const modeSchema = z.object({ mode: z.enum(['watch', 'enforce']) }).strict();
const cleanupSchema = z.object({ cleanup: z.boolean() }).strict();
const confirmSchema = z.object({ publicKeys: z.array(z.string().regex(/^[A-Za-z0-9+/]{42,43}=?$/)).min(1).max(1000) }).strict();

/** ISP staff: is each router proven, and blocking one. */
@Controller('network')
export class RouterIdentityController {
  constructor(
    private readonly identity: RouterIdentityService,
    private readonly keys: RouterKeysService,
  ) {}

  @RequirePermissions('network.view')
  @Get('router-identity')
  forIsp(@CurrentStaff() s: StaffPrincipal) {
    return this.identity.forTenant(s.tenantId);
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('router.keys_change_cancel', 'nas_device')
  @Delete('routers/:id/new-keys')
  cancelChange(@Param('id', ParseUUIDPipe) id: string) {
    return this.keys.cancelChange(id);
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @RequireStepUp()
  @Audit('router.block', 'nas_device')
  @Post('routers/:id/block')
  block(@Param('id', ParseUUIDPipe) id: string) {
    return this.keys.block(id);
  }
}

/** NetPort owners: the hub comparison, enforcement per ISP, and clearing unknown keys from a hub. */
@Principals('platform_owner')
@Controller('platform/router-identity')
export class PlatformRouterIdentityController {
  constructor(private readonly identity: RouterIdentityService) {}

  @Get()
  overview() {
    return this.identity.overview();
  }

  @PlatformRoles()
  @RequireStepUp()
  @Audit('router_identity.mode', 'tenant', 'tenantId')
  @Put('isps/:tenantId')
  setMode(@CurrentOwner() o: PlatformOwnerPrincipal, @Param('tenantId', ParseUUIDPipe) tenantId: string, @Body(zBody(modeSchema)) b: z.infer<typeof modeSchema>) {
    return this.identity.setMode(tenantId, b.mode, o.id);
  }

  @PlatformRoles()
  @RequireStepUp()
  @Audit('router_identity.cleanup', 'router_hub', 'name')
  @Put('hubs/:name')
  setCleanup(@Param('name') name: string, @Body(zBody(cleanupSchema)) b: z.infer<typeof cleanupSchema>) {
    return this.identity.setCleanup(name, b.cleanup);
  }

  @PlatformRoles()
  @RequireStepUp()
  @Audit('router_identity.remove_keys', 'router_hub', 'name')
  @Post('hubs/:name/confirm-removal')
  confirmRemoval(@Param('name') name: string, @Body(zBody(confirmSchema)) b: z.infer<typeof confirmSchema>) {
    return this.identity.confirmRemoval(name, b.publicKeys);
  }
}
