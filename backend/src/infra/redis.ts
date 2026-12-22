import { Logger } from '@nestjs/common';
import IORedis, { type Redis, type RedisOptions } from 'ioredis';
import { env } from '../config/env';

const logger = new Logger('Redis');
let shared: Redis | null = null;

function connect(options: RedisOptions): Redis {
  const redis = new IORedis(env.REDIS_URL!, {
    enableReadyCheck: true,
    lazyConnect: false,
    tls: env.REDIS_URL!.startsWith('rediss://') ? {} : undefined,
    ...options,
  });
  let down = false;
  redis.on('error', (err: Error) => {
    if (!down) logger.warn({ err: err.message }, 'Redis unreachable');
    down = true;
  });
  redis.on('ready', () => {
    if (down) logger.log('Redis is back');
    down = false;
  });
  return redis;
}

/**
 * Shared connection for BullMQ producers, throttling and readiness checks. Web requests use it,
 * so it gives up quickly: a Redis outage must not make the API hang.
 */
export function getRedis(): Redis | null {
  if (!env.REDIS_URL) return null;
  shared ??= connect({
    maxRetriesPerRequest: 1,
    commandTimeout: 3_000,
    connectTimeout: 3_000,
  });
  return shared;
}

/** Worker connection: BullMQ needs it to wait for jobs (and for Redis to return) without a limit. */
export function createRedis(): Redis {
  return connect({ maxRetriesPerRequest: null });
}

export async function closeRedis(): Promise<void> {
  if (shared) {
    await shared.quit().catch(() => undefined);
    shared = null;
  }
}
