import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env';
import { als, currentStore } from '../common/context';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function createPool(connectionString = env.DATABASE_URL): Pool {
  return new Pool({
    connectionString,
    max: env.DATABASE_POOL_MAX,
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
    application_name: 'netport-api',
  });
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

  constructor() {
    this.pool = createPool();
    this.root = drizzle(this.pool, { schema });
  }

  async tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = currentStore();
    if (store?.tx) return fn(store.tx);
    return this.root.transaction(async (tx) => {
      if (store?.bypassRls) {
        await tx.execute(sql`select set_config('app.bypass_rls', 'on', true)`);
      } else if (store?.tenantId) {
        await tx.execute(sql`select set_config('app.tenant_id', ${store.tenantId}, true)`);
      }
      const inner = { ...(store ?? { requestId: 'anonymous' }), tx };
      return als.run(inner, () => fn(tx));
    });
  }

  /** Explicit tenant scope (used by public tenant routes, workers, webhooks after routing). */
  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = currentStore();
    return als.run({ ...(store ?? { requestId: 'anonymous' }), tenantId, bypassRls: false, tx: undefined }, () =>
      this.tx(fn),
    );
  }

  /** Cross-tenant system scope. Use only for platform-owner endpoints, routing lookups and sweeps. */
  asSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = currentStore();
    return als.run({ ...(store ?? { requestId: 'system' }), bypassRls: true, tx: undefined }, () => this.tx(fn));
  }

  async ping(): Promise<void> {
    await this.pool.query('select 1');
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
