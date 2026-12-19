 
import { Client } from 'pg';
import { runMigrations } from '../src/database/migrate';
import { allocateTestDbName, pgUrlsFor } from './test-db';

/** Recreates a unique test database for this Jest invocation and applies migrations. */
export default async function globalSetup(): Promise<void> {
  const dbName = allocateTestDbName();
  const urls = pgUrlsFor(dbName);
  process.env.DATABASE_URL = urls.app;
  process.env.MIGRATION_DATABASE_URL = urls.migration;

  const target = new URL(urls.migration);
  const admin = new URL(target.toString());
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${dbName}`);
    // Runtime role may already exist (docker init / CI); ensure it can connect to this new DB.
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
          EXECUTE format('GRANT CONNECT ON DATABASE %I TO netport_app', '${dbName}');
        END IF;
      END $$;
    `);
  } finally {
    await client.end();
  }
  await runMigrations(urls.migration);
  console.log(`Test database ready: ${dbName}`);
}
