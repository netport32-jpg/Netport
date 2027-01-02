import { sql, type SQL } from 'drizzle-orm';

/**
 * True when nothing stops this row from being erased. Every job that removes or empties records for
 * good asks this. Pass the row's ISP and, when it is about one customer, that customer.
 * With `any`, a hold on one customer also protects the row (things that go with the whole ISP).
 */
export function notHeld(tenantId: SQL, customerId: SQL | 'any' | null): SQL {
  const who = customerId === 'any' ? sql`` : customerId ? sql` and (h.customer_id is null or h.customer_id = ${customerId})` : sql` and h.customer_id is null`;
  return sql`not exists (select 1 from legal_holds h where h.released_at is null and h.tenant_id = ${tenantId}${who})`;
}
