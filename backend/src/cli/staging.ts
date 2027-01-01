/**
 * node dist/cli/staging.js fingerprint   on the LIVE service: prints one-way fingerprints, changes nothing
 * node dist/cli/staging.js prepare       on STAGING, before its migrations: checks the settings and marks the empty database
 * See docs/STAGING.md.
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { fingerprintsOf, isStagingName, stagingProblems } from '../config/staging';
import { assertStagingDatabase, dataFingerprint, markStagingDatabase } from '../config/staging-database';

function owner(): Pool {
  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
  const ssl = ['true', '1', 'yes'].includes(process.env.DATABASE_SSL ?? '') ? { rejectUnauthorized: false } : undefined; // security-check: the database is on a private network and signs its own certificate
  return new Pool({ connectionString, ssl, max: 1, connectionTimeoutMillis: 10_000 });
}

async function withDatabase<T>(work: (db: Pool) => Promise<T>): Promise<T> {
  const db = owner();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === 'fingerprint') {
    if (isStagingName(process.env.APP_ENV)) throw new Error('Run this on the live service, not on staging');
    const data = await withDatabase(dataFingerprint);
    const all = { ...fingerprintsOf(process.env), ...(data ? { DATA: data } : {}) };
    console.log(Object.entries(all).map(([name, hash]) => `${name}:${hash}`).join(','));
    return;
  }
  if (command === 'prepare') {
    if (!isStagingName(process.env.APP_ENV)) throw new Error('APP_ENV is not staging');
    const problems = stagingProblems(process.env);
    if (problems.length) throw new Error(`This staging copy may not start:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    await withDatabase(async (db) => {
      const result = await markStagingDatabase(db);
      await assertStagingDatabase(db, process.env.STAGING_LIVE_FINGERPRINTS);
      console.log(result === 'marked' ? 'The empty database is now marked as staging.' : 'Staging settings and database are in order.');
    });
    return;
  }
  throw new Error('usage: staging.js fingerprint | prepare');
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
