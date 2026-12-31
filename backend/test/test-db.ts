import fs from 'node:fs';
import path from 'node:path';

/**
 * Parallel `npx jest` processes used to share `netport_test` and each globalSetup
 * ran `DROP DATABASE … WITH (FORCE)`, terminating sibling connections mid-request
 * (signup → HTTP 500 / "Connection terminated unexpectedly").
 *
 * Each Jest invocation gets its own DB name. globalSetup hands it down in the environment, which
 * worker processes inherit; the file under the parent PID shows which runs are still open.
 * Test files of one run share it, so they run one after another (maxWorkers in package.json).
 */
const OWN_DB = 'NETPORT_JEST_DB';
const SAFE_DB = /^netport_test[a-z0-9_]*$/;

function statePath(): string {
  return path.join(__dirname, `.jest-db-name.${process.ppid}`);
}

export function resolveTestDbName(): string {
  if (process.env.TEST_DB_NAME) {
    if (!SAFE_DB.test(process.env.TEST_DB_NAME)) {
      throw new Error(`Refusing non-test database name "${process.env.TEST_DB_NAME}"`);
    }
    return process.env.TEST_DB_NAME;
  }
  // Both set: pgUrlsFor uses them and ignores the name.
  if (process.env.TEST_DATABASE_URL && process.env.TEST_MIGRATION_DATABASE_URL) return 'netport_test';
  const file = statePath();
  const name = process.env[OWN_DB] ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '');
  if (!name) {
    // An old database would give false failures and, worse, false passes.
    throw new Error('This test process does not know its database. Start tests with jest from backend/, or set TEST_DB_NAME.');
  }
  if (!SAFE_DB.test(name)) throw new Error(`Refusing non-test database name "${name}"`);
  return name;
}

/** Call from globalSetup only — creates a unique DB name for this Jest tree. */
export function allocateTestDbName(): string {
  // Explicit env wins (CI / debugging). Do not invent a parallel unique name.
  if (!process.env.TEST_DATABASE_URL !== !process.env.TEST_MIGRATION_DATABASE_URL) {
    throw new Error('Set both TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL, or neither.');
  }
  if (process.env.TEST_DB_NAME || process.env.TEST_DATABASE_URL) {
    const name = resolveTestDbName();
    fs.writeFileSync(statePath(), name, 'utf8');
    return name;
  }
  const name = `netport_test_${process.ppid}_${Date.now().toString(36)}`;
  process.env[OWN_DB] = name;
  fs.writeFileSync(statePath(), name, 'utf8');
  return name;
}

export function clearTestDbNameFile(): void {
  try {
    fs.unlinkSync(statePath());
  } catch {
    /* ignore */
  }
}

export function pgUrlsFor(dbName: string): { app: string; migration: string } {
  const host = process.env.TEST_PG_HOST ?? 'localhost:5432';
  // When TEST_*_DATABASE_URL is set it wins (fixed DB); otherwise derive from dbName.
  if (process.env.TEST_DATABASE_URL && process.env.TEST_MIGRATION_DATABASE_URL) {
    return { app: process.env.TEST_DATABASE_URL, migration: process.env.TEST_MIGRATION_DATABASE_URL };
  }
  return {
    app: `postgres://netport_app:netport_app_password@${host}/${dbName}`,
    migration: `postgres://netport:netport_password@${host}/${dbName}`,
  };
}
