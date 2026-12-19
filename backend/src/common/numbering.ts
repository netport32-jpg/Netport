import { sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Tx } from '../database/database.service';

/**
 * Next per-tenant sequence number for a table with (tenant_id, number): INC-12, JOB-40, CMP-3.
 * An advisory lock serialises callers for the rest of the transaction; the unique index on
 * (tenant_id, number) backs it up. Filters by tenant explicitly so it is right under bypass too.
 */
export async function nextTenantNumber(tx: Tx, table: PgTable, tenantId: string, scope: string): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${scope}-number:${tenantId}`}))`);
  const rows = await tx.execute<{ max: number }>(sql`select coalesce(max(number), 0)::int as max from ${table} where tenant_id = ${tenantId}`);
  return Number(rows.rows[0]?.max ?? 0) + 1;
}
