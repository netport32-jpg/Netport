import type { LoggerService } from '@nestjs/common';
import type { Pool } from 'pg';
import { env, isStaging } from './env';
import { assertStagingDatabase, isMarked } from './staging-database';
import { installStagingGuard } from './staging-guard';

/** First thing main.ts and worker.ts do. Does nothing on a normal server. */
export function guardStaging(): void {
  if (isStaging) installStagingGuard();
}

/**
 * Staging runs only on its own marked database. The other way round, a marked database without
 * APP_ENV=staging is a staging copy that lost its blocks, so it stops too. The live database has no
 * mark, and a normal server that cannot read the mark carries on: this check never stops production.
 */
export async function assertRightDatabase(pool: Pool, logger: LoggerService): Promise<void> {
  if (isStaging) {
    await assertStagingDatabase(pool, env.STAGING_LIVE_FINGERPRINTS);
    logger.warn('STAGING: a test copy. Messages, payments and connections are limited to the allowed ones.');
    return;
  }
  const marked = await isMarked(pool).catch((err: Error) => {
    logger.warn({ err: err.message }, 'Could not read the database mark');
    return false;
  });
  if (marked) throw new Error('This is a staging database, but APP_ENV is not "staging". Set APP_ENV=staging.');
}
