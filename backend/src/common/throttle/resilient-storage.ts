import { Logger } from '@nestjs/common';
import {
  ThrottlerStorageService,
  type ThrottlerStorage,
} from '@nestjs/throttler';

const RETRY_AFTER_MS = 5_000;
const WAIT_MS = 500;

/**
 * Counts in Redis (shared by every instance). While Redis is down it counts in memory instead:
 * limits are then per instance, but the API keeps answering.
 */
export class ResilientThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger('RateLimits');
  private readonly local = new ThrottlerStorageService();
  private localUntil = 0;

  constructor(private readonly shared: ThrottlerStorage) {}

  async increment(
    ...args: Parameters<ThrottlerStorage['increment']>
  ): ReturnType<ThrottlerStorage['increment']> {
    if (Date.now() < this.localUntil) return this.local.increment(...args);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.shared.increment(...args),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Redis did not answer in time')),
            WAIT_MS,
          );
        }),
      ]);
    } catch (err) {
      this.localUntil = Date.now() + RETRY_AFTER_MS;
      this.logger.warn(
        { err: (err as Error).message },
        'Counting rate limits in memory: Redis is unavailable',
      );
      return this.local.increment(...args);
    } finally {
      clearTimeout(timer);
    }
  }
}
