import { routerLoginPage } from '../hotspot/router-login-page';
import { Body, Controller, Delete, Get, Headers, Ip, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, Public, RequirePermissions, RequireStepUp } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { listOf } from '../common/pagination';
import { zBody, zPatch } from '../common/zod.pipe';
import { env } from '../config/env';
import { RouterOnboardingService } from './router-onboarding.service';
import { routerBearer } from './router-bearer';
import { routerTracker, UnknownRouterCalls } from './router-checkin-limit';
import { SitesService } from './sites.service';
import { toNasDto } from './network.service';

const role = z.enum(['pppoe', 'hotspot', 'both', 'core']);
const siteSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    kind: z.enum(['pop', 'tower', 'estate', 'building', 'hotspot_venue', 'office']).default('pop'),
    county: z.string().trim().max(40).nullable().optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const routerSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    siteId: z.uuid().nullable().optional(),
    role,
    mode: z.enum(['radius', 'api']).default('radius'),
    networkConfig: z.unknown().optional(),
    collectionAccountId: z.uuid().nullable().optional(),
    expectedSubscribers: z.coerce.number().int().min(1).max(100_000).optional(),
  })
  .strict();

const checkSchema = z
  .object({ role, networkConfig: z.unknown().optional(), expectedSubscribers: z.coerce.number().int().min(1).max(100_000).optional() })
  .strict();

// Router-originated payloads: bounded, lenient on extra fields (RouterOS versions differ).
const registerSchema = z.object({
  publicKey: z.string().trim().max(64),
  version: z.string().max(60).optional(),
  board: z.string().max(80).optional(),
  serial: z.string().max(60).optional(),
  scriptVersion: z.coerce.number().int().optional(),
});
const heartbeatSchema = z.object({
  uptime: z.string().max(40).optional(),
  cpu: z.coerce.number().optional(),
  freeMemory: z.coerce.number().optional(),
  version: z.string().max(60).optional(),
  pppoe: z.coerce.number().optional(),
  hotspot: z.coerce.number().optional(),
  wan: z.array(z.object({ name: z.string().max(32), up: z.boolean(), rttMs: z.number().nullable().optional() })).max(8).optional(),
  arch: z.string().max(32).optional(),
  freeHdd: z.coerce.number().optional(),
  totalHdd: z.coerce.number().optional(),
  firmware: z.string().max(32).optional(),
  firmwareUpgrade: z.string().max(32).optional(),
  channel: z.string().max(20).optional(),
  script: z.coerce.number().int().optional(),
});


@Controller()
export class RouterOnboardingController {
  private readonly unknown = new UnknownRouterCalls();

  constructor(
    private readonly onboarding: RouterOnboardingService,
    private readonly sites: SitesService,
  ) {}

  // ---------- Sites ----------

  @RequirePermissions('network.view')
  @Get('network/sites')
  async listSites() {
    return listOf(await this.sites.list());
  }

  @RequirePermissions('network.manage')
  @Audit('site.create', 'site')
  @Post('network/sites')
  createSite(@CurrentStaff() s: StaffPrincipal, @Body(zBody(siteSchema)) b: z.infer<typeof siteSchema>) {
    return this.sites.create(s.tenantId, b);
  }

