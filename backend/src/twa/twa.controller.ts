import { Body, Controller, Get, Headers, Param, Put, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, Public, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { TwaService } from './twa.service';

const appSchema = z
  .object({
    packageName: z.string().trim().min(3).max(150),
    certFingerprints: z.array(z.string().trim().max(100)).max(5),
    apkUrl: z.url({ protocol: /^https$/ }).max(500).nullable().optional(),
  })
  .strict();

@Controller()
export class TwaController {
  constructor(private readonly twa: TwaService) {}

  @RequirePermissions('settings.manage')
  @Get('tenant/android-app')
  get(@CurrentStaff() s: StaffPrincipal) {
    return this.twa.get(s.tenantId);
  }

  @RequirePermissions('settings.manage')
  @Audit('android_app.update', 'tenant_android_app')
  @Put('tenant/android-app')
  save(@CurrentStaff() s: StaffPrincipal, @Body(zBody(appSchema)) b: z.infer<typeof appSchema>) {
    return this.twa.save(s.tenantId, b);
  }

  /** Bubblewrap manifest the CI pipeline builds from. */
  @Public()
  @Get('public/twa/:file')
  async manifest(@Param('file') file: string, @Res() res: Response) {
    if (!/^[a-z0-9-]{2,63}\.json$/.test(file)) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=60').json(await this.twa.twaManifest(file.slice(0, -5)));
  }

  /**
   * Served for every ISP host; the web host rewrites `/.well-known/assetlinks.json` here and
   * forwards the original host. The answer is public data, so a spoofed host reveals nothing.
   */
  @Public()
  @SkipThrottle()
  @Get('.well-known/assetlinks.json')
  async assetLinks(@Headers('x-forwarded-host') fwd: string | undefined, @Headers('host') host: string | undefined, @Res() res: Response) {
    const h = (fwd ?? host ?? '').split(',')[0].trim();
    res.setHeader('Cache-Control', 'public, max-age=300').type('application/json').json(h ? await this.twa.assetLinks(h) : []);
  }
}
