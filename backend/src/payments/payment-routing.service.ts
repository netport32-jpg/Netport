import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { customers, type PaymentRouteSource } from '../database/schema/billing';
import { nasDevices, sites } from '../database/schema/network';
import { tenantCollectionAccounts } from '../database/schema/tenancy';
import { notFound, unprocessable } from '../common/errors';

export type CollectionAccountRow = typeof tenantCollectionAccounts.$inferSelect;

export interface PaymentRoute {
  account: CollectionAccountRow | null;
  source: PaymentRouteSource | null;
  /** Sends M-Pesa prompts: `account`, or the ISP's Paystack account when that one cannot. */
  prompt: CollectionAccountRow | null;
  /** Paybill or Till to pay to by hand: `account`, or the ISP's own when that one is Paystack. */
  manual: CollectionAccountRow | null;
  /** Router the payment is attributed to (explicit, or the customer's service router). */
  nasId: string | null;
}

/** The account an STK prompt is sent from, or the reason none can be (no account / prompts off). */
export function stkAccountOf(route: PaymentRoute): CollectionAccountRow {
  if (route.prompt) return route.prompt;
  const account = route.account;
  if (!account) throw unprocessable('COLLECTION_NOT_CONFIGURED', 'This ISP has not configured an M-Pesa collection account yet');
  throw unprocessable('STK_DISABLED', 'M-Pesa prompts are not enabled. Pay using the Paybill/Till instructions.', { collectionMode: account.collectionMode });
}

const canPrompt = (a: CollectionAccountRow) => a.collectionMode === 'stk_live';
const hasNumber = (a: CollectionAccountRow) => a.type !== 'paystack';

/**
 * Which ISP-owned account a payment goes to (MASTER_PLAN §4.7). First active match wins:
 *   customer override → router → router's site → tenant default.
 * The ISP's default may be a Paybill without prompts next to a Paystack account with them, or the
 * other way round: customers get both. An account set for a router, site or customer stands alone.
 * Money never leaves the ISP's own accounts; this only chooses among them. All reads run in the
 * caller's tenant-scoped transaction, so a pointer can only ever resolve to the same tenant.
 */
@Injectable()
export class PaymentRoutingService {
  async resolve(tx: Tx, tenantId: string, input: { customerId?: string | null; nasId?: string | null }): Promise<PaymentRoute> {
    const customerId = input.customerId ?? null;
    const explicitNas = input.nasId ?? null;
    // One round trip: the router (explicit, else the customer's service router, same rule as the
    // payments_attribute_nas trigger) and the three routing pointers.
    const { rows } = await tx.execute(sql`
      with r as (
        select coalesce(${explicitNas}::uuid, case when ${customerId}::uuid is null then null else customer_service_nas(${customerId}::uuid) end) as nas_id
      )
      select
        (select ${customers.collectionAccountId} from ${customers} where ${customers.id} = ${customerId}::uuid) as customer,
        n.id as nas_id,
        n.collection_account_id as router,
        s.collection_account_id as site
      from r
      left join ${nasDevices} n on n.id = r.nas_id
      left join ${sites} s on s.id = n.site_id`);
    const p = rows[0] as { customer: string | null; nas_id: string | null; router: string | null; site: string | null };
    if (explicitNas && !p.nas_id) throw notFound('Router', 'NAS_NOT_FOUND');
    const nasId = p.nas_id;

    // A tenant has a handful of accounts: one indexed read, choose in memory.
    const active = await tx
      .select()
      .from(tenantCollectionAccounts)
      .where(and(eq(tenantCollectionAccounts.tenantId, tenantId), eq(tenantCollectionAccounts.isActive, true)))
      .orderBy(desc(tenantCollectionAccounts.isDefault), asc(tenantCollectionAccounts.createdAt));
    const byId = new Map(active.map((a) => [a.id, a]));

    const chain: [PaymentRouteSource, string | null][] = [
      ['customer', p.customer],
      ['router', p.router],
      ['site', p.site],
    ];
    for (const [source, id] of chain) {
      const account = id ? byId.get(id) : undefined;
      if (account) return { account, source, nasId, prompt: canPrompt(account) ? account : null, manual: hasNumber(account) ? account : null };
    }
    const account = active[0] ?? null;
    if (!account) return { account, source: null, nasId, prompt: null, manual: null };
    const others = active.length > 1 && !(canPrompt(account) && hasNumber(account)) ? await this.assigned(tx, tenantId) : new Set<string>();
    const spare = active.filter((a) => a.id !== account.id && !others.has(a.id));
    return {
      account,
      source: 'default',
      nasId,
      prompt: canPrompt(account) ? account : (spare.find((a) => a.type === 'paystack' && canPrompt(a)) ?? null),
      manual: hasNumber(account) ? account : (spare.find(hasNumber) ?? null),
    };
  }

  /** Accounts kept for a router or a site: not for everyone. */
  async assigned(tx: Tx, tenantId: string): Promise<Set<string>> {
    const routers = await tx.select({ id: nasDevices.collectionAccountId }).from(nasDevices).where(and(eq(nasDevices.tenantId, tenantId), isNotNull(nasDevices.collectionAccountId)));
    const places = await tx.select({ id: sites.collectionAccountId }).from(sites).where(and(eq(sites.tenantId, tenantId), isNotNull(sites.collectionAccountId)));
    return new Set([...routers, ...places].map((r) => r.id!));
  }
}
