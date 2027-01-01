import { and, eq, lt, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { campaignEvents, offerSends } from '../database/schema';
import { chunk } from './segments';

/**
 * At most one offer a day per customer, whoever sends it: a campaign, an automatic offer or a bulk
 * message. The unique row per customer and day (Kenya time) holds also when two sends meet.
 */
export const NAIROBI_DAY = sql`(now() at time zone 'Africa/Nairobi')::date`;
/** Start of today in Kenya. */
const TODAY = sql`(date_trunc('day', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi')`;
const BATCH = 1_000;
const KEEP_DAYS = 90;

/** True for customers (`column`) who were sent an offer today, also by a server still on the version before this table. */
export const offeredToday = (tenantId: string, column: unknown) =>
  sql`(${column} in (select o.customer_id from ${offerSends} o where o.tenant_id = ${tenantId} and o.day = ${NAIROBI_DAY})
    or ${column} in (select e.customer_id from ${campaignEvents} e where e.tenant_id = ${tenantId} and e.customer_id is not null and e.event = 'offer_notified' and e.created_at >= ${TODAY}))`;

/** Takes today's offer for these customers. Returns the ones who had not had one; the rest must be left out. */
export async function claimOffers(tx: Tx, tenantId: string, customerIds: string[], from: { source: 'campaign' | 'broadcast'; sourceId: string }): Promise<Set<string>> {
  const won = new Set<string>();
  // Always in the same order, so two sends to the same people wait for each other and never block for good.
  for (const part of chunk([...new Set(customerIds)].sort(), BATCH)) {
    const rows = await tx
      .insert(offerSends)
      .values(part.map((customerId) => ({ tenantId, customerId, day: sql`${NAIROBI_DAY}`, ...from })))
      .onConflictDoNothing()
      .returning({ customerId: offerSends.customerId });
    for (const r of rows) won.add(r.customerId);
  }
  return won;
}

/** Nothing was sent after all: the customer may still get another offer today. */
export async function releaseOffer(tx: Tx, tenantId: string, customerId: string, sourceId: string): Promise<void> {
  await tx
    .delete(offerSends)
    .where(and(eq(offerSends.tenantId, tenantId), eq(offerSends.customerId, customerId), eq(offerSends.sourceId, sourceId), sql`${offerSends.day} = ${NAIROBI_DAY}`));
}

/** Only today matters for the limit; old rows are kept a while to answer questions. */
export async function forgetOldOffers(tx: Tx): Promise<void> {
  await tx.delete(offerSends).where(lt(offerSends.day, sql`${NAIROBI_DAY} - ${KEEP_DAYS}::int`));
}
