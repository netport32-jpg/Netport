import { and, eq, isNull, sql } from 'drizzle-orm';
import { normalizeKePhone } from '../common/zod.pipe';
import type { Tx } from '../database/database.service';
import { customers } from '../database/schema';

/** Whether this customer agreed to marketing and has not opted out. Someone we don't know did not agree. */
export async function agreedToMarketing(tx: Tx, tenantId: string, who: { customerId: string } | { phone: string } | { email: string }): Promise<boolean> {
  const match =
    'customerId' in who
      ? eq(customers.id, who.customerId)
      : 'phone' in who
        ? eq(customers.phone, normalizeKePhone(who.phone) ?? who.phone)
        : sql`lower(${customers.email}) = ${who.email.trim().toLowerCase()}`;
  const rows = await tx
    .select({ agreed: customers.marketingConsent })
    .from(customers)
    .where(and(eq(customers.tenantId, tenantId), match, isNull(customers.deletedAt)));
  // One address can belong to several customers: any "no" counts.
  return rows.length > 0 && rows.every((r) => r.agreed);
}
