 
import { Client } from 'pg';
import { clearTestDbNameFile, pgUrlsFor, resolveTestDbName } from './test-db';

/** Drops the per-invocation test database allocated by globalSetup. */
export default async function globalTeardown(): Promise<void> {
  const dbName = resolveTestDbName();
  // Keep the shared default around for ad-hoc inspection; only drop unique runs.
  if (dbName === 'netport_test' && !process.env.TEST_DB_NAME) {
    clearTestDbNameFile();
    return;
  }
  const urls = pgUrlsFor(dbName);
  const target = new URL(urls.migration);
  const admin = new URL(target.toString());
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  try {
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    console.log(`Dropped test database: ${dbName}`);
  } catch (err) {
    console.warn('Test database teardown skipped:', err instanceof Error ? err.message : err);
  } finally {
    await client.end().catch(() => undefined);
    clearTestDbNameFile();
  }
}
