import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/decorators';
import { DatabaseService } from '../database/database.service';
import { SkipThrottle } from '@nestjs/throttler';
import { readiness } from './readiness';

@SkipThrottle()
@Controller()
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  /** Liveness: the process is up. Render decides with it whether a release is good, so it depends on nothing else. */
  @Public()
  @Get('health')
  @HttpCode(200)
  health() {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  /** For the outside monitor: database, Redis and worker. 503 when one of them does not work. */
  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const checks = await readiness(this.db);
    const ok = Object.values(checks).every((v) => v !== 'fail');
    res.status(ok ? 200 : 503);
    return { status: ok ? 'ready' : 'not_ready', checks };
  }
}
