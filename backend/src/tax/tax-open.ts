import { sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';

/** May this ISP know that tax invoices exist? The database function of migration 0068 is the one rule. */
export async function taxOpen(tx: Tx, tenantId: string): Promise<boolean> {
  const r = (await tx.execute(sql`select tax_open(${tenantId}::uuid) as open`)) as unknown as { rows: { open: boolean }[] };
  return r.rows[0]?.open === true;
}

export const isTaxCode = (code: string) => code.startsWith('tax.');

/** Permission codes as this ISP may see them: without the tax ones while tax invoices are hidden from it. */
export async function shownCodes<T>(tx: Tx, tenantId: string, rows: T[], code: (row: T) => string): Promise<T[]> {
  if (!rows.some((r) => isTaxCode(code(r))) || (await taxOpen(tx, tenantId))) return rows;
  return rows.filter((r) => !isTaxCode(code(r)));
}
