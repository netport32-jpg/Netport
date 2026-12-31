import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentOwner, CurrentStaff, PlatformRoles, Principals, RequirePermissions, RequireStepUp } from '../../common/decorators';
import type { PlatformOwnerPrincipal, StaffPrincipal } from '../../common/principal';
import { zBody, zPatch } from '../../common/zod.pipe';
import { ROUTEROS_CHANNELS } from '../../database/schema';
import { RouterOsReleasesService } from './releases.service';
import { RouterUpdatesService } from './router-updates.service';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24 h)');
const channel = z.enum(ROUTEROS_CHANNELS as unknown as [string, ...string[]]).transform((c) => c as (typeof ROUTEROS_CHANNELS)[number]);

const runSchema = z
  .object({
    nasIds: z.array(z.uuid()).min(1).max(500),
    channel: channel.optional(),
    /** Both null = start now; omitted = the ISP's maintenance window. */
    windowStart: hhmm.nullable().optional(),
    windowEnd: hhmm.nullable().optional(),
    batchSize: z.number().int().min(1).max(20).optional(),
    canaryNasId: z.uuid().nullable().optional(),
    upgradeFirmware: z.boolean().optional(),
  })
  .strict()
  .refine((b) => (b.windowStart === null) === (b.windowEnd === null), { message: 'Set both window times, or neither for "now"', path: ['windowEnd'] });

const prefsSchema = zPatch(z.object({ channel, windowStart: hhmm, windowEnd: hhmm, batchSize: z.number().int().min(1).max(20) })).strict();
const changelogSchema = z.object({ channel, version: z.string().regex(/^\d+\.\d+(\.\d+)?((beta|rc)\d+)?$/) }).strict();
const safeSchema = z.object({ versions: z.array(z.string().trim().max(20)).max(50).nullable(), note: z.string().trim().max(300).nullable().optional() }).strict();

/** Network → Router updates (§29.1). Seeing needs network.view; rolling out needs network.updates and a fresh second step. */
@Controller('network/updates')
export class RouterUpdatesController {
  constructor(
    private readonly updates: RouterUpdatesService,
    private readonly releases: RouterOsReleasesService,
  ) {}

  @RequirePermissions('network.view')
  @Get()
  overview(@CurrentStaff() s: StaffPrincipal) {
    return this.updates.overview(s.tenantId);
  }

  @RequirePermissions('network.view')
  @Get('releases')
  list() {
    return this.releases.list();
  }

  /** NetPort's staff: which RouterOS versions count as safe, for every ISP. */
  @Principals('platform_owner')
  @Get('safe-versions')
  safeVersions() {
    return this.releases.safeVersions();
  }

  @Principals('platform_owner')
  @PlatformRoles('support')
  @Put('safe-versions')
  setSafeVersions(@CurrentOwner() o: PlatformOwnerPrincipal, @Body(zBody(safeSchema)) b: z.infer<typeof safeSchema>) {
    return this.releases.setSafeVersions(o, b);
  }

  @RequirePermissions('network.view')
  @Get('changelog')
  async changelog(@Query(zBody(changelogSchema)) q: z.infer<typeof changelogSchema>) {
    return { changelog: await this.releases.changelog(q.channel, q.version) };
  }

  @RequirePermissions('settings.manage')
  @Put('settings')
  setPrefs(@CurrentStaff() s: StaffPrincipal, @Body(zBody(prefsSchema)) b: z.infer<typeof prefsSchema>) {
    return this.updates.setPrefs(s.tenantId, b);
  }

  @RequirePermissions('network.view')
  @Get('runs')
  runs() {
    return this.updates.runs();
  }

  @RequirePermissions('network.updates')
  @RequireStepUp()
  @Post('runs')
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(runSchema)) b: z.infer<typeof runSchema>) {
    return this.updates.createRun(s, b);
  }

  @RequirePermissions('network.view')
  @Get('runs/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.updates.detail(id);
  }

  @RequirePermissions('network.updates')
  @Post('runs/:id/cancel')
  cancel(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.updates.cancel(s, id);
  }

  @RequirePermissions('network.updates')
  @RequireStepUp()
  @Post('runs/:id/resume')
  resume(@Param('id', ParseUUIDPipe) id: string) {
    return this.updates.resume(id);
  }
}
