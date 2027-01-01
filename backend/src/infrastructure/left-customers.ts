import { sql, type SQL } from 'drizzle-orm';

/** A customer who stopped paying is counted as gone after this long without service. */
export const LAPSED_DAYS = 30;

/**
 * Whether a customer has left: deleted, package cancelled, or without service for over a month.
 * A paused customer, or one who lapsed last week, has not. `c` and `s` are the aliases of
 * customers and (left joined) subscriptions in the query.
 */
export function hasLeft(c = 'c', s = 's'): SQL {
  // security-check: table names written in our own code
  const cu = sql.raw(c);
  const su = sql.raw(s); // security-check: as above, and a fixed number of days
  return sql`(${cu}.deleted_at is not null or coalesce(${su}.status = 'cancelled', false) or coalesce(${su}.status in ('expired', 'suspended') and ${su}.expires_at < now() - make_interval(days => ${sql.raw(String(LAPSED_DAYS))}), false))`;
}

export function leftReason(c = 'c', s = 's'): SQL {
  // security-check: table names written in our own code
  return sql`(case when ${sql.raw(c)}.deleted_at is not null then 'deleted' when ${sql.raw(s)}.status = 'cancelled' then 'cancelled' else 'lapsed' end)`;
}

/** Since when: the day they were deleted or cancelled, or the day their paid time ended. */
export function leftSince(c = 'c', s = 's'): SQL {
  // security-check: table names written in our own code
  return sql`(case when ${sql.raw(c)}.deleted_at is not null then ${sql.raw(c)}.deleted_at when ${sql.raw(s)}.status = 'cancelled' then ${sql.raw(s)}.updated_at else ${sql.raw(s)}.expires_at end)`;
}
