import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { customers, subscriptions, type CustomerStatus } from '../database/schema';
import { unprocessable } from '../common/errors';

/**
 * Customer segments shared by broadcasts, feedback requests, campaigns and vouchers:
 *  - all       = not deleted
 *  - active    = subscription active and expiresAt > now
 *  - expiring  = active and expiresAt within 7 days
 *  - suspended = customer.status in (suspended, expired)
 *  - new       = customer created within 30 days
 * `segmentWhere` (SQL) and `segmentsOf` (in-memory) must stay equivalent.
 */
export const CUSTOMER_SEGMENTS = ['all', 'active', 'expiring', 'suspended', 'new'] as const;
export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];

export const EXPIRING_WINDOW_DAYS = 7;
export const NEW_CUSTOMER_DAYS = 30;
const DAY = 86_400_000;

function liveSubscription(extra?: SQL): SQL {
  return sql`exists (select 1 from ${subscriptions} where ${subscriptions.customerId} = ${customers.id} and ${subscriptions.status} = 'active' and ${subscriptions.expiresAt} > now()${extra ? sql` and ${extra}` : sql``})`;
}

/** Condition on `customers` (the query must select from the un-aliased customers table). */
export function segmentWhere(segment: CustomerSegment): SQL {
  const notDeleted = isNull(customers.deletedAt);
  switch (segment) {
    case 'active':
      return and(notDeleted, liveSubscription())!;
    case 'expiring':
      return and(notDeleted, liveSubscription(sql`${subscriptions.expiresAt} <= now() + make_interval(days => ${EXPIRING_WINDOW_DAYS})`))!;
    case 'suspended':
      return and(notDeleted, inArray(customers.status, ['suspended', 'expired']))!;
    case 'new':
      return and(notDeleted, sql`${customers.createdAt} > now() - make_interval(days => ${NEW_CUSTOMER_DAYS})`)!;
    default:
      return notDeleted;
  }
}

export interface CustomerFacts {
  id: string;
  status: CustomerStatus;
  phone: string;
  createdAt: Date;
  planId: string | null;
  subscriptionStatus: string | null;
  expiresAt: Date | null;
  segments: Set<CustomerSegment>;
}

export function segmentsOf(
  f: { status: CustomerStatus; createdAt: Date; subscriptionStatus: string | null; expiresAt: Date | null },
  now = new Date(),
): Set<CustomerSegment> {
  const out = new Set<CustomerSegment>(['all']);
  const live = f.subscriptionStatus === 'active' && !!f.expiresAt && f.expiresAt > now;
  if (live) out.add('active');
  if (live && f.expiresAt!.getTime() - now.getTime() <= EXPIRING_WINDOW_DAYS * DAY) out.add('expiring');
  if (f.status === 'suspended' || f.status === 'expired') out.add('suspended');
  if (now.getTime() - f.createdAt.getTime() < NEW_CUSTOMER_DAYS * DAY) out.add('new');
  return out;
}

/** Facts needed for audience matching of one (non-deleted) customer. */
export async function loadCustomerFacts(tx: Tx, customerId: string): Promise<CustomerFacts | null> {
  const [row] = await tx
    .select({
      id: customers.id,
      status: customers.status,
      phone: customers.phone,
      createdAt: customers.createdAt,
      planId: subscriptions.planId,
      subscriptionStatus: subscriptions.status,
      expiresAt: subscriptions.expiresAt,
    })
    .from(customers)
    .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
    .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));
  if (!row) return null;
  return { ...row, segments: segmentsOf(row) };
}

/**
 * Recipients of a segment; refuses (rather than silently truncating) when the segment exceeds `cap`.
 * `consentedOnly` keeps customers who opted in to promotional messages (§7.4).
 */
export async function segmentRecipients(
  tx: Tx,
  segment: CustomerSegment,
  cap: number,
  opts: { consentedOnly?: boolean } = {},
): Promise<{ id: string; phone: string }[]> {
  const where = and(segmentWhere(segment), opts.consentedOnly ? eq(customers.marketingConsent, true) : undefined)!;
  const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(customers).where(where);
  if (total > cap) {
    throw unprocessable('SEGMENT_TOO_LARGE', `This segment has ${total} customers; the limit is ${cap}`, { total, cap });
  }
  return tx.select({ id: customers.id, phone: customers.phone }).from(customers).where(where);
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** ILIKE pattern with user input escaped. */
export function likePattern(s: string): string {
  return `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
