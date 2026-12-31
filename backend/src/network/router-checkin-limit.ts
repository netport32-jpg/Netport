import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { tooMany } from '../common/errors';

const MINUTE = 60_000;
const UNKNOWN_PER_MINUTE = 12;
const MAX_ADDRESSES = 10_000;

/**
 * Routers count one by one, by their own token: many of them can sit behind one public address.
 * For `@Throttle({ default: { getTracker: routerTracker } })`.
 */
export function routerTracker(req: Record<string, unknown>): string {
  const { headers, ip } = req as unknown as Request;
  const token = /^Bearer (\S{16,128})$/.exec(headers.authorization ?? '')?.[1];
  return token ? `router:${createHash('sha256').update(token).digest('base64url').slice(0, 22)}` : `ip:${ip ?? 'unknown'}`;
}

/** Callers whose token no router has: these do count per address, whatever token they send. */
export class UnknownRouterCalls {
  private readonly seen = new Map<string, { since: number; n: number }>();

  /** Runs a router call; an unknown caller gets 429 instead of 401 once its address had too many. */
  async guard<T>(ip: string | undefined, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if ((err as { getStatus?: () => number }).getStatus?.() === 401 && this.tooMany(ip ?? 'unknown')) throw tooMany('Too many requests', 60);
      throw err;
    }
  }

  private tooMany(ip: string, now = Date.now()): boolean {
    const hit = this.seen.get(ip);
    if (hit && now - hit.since < MINUTE) return ++hit.n > UNKNOWN_PER_MINUTE;
    if (this.seen.size >= MAX_ADDRESSES) this.seen.clear();
    this.seen.set(ip, { since: now, n: 1 });
    return false;
  }
}
