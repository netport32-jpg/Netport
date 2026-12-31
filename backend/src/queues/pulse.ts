import { Logger } from '@nestjs/common';
import { getRedis } from '../infra/redis';

/**
 * Signs of life the worker leaves in Redis, so the API can tell when the worker or one of its timed
 * jobs has stopped. Losing one of these writes must never hurt the job itself.
 */
const BEAT = 'netport:worker:beat';
const DONE = 'netport:jobs:done';
const ERRORS = 'netport:jobs:error';
export const BEAT_EVERY_MS = 20_000;
/** Some timed jobs run every few seconds: noting that twice a minute is enough. */
const NOTE_EVERY_MS = 30_000;

const logger = new Logger('Pulse');
const notedAt = new Map<string, number>();

async function quietly(work: Promise<unknown> | undefined): Promise<void> {
  await work?.catch((err: Error) => logger.debug({ err: err.message }, 'Could not note a sign of life'));
}

export const beat = () => quietly(getRedis()?.set(BEAT, Date.now()));

/** When the worker last reported, or null when it never has. Throws when Redis is away. */
export async function lastBeat(): Promise<number | null> {
  return Number(await getRedis()?.get(BEAT)) || null;
}

/** A job starts being watched when the worker first knows it; its first run is due after one interval. */
export const watchJob = (job: string) => quietly(getRedis()?.hsetnx(DONE, job, Date.now()));

export async function jobDone(job: string): Promise<void> {
  const now = Date.now();
  if (now - (notedAt.get(job) ?? 0) < NOTE_EVERY_MS) return;
  notedAt.set(job, now);
  await quietly(getRedis()?.hset(DONE, job, now));
}

export const jobError = (job: string, message: string) => quietly(getRedis()?.hset(ERRORS, job, message.slice(0, 300)));

/** Last good run and last error of each timed job. Throws when Redis is away. */
export async function jobRuns(): Promise<{ done: Record<string, string>; errors: Record<string, string> }> {
  const redis = getRedis();
  return { done: (await redis?.hgetall(DONE)) ?? {}, errors: (await redis?.hgetall(ERRORS)) ?? {} };
}
