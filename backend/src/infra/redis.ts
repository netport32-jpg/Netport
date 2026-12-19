import IORedis, { type Redis } from 'ioredis';
import { env } from '../config/env';

let shared: Redis | null = null;

/** Shared connection for BullMQ producers, throttling and readiness checks. */
export function getRedis(): Redis | null {
  if (!env.REDIS_URL) return null;
  if (!shared) shared = createRedis();
  return shared;
}

export function createRedis(): Redis {
  return new IORedis(env.REDIS_URL!, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
    tls: env.REDIS_URL!.startsWith('rediss://') ? {} : undefined,
  });
}

export async function closeRedis(): Promise<void> {
  if (shared) {
    await shared.quit().catch(() => undefined);
    shared = null;
  }
}
