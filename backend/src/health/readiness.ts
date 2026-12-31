import { Logger } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service';
import { getRedis } from '../infra/redis';
import { lastBeat } from '../queues/pulse';

export type Check = 'ok' | 'fail' | 'skipped';
export type Checks = Record<'database' | 'redis' | 'worker', Check>;

/** A monitor should get its answer well before its own time limit. */
const LIMIT_MS = 2_000;
/** Anybody may ask, so the answer is reused for a moment instead of asking the database each time. */
const REUSE_MS = 5_000;
const WORKER_SILENT_MS = 90_000;

const logger = new Logger('Readiness');
let last: { at: number; checks: Promise<Checks> } | null = null;

async function check(name: string, work: () => Promise<unknown>): Promise<Check> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), LIMIT_MS);
  });
  try {
    await Promise.race([work(), late]);
    return 'ok';
  } catch (err) {
    logger.warn({ check: name, err: (err as Error).message }, 'Not ready');
    return 'fail';
  } finally {
    clearTimeout(timer);
  }
}

async function worker(): Promise<void> {
  const at = await lastBeat();
  if (!at || Date.now() - at > WORKER_SILENT_MS) throw new Error('the worker has not reported');
}

export function readiness(db: DatabaseService): Promise<Checks> {
  if (last && Math.abs(Date.now() - last.at) < REUSE_MS) return last.checks;
  const redis = getRedis();
  const checks = Promise.all([
    check('database', () => db.ping()),
    redis ? check('redis', () => redis.ping()) : 'skipped',
    redis ? check('worker', worker) : 'skipped',
  ]).then(([database, r, w]) => ({ database, redis: r, worker: w }) as Checks);
  last = { at: Date.now(), checks };
  return checks;
}