  @RequirePermissions('network.manage')
  @Audit('site.update', 'site')
  @Patch('network/sites/:id')
  updateSite(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(zPatch(siteSchema))) b: Partial<z.infer<typeof siteSchema>>) {
    return this.sites.update(id, b);
  }

  @RequirePermissions('network.manage')
  @Audit('site.delete', 'site')
  @Delete('network/sites/:id')
  deleteSite(@Param('id', ParseUUIDPipe) id: string) {
    return this.sites.remove(id);
  }

  // ---------- Router setup wizard ----------

  /** Whether this server can onboard routers (hubs configured) and the defaults the wizard starts from. */
  @RequirePermissions('network.view')
  @Get('network/routers/setup-info')
  setupInfo() {
    return {
      available: this.onboarding.available,
      tunnelCidr: env.ROUTER_TUNNEL_CIDR,
      tokenTtlMinutes: env.ROUTER_ONBOARDING_TTL_MINUTES,
      defaults: {
        pppoe: this.onboarding.checkConfig('pppoe', undefined).config,
        hotspot: this.onboarding.checkConfig('hotspot', undefined).config,
        both: this.onboarding.checkConfig('both', undefined).config,
      },
    };
  }

  /** Validates a network design (pools, interfaces, overlaps) without saving. */
  @RequirePermissions('network.view')
  @Post('network/routers/check-config')
  checkConfig(@Body(zBody(checkSchema)) b: z.infer<typeof checkSchema>) {
    return this.onboarding.checkConfig(b.role, b.networkConfig, b.expectedSubscribers);
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('router.create', 'nas_device')
  @Post('network/routers')
  async createRouter(@CurrentStaff() s: StaffPrincipal, @Body(zBody(routerSchema)) b: z.infer<typeof routerSchema>) {
    const r = await this.onboarding.createRouter(s.tenantId, s.id, b);
    return { router: toNasDto(r.nas), command: r.command, expiresAt: r.expiresAt, warnings: r.warnings };
  }

  @RequirePermissions('network.manage', 'settings.manage')
  @Audit('router.onboarding_token', 'nas_device')
  @Post('network/routers/:id/onboarding-token')
  reissue(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.onboarding.reissueToken(s.tenantId, id, s.id);
  }

  /** New keys for a working router: the old ones stay in use until the router connected with the new ones. */
  @RequirePermissions('network.manage', 'settings.manage')
  @RequireStepUp()
  @Audit('router.keys_change', 'nas_device')
  @Post('network/routers/:id/new-keys')
  changeKeys(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.onboarding.changeKeys(s.tenantId, id, s.id);
  }

  @RequirePermissions('network.view')
  @Get('network/routers/:id/onboarding')
  status(@Param('id', ParseUUIDPipe) id: string) {
    return this.onboarding.status(id);
  }

  @RequirePermissions('network.manage')
  @Get('network/routers/:id/removal-script')
  removal() {
    return { script: this.onboarding.removalScript() };
  }

  // ---------- Called by routers (public, token-authenticated) ----------

  /** One-time script download: `/tool fetch url=".../r/<token>.rsc"`. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('r/:file')
  async script(@Param('file') file: string, @Res() res: Response) {
    const m = /^([A-Za-z0-9_-]{16,64})\.rsc$/.exec(file);
    if (!m) {
      res.status(404).type('text/plain').send('# Not found');
      return;
    }
    try {
      const body = await this.onboarding.renderScript(m[1]);
      res.setHeader('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send(body);
    } catch (err) {
      // RouterOS shows the body on failure: make it a comment the technician can read.
      const message = (err as Error).message.replace(/[\r\n]/g, ' ');
      res.status(410).type('text/plain').send(`:error "NetPort: ${message.replace(/"/g, "'")}"`);
    }
  }

  /** Survival list for this router (§4.1). Holds its customers' passwords: agent token only. */
  @Public()
  @Throttle({ default: { limit: 6, ttl: 60_000, getTracker: routerTracker } })
  @Get('r/agent/grace.rsc')
  async grace(@Headers('authorization') authz: string | undefined, @Ip() ip: string, @Res() res: Response) {
    const body = await this.unknown.guard(ip, async () => this.onboarding.graceList(routerBearer(authz)));
    res.setHeader('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send(body);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('r/register')
  register(@Headers('authorization') authz: string | undefined, @Body(zBody(registerSchema)) b: z.infer<typeof registerSchema>) {
    return this.onboarding.register(routerBearer(authz), b);
  }

  @Public()
  @Throttle({ default: { limit: 12, ttl: 60_000, getTracker: routerTracker } })
  @Post('r/heartbeat')
  heartbeat(@Headers('authorization') authz: string | undefined, @Ip() ip: string, @Body(zBody(heartbeatSchema)) b: z.infer<typeof heartbeatSchema>) {
    return this.unknown.guard(ip, async () => this.onboarding.heartbeat(routerBearer(authz), b));
  }

  /**
   * Hotspot login.html served to the router (see routerLoginPage).
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('r/portal/:nasId/login.html')
  portalLogin(@Param('nasId', ParseUUIDPipe) nasId: string, @Res() res: Response) {
    res.setHeader('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(routerLoginPage(env.PORTAL_PUBLIC_URL ?? env.PUBLIC_APP_URL, nasId));
  }
}
