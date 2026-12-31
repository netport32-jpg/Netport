import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { getRedis } from '../infra/redis';

/**
 * open = one entry per fault, seen = its last case, urgent = when it became urgent, tried/told = the
 * first person, second = the second person, ack = somebody is on it.
 */
export type Bucket = 'open' | 'seen' | 'urgent' | 'tried' | 'told' | 'second' | 'ack';
const BUCKETS: Bucket[] = ['open', 'seen', 'urgent', 'tried', 'told', 'second', 'ack'];
const redisKey = (bucket: Bucket) => `netport:alerts:${bucket}`;

/**
 * What has already been told, shared by every server and kept over a restart. `claim` succeeds for
 * one caller only, so two servers never send the same alert. While Redis is away, this server
 * remembers for itself: a repeated alert is better than a missing one.
 */
export class AlertState {
  private readonly logger = new Logger(AlertState.name);
  private readonly local = new Map<Bucket, Map<string, string>>(BUCKETS.map((b) => [b, new Map<string, string>()]));
  private readonly hits = new Map<string, number[]>();
  private warned = false;

  private async shared<T>(work: (redis: NonNullable<ReturnType<typeof getRedis>>) => Promise<T>): Promise<T | undefined> {
    const redis = getRedis();
    if (!redis) return undefined;
    try {
      const result = await work(redis);
      this.warned = false;
      return result;
    } catch (err) {
      if (!this.warned) this.logger.warn({ err: (err as Error).message }, 'Redis is away: alerts are remembered by this server only');
      this.warned = true;
      return undefined;
    }
  }

  async claim(bucket: Bucket, key: string, value: string): Promise<boolean> {
    const mine = this.local.get(bucket)!;
    if (mine.has(key)) return false;
    const added = await this.shared((r) => r.hsetnx(redisKey(bucket), key, value));
    if (added === undefined) mine.set(key, value);
    return added !== 0;
  }

  async set(bucket: Bucket, key: string, value: string): Promise<void> {
    if ((await this.shared((r) => r.hset(redisKey(bucket), key, value))) === undefined) this.local.get(bucket)!.set(key, value);
  }

  async has(bucket: Bucket, key: string): Promise<boolean> {
    return this.local.get(bucket)!.has(key) || !!(await this.shared((r) => r.hget(redisKey(bucket), key)));
  }

  async all(bucket: Bucket): Promise<Map<string, string>> {
    return new Map([...Object.entries((await this.shared((r) => r.hgetall(redisKey(bucket)))) ?? {}), ...this.local.get(bucket)!]);
  }

  /** True for the one caller that removed it. */
  async drop(bucket: Bucket, key: string): Promise<boolean> {
    const mine = this.local.get(bucket)!.delete(key);
    return !!(await this.shared((r) => r.hdel(redisKey(bucket), key))) || mine;
  }

  /** Forgets everything about a fault. True for the one caller that closed it. */
  async close(key: string): Promise<boolean> {
    const closed = await this.drop('open', key);
    if (closed) for (const b of BUCKETS) if (b !== 'open') await this.drop(b, key);
    return closed;
  }

  /** Records one more case and returns how many there were in the window. */
  async count(name: string, windowMs: number): Promise<number> {
    const now = Date.now();
    const key = `netport:alerts:count:${name}`;
    const replies = await this.shared((r) => r.multi().zadd(key, now, randomUUID()).zremrangebyscore(key, '-inf', now - windowMs).zcard(key).pexpire(key, windowMs).exec());
    if (replies) return Number(replies[2][1]);
    const recent = [...(this.hits.get(name) ?? []).filter((t) => t > now - windowMs), now];
    this.hits.set(name, recent);
    return recent.length;
  }

  async resetCount(name: string): Promise<void> {
    this.hits.delete(name);
    await this.shared((r) => r.del(`netport:alerts:count:${name}`));
  }
}
