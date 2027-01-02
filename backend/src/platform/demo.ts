import { eq, sql, type SQL } from 'drizzle-orm';
import { badRequest } from '../common/errors';
import type { DatabaseService } from '../database/database.service';
import { tenants } from '../database/schema';

/** ISPs that count: a demo ISP is left out of NetPort's income, growth and customer totals. */
export const notDemo = (alias = 't'): SQL => sql`${sql.identifier(alias)}.demo_since is null`;
export const REAL_ISPS = sql`(select id from tenants where demo_since is null)`;

/** Null for a real ISP; for a demo ISP, the only numbers its SMS may reach. */
export async function demoNumbers(db: DatabaseService, tenantId: string): Promise<string[] | null> {
  const [t] = await db.asSystem((tx) => tx.select({ since: tenants.demoSince, numbers: tenants.demoSmsNumbers }).from(tenants).where(eq(tenants.id, tenantId)));
  return t?.since ? t.numbers : null;
}

/** For anything that reaches the outside world for real, such as a tax invoice sent to KRA. */
export async function assertNotDemo(db: DatabaseService, tenantId: string, what: string): Promise<void> {
  if (await demoNumbers(db, tenantId)) throw badRequest('DEMO_ISP', `This is a demo ISP, so ${what}.`);
}
