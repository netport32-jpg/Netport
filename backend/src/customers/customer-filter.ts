import { eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import { customers, subscriptions, type BulkWho } from '../database/schema';

export type CustomerFilter = NonNullable<BulkWho['filter']>;

/** The conditions behind the customers list and behind "everyone these filters find": one place, so both show the same people. */
export function customerConds(q: CustomerFilter): SQL[] {
  const conds: SQL[] = [isNull(customers.deletedAt)];
  if (q.status) conds.push(eq(customers.status, q.status));
  if (q.planId) conds.push(eq(subscriptions.planId, q.planId));
  if (q.area) conds.push(sql`lower(btrim(${customers.area})) = lower(btrim(${q.area}))`);
  if (q.expiry === 'ended') conds.push(sql`(${subscriptions.expiresAt} is null or ${subscriptions.expiresAt} <= now())`);
  if (q.expiry === 'week') conds.push(sql`${subscriptions.expiresAt} > now() and ${subscriptions.expiresAt} <= now() + interval '7 days'`);
  if (q.expiry === 'later') conds.push(sql`${subscriptions.expiresAt} > now() + interval '7 days'`);
  if (q.search) {
    const s = `%${q.search.trim()}%`;
    conds.push(
      or(
        ilike(customers.fullName, s),
        ilike(customers.accountNumber, s),
        ilike(customers.phone, s),
        ilike(customers.email, s),
        // "Customer 3381 from the old system" (§25.3) and the ISP's own fields (§25.2).
        ilike(customers.externalRef, s),
        sql`exists (select 1 from jsonb_each_text(${customers.customFields}) f where f.value ilike ${s})`,
      )!,
    );
  }
  return conds;
}
