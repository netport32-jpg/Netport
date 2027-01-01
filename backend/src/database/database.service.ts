import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  NodePgSession,
  NodePgTransaction,
} from 'drizzle-orm/node-postgres/session';
import { Pool, type PoolClient, type PoolConfig, type QueryConfig } from 'pg';
import { env } from '../config/env';
import { als, currentStore, type RequestStore } from '../common/context';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Scheduled clean-ups and reports may scan a lot; they get their own connections and more time. */
const MAINTENANCE_TIMEOUT_MS = 15 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const logger = new Logger('Database');

export function createPool(
  connectionString = env.DATABASE_URL,
  overrides: PoolConfig = {},
): Pool {
  const pool = new Pool({
    connectionString,
    max: env.DATABASE_POOL_MAX,
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined, // security-check: the database is on a private network and signs its own certificate
    application_name: 'netport-api',
    keepAlive: true,
    // Every wait has an end: a slow or frozen database must fail requests, not hang them all.
    connectionTimeoutMillis: 5_000,
    statement_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS,
    query_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS + 5_000,
    idle_in_transaction_session_timeout: 60_000,
    ...overrides,
  });
  // Without a listener, one idle connection dropped by a Postgres restart ends the whole process.
  pool.on('error', (err) =>
    logger.warn({ err: err.message }, 'Idle database connection lost'),
  );
  return pool;
}

/** The driver stopped waiting for an answer (Drizzle wraps the original error). */
function timedOut(err: unknown): boolean {
  for (
    let e = err as { message?: string; cause?: unknown } | undefined, i = 0;
    e && i < 5;
    e = e.cause as typeof e, i++
  ) {
    if (e.message === 'Query read timeout') return true;
  }
  return false;
}

/** `begin` plus the RLS scope in one round trip. The tenant id is checked because it is not a bind parameter here. */
function beginStatement(store: RequestStore | undefined): string {
  if (store?.bypassRls)
    return `begin; select set_config('app.bypass_rls', 'on', true)`;
  if (store?.tenantId) {
    if (!UUID.test(store.tenantId))
      throw new Error('Invalid tenant id in request context');
    return `begin; select set_config('app.tenant_id', '${store.tenantId}', true)`;
  }
  return 'begin';
}

/**
 * All data access goes through `tx()`, which opens a transaction and sets the
 * RLS session variables from the current request context:
 *   - tenant-scoped principal → app.tenant_id
 *   - platform/system work    → app.bypass_rls = on
 *   - neither                 → no tenant rows are visible (deny by default)
 * Nested calls reuse the active transaction.
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly pool: Pool;
  readonly root: Db;
  private maintenance: Pool | null = null;

  constructor() {
    this.pool = createPool();
    this.root = drizzle(this.pool, { schema });
  }

  async tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = currentStore();
    if (store?.tx) return fn(store.tx);
    return this.run(this.pool, store, fn);
  }

  /**
   * Drizzle's own `transaction()` never returns the connection when `begin` fails, so a short
   * database outage would use up the pool for good. Here a connection that failed is destroyed.
   */
  private async run<T>(
    pool: Pool,
    store: RequestStore | undefined,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const begin = beginStatement(store);
    const client = await pool.connect();
    let broken: Error | undefined;
    const onError = (err: Error) => {
      broken = err;
    };
    client.on('error', onError);
    try {
      await client.query(begin);
      const tx = this.transactionOn(client);
      const result = await als.run(
        { ...(store ?? { requestId: 'anonymous' }), tx },
        () => fn(tx),
      );
      await client.query('commit');
      return result;
    } catch (err) {
      // After a client-side timeout the connection is still busy: a rollback would wait in line behind it.
      if (timedOut(err)) broken ??= err as Error;
      if (!broken) {
        await client.query('rollback').catch((e: Error) => {
          broken ??= e;
        });
      }
      throw err;
    } finally {
      client.removeListener('error', onError);
      client.release(broken);
    }
  }

  private transactionOn(client: PoolClient): Tx {
    const { dialect, session } = this.root as unknown as {
      dialect: unknown;
      session: { schema: unknown };
    };
    type Args = ConstructorParameters<typeof NodePgSession>;
    const s = new NodePgSession(
      client,
      dialect as Args[1],
      session.schema as Args[2],
    );
    type TxArgs = ConstructorParameters<typeof NodePgTransaction>;
    return new NodePgTransaction(
      dialect as TxArgs[0],
      s,
      session.schema as TxArgs[2],
    ) as unknown as Tx;
  }

  /** Explicit tenant scope (used by public tenant routes, workers, webhooks after routing). */
  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = currentStore();
    return als.run(
      {
        ...(store ?? { requestId: 'anonymous' }),
        tenantId,
        bypassRls: false,
        tx: undefined,
      },
      () => this.tx(fn),
    );
  }

  /** Cross-tenant system scope. Use only for platform-owner endpoints, routing lookups and sweeps. */
  asSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = currentStore();
    return als.run(
      { ...(store ?? { requestId: 'system' }), bypassRls: true, tx: undefined },
      () => this.tx(fn),
    );
  }

  /** `asSystem` for scheduled work that may take minutes. Never call it from a web request. */
  asMaintenance<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    this.maintenance ??= createPool(env.DATABASE_URL, {
      max: 2,
      application_name: 'netport-maintenance',
      statement_timeout: MAINTENANCE_TIMEOUT_MS,
      query_timeout: MAINTENANCE_TIMEOUT_MS + 5_000,
    });
    const store: RequestStore = {
      ...(currentStore() ?? { requestId: 'maintenance' }),
      bypassRls: true,
      tx: undefined,
    };
    return this.run(this.maintenance, store, fn);
  }

  async ping(): Promise<void> {
    const query: QueryConfig & { query_timeout: number } = {
      text: 'select 1',
      query_timeout: 3_000,
    };
    await this.pool.query(query);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.pool.end(), this.maintenance?.end()]);
  }
}
