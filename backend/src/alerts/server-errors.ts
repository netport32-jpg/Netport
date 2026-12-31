import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getRedis } from '../infra/redis';

/** Answers of this server since the last look. Each server leaves its own count in Redis for the others. */
const WINDOW = 'netport:http:window';
const SERVER = randomUUID();
/** The look is every 5 minutes: an older count belongs to a server that is gone. */
const FRESH_MS = 7 * 60_000;
/** More than 1 in 100, and enough of them that it is not one person trying again. */
const LIMIT = 0.01;
const MIN_FAILED = 10;

export interface Answers {
  total: number;
  failed: number;
}

let mine: Answers = { total: 0, failed: 0 };

export function countResponses(req: Request, res: Response, next: NextFunction): void {
  // A monitor asking whether we work is not a visitor.
  if (req.path !== '/health' && req.path !== '/ready') {
    res.on('finish', () => {
      mine.total++;
      if (res.statusCode >= 500) mine.failed++;
    });
  }
  next();
}

/** All servers together, about the last 5 minutes. Starts this server's next count. */
export async function takeWindow(now = Date.now()): Promise<Answers> {
  const own = mine;
  mine = { total: 0, failed: 0 };
  const sum = { ...own };
  try {
    const redis = getRedis();
    if (!redis) return sum;
    await redis.hset(WINDOW, SERVER, JSON.stringify({ at: now, ...own }));
    for (const [server, json] of Object.entries(await redis.hgetall(WINDOW))) {
      const other = JSON.parse(json) as Answers & { at: number };
      if (now - other.at > FRESH_MS) await redis.hdel(WINDOW, server);
      else if (server !== SERVER) {
        sum.total += other.total;
        sum.failed += other.failed;
      }
    }
    return sum;
  } catch {
    // Redis has its own alert; this server's count is still true.
    return { ...own };
  }
}

export function errorRate({ total, failed }: Answers): 'good' | 'bad' | 'unknown' {
  if (!total) return 'unknown';
  return failed >= MIN_FAILED && failed / total > LIMIT ? 'bad' : 'good';
}
