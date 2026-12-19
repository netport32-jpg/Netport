import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/decorators';
import { DatabaseService } from '../database/database.service';
import { getRedis } from '../infra/redis';
import { SkipThrottle } from '@nestjs/throttler';

@SkipThrottle()
@Controller()
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  /** Liveness: the process is up. */
  @Public()
  @Get('health')
  @HttpCode(200)
  health() {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  /** Readiness: dependencies reachable. Returns 503 when not ready. */
  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const checks: Record<string, 'ok' | 'fail' | 'skipped'> = { database: 'fail', redis: 'skipped' };
    try {
      await this.db.ping();
      checks.database = 'ok';
    } catch {
      checks.database = 'fail';
    }
    const redis = getRedis();
    if (redis) {
      try {
        await redis.ping();
        checks.redis = 'ok';
      } catch {
        checks.redis = 'fail';
      }
    }
    const ok = Object.values(checks).every((v) => v !== 'fail');
    res.status(ok ? 200 : 503);
    return { status: ok ? 'ready' : 'not_ready', checks };
  }
}
