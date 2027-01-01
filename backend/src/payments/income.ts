import { sql, type SQL } from 'drizzle-orm';

/**
 * What counts as income from customers, in one place, for every report and for NetPort's own bill:
 * payments that were credited, once each, less what was refunded. A repeat is the same money as
 * another payment, account credit and vouchers were paid for before, and a held or unmatched
 * payment belongs to nobody yet. `p` is the alias of the payments table in the query.
 */
export function isIncome(p = 'p'): SQL {
  const t = sql.raw(p); // security-check: a table name written in our own code
  // Repeats recorded before the 'duplicate' status existed are marked in `raw`.
  return sql`(${t}.status = 'success' and ${t}.provider not in ('credit', 'voucher') and not coalesce(${t}.raw ? 'duplicateOf', false))`;
}

/** The customer who has a payment's money now: staff may have moved it. */
export function paymentHolder(p = 'p'): SQL {
  const t = sql.raw(p); // security-check: a table name written in our own code
  return sql`coalesce((select d.to_customer_id from payment_decisions d where d.payment_id = ${t}.id and d.kind = 'moved' order by d.created_at desc limit 1), ${t}.customer_id)`;
}

/** Payments whose money this customer has now. Written so that the customer index still helps. */
export function heldBy(customerId: string, p = 'p'): SQL {
  const t = sql.raw(p); // security-check: a table name written in our own code
  return sql`((${t}.customer_id = ${customerId} or ${t}.id in (select d.payment_id from payment_decisions d where d.to_customer_id = ${customerId} and d.kind = 'moved')) and ${paymentHolder(p)} = ${customerId})`;
}

/** Shillings of one income payment, after part refunds. */
export function incomeAmount(p = 'p'): SQL {
  const t = sql.raw(p); // security-check: a table name written in our own code
  return sql`(coalesce(${t}.amount_received, ${t}.amount) - coalesce((select sum(rr.amount) from reversal_requests rr where rr.payment_id = ${t}.id and rr.status in ('approved', 'completed')), 0))`;
}
