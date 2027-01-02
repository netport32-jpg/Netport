import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { auditLogs, bulkChangeItems, campaigns, connectionRequests, customers, houseMoves, messageDeliveryLogs, plans, referrals, subscriptions, vouchers } from '../database/schema';
import { conflict, notFound } from '../common/errors';
import { notHeld } from '../common/legal-hold';

export type RecycleKind = 'customer' | 'plan' | 'voucher' | 'campaign';

/** A deleted customer can be brought back for this long; then their personal data is erased. */
export const CUSTOMER_RESTORE_DAYS = 30;
/** Packages, promo codes and campaigns hold no personal data: listed for this long, restorable any time. */
const OTHER_LIST_DAYS = 90;
const DAY = 86_400_000;
const DELETED_TAG = /#deleted-[0-9a-f]{8}$/;

export interface DeletedItem {
  kind: RecycleKind;
  id: string;
  name: string;
  detail: string | null;
  deletedAt: string;
  deletedBy: string | null;
  /** Customers only: after this the personal data is erased and restore is no longer possible. */
  restorableUntil: string | null;
}

/** "Recently deleted": lists what staff deleted, puts it back, and erases customers after 30 days. */
@Injectable()
export class RecycleService {
  private readonly logger = new Logger(RecycleService.name);

  constructor(private readonly db: DatabaseService) {}

  async list(tenantId: string): Promise<DeletedItem[]> {
    const now = Date.now();
    const custSince = new Date(now - CUSTOMER_RESTORE_DAYS * DAY);
    const otherSince = new Date(now - OTHER_LIST_DAYS * DAY);
    return this.db.withTenant(tenantId, async (tx) => {
      const [cs, ps, vs, ms] = await Promise.all([
        tx
          .select({ id: customers.id, name: customers.fullName, account: customers.accountNumber, phone: customers.phone, deletedAt: customers.deletedAt })
          .from(customers)
          .where(and(isNotNull(customers.deletedAt), gte(customers.deletedAt, custSince), isNull(customers.erasedAt)))
          .orderBy(desc(customers.deletedAt))
          .limit(500),
        tx
          .select({ id: plans.id, name: plans.name, deletedAt: plans.deletedAt })
          .from(plans)
          .where(and(isNotNull(plans.deletedAt), gte(plans.deletedAt, otherSince)))
          .orderBy(desc(plans.deletedAt))
          .limit(200),
        tx
          .select({ id: vouchers.id, name: vouchers.code, deletedAt: vouchers.deletedAt })
          .from(vouchers)
          .where(and(isNotNull(vouchers.deletedAt), gte(vouchers.deletedAt, otherSince)))
          .orderBy(desc(vouchers.deletedAt))
          .limit(200),
        tx
          .select({ id: campaigns.id, name: campaigns.title, deletedAt: campaigns.deletedAt })
          .from(campaigns)
          .where(and(isNotNull(campaigns.deletedAt), gte(campaigns.deletedAt, otherSince)))
          .orderBy(desc(campaigns.deletedAt))
          .limit(200),
      ]);
      const ids = [...cs, ...ps, ...vs, ...ms].map((r) => r.id);
      const who = new Map<string, string>();
      if (ids.length) {
        const logs = await tx
          .select({ targetId: auditLogs.targetId, actorName: auditLogs.actorName })
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.tenantId, tenantId),
              inArray(auditLogs.action, ['customer.delete', 'plan.delete', 'voucher.delete', 'campaign.delete']),
              inArray(auditLogs.targetId, ids),
            ),
          )
          .orderBy(desc(auditLogs.createdAt));
        for (const l of logs) if (l.targetId && !who.has(l.targetId)) who.set(l.targetId, l.actorName);
      }
      const item = (kind: RecycleKind, r: { id: string; name: string; deletedAt: Date | null }, detail: string | null, until: Date | null): DeletedItem => ({
        kind,
        id: r.id,
        name: r.name,
        detail,
        deletedAt: r.deletedAt!.toISOString(),
        deletedBy: who.get(r.id) ?? null,
        restorableUntil: until?.toISOString() ?? null,
      });
      return [
        ...cs.map((c) =>
          item('customer', c, `${c.account} · ${c.phone.replace(DELETED_TAG, '')}`, new Date(c.deletedAt!.getTime() + CUSTOMER_RESTORE_DAYS * DAY)),
        ),
        ...ps.map((p) => item('plan', p, null, null)),
        ...vs.map((v) => item('voucher', v, null, null)),
        ...ms.map((m) => item('campaign', m, null, null)),
      ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    });
  }

  /** Puts one item back. Restored things come back switched off: nobody is reconnected or charged by surprise. */
  async restore(tenantId: string, kind: RecycleKind, id: string): Promise<{ restored: true; note: string }> {
    return this.db.withTenant(tenantId, async (tx) => {
      if (kind === 'customer') {
        const [c] = await tx.select().from(customers).where(eq(customers.id, id)).for('update');
        if (!c || !c.deletedAt) throw notFound('Deleted customer', 'NOT_DELETED');
        if (c.erasedAt || c.deletedAt.getTime() < Date.now() - CUSTOMER_RESTORE_DAYS * DAY) {
          throw conflict('RESTORE_EXPIRED', `Customers can be restored for ${CUSTOMER_RESTORE_DAYS} days after deletion; this one's details were erased.`);
        }
        const phone = c.phone.replace(DELETED_TAG, '');
        const email = c.email ? c.email.replace(DELETED_TAG, '') : null;
        const [clash] = await tx
          .select({ account: customers.accountNumber })
          .from(customers)
          .where(and(ne(customers.id, id), isNull(customers.deletedAt), email ? sql`(${customers.phone} = ${phone} or lower(${customers.email}) = lower(${email}))` : eq(customers.phone, phone)))
          .limit(1);
        if (clash) throw conflict('RESTORE_CLASH', `Customer ${clash.account} now uses this phone number or email. Change theirs first, then restore.`);
        await tx.update(customers).set({ deletedAt: null, phone, email, status: 'suspended' }).where(eq(customers.id, id));
        // The package comes back as lapsed: paying restarts it, and nothing reconnects before that.
        await tx.update(subscriptions).set({ status: 'expired' }).where(and(eq(subscriptions.customerId, id), eq(subscriptions.status, 'cancelled')));
        return { restored: true, note: 'The customer is back, without service. Their next payment (or a manual renewal) reconnects them.' };
      }
      if (kind === 'plan') {
        const [p] = await tx.update(plans).set({ deletedAt: null, isActive: false }).where(and(eq(plans.id, id), isNotNull(plans.deletedAt))).returning({ id: plans.id });
        if (!p) throw notFound('Deleted package', 'NOT_DELETED');
        return { restored: true, note: 'The package is back but hidden. Switch it on under Packages when you want customers to see it.' };
      }
      if (kind === 'voucher') {
        const [v] = await tx.update(vouchers).set({ deletedAt: null, isActive: false }).where(and(eq(vouchers.id, id), isNotNull(vouchers.deletedAt))).returning({ id: vouchers.id });
        if (!v) throw notFound('Deleted promo code', 'NOT_DELETED');
        return { restored: true, note: 'The promo code is back but switched off. Turn it on under Promo codes.' };
      }
      const [m] = await tx.update(campaigns).set({ deletedAt: null, isPaused: true }).where(and(eq(campaigns.id, id), isNotNull(campaigns.deletedAt))).returning({ id: campaigns.id });
      if (!m) throw notFound('Deleted campaign', 'NOT_DELETED');
      return { restored: true, note: 'The campaign is back, paused. Resume it under Campaigns.' };
    });
  }

  /**
   * Daily: customers deleted more than 30 days ago lose their personal data. The row (and its
   * payments, invoices and tickets) stays, because the ISP must keep financial records.
   */
  async eraseExpired(): Promise<number> {
    const cutoff = new Date(Date.now() - CUSTOMER_RESTORE_DAYS * DAY);
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ id: customers.id, tenantId: customers.tenantId })
        .from(customers)
        .where(and(isNotNull(customers.deletedAt), lt(customers.deletedAt, cutoff), isNull(customers.erasedAt), notHeld(sql`${customers.tenantId}`, sql`${customers.id}`)))
        .limit(500),
    );
    let n = 0;
    for (const r of rows) {
      await this.db.withTenant(r.tenantId, async (tx) => {
        // What they wrote when they asked to be connected goes too, also from the invite they used.
        const asked = await tx.delete(connectionRequests).where(eq(connectionRequests.customerId, r.id)).returning({ referralId: connectionRequests.referralId });
        const invites = asked.flatMap((a) => a.referralId ?? []);
        if (invites.length) await tx.update(referrals).set({ refereeName: null, refereeEmail: null, refereePhone: null }).where(inArray(referrals.id, invites));
        await tx.delete(houseMoves).where(eq(houseMoves.customerId, r.id));
        await tx.update(bulkChangeItems).set({ before: {}, after: {} }).where(eq(bulkChangeItems.customerId, r.id));
        await tx.update(messageDeliveryLogs).set({ bodyEnc: null }).where(and(eq(messageDeliveryLogs.customerId, r.id), isNotNull(messageDeliveryLogs.bodyEnc)));
        // The provider's messages about their payments: amount, code and time stay, name and phone go.
        // Their payments lose them in PaymentDecisionsService.erasePayers.
        await tx.execute(sql`
          update mpesa_callbacks cb set payload = (case when cb.payload #> '{Body,stkCallback,CallbackMetadata,Item}' is null then cb.payload
              else jsonb_set(cb.payload, '{Body,stkCallback,CallbackMetadata,Item}', (select coalesce(jsonb_agg(i), '[]'::jsonb)
                from jsonb_array_elements(cb.payload #> '{Body,stkCallback,CallbackMetadata,Item}') i where i->>'Name' <> 'PhoneNumber')) end)
              - 'MSISDN' - 'FirstName' - 'MiddleName' - 'LastName'
          from payments p
          where p.customer_id = ${r.id} and cb.tenant_id = p.tenant_id
            and (cb.trans_id = p.provider_receipt or cb.checkout_request_id = p.checkout_request_id)`);
        await tx
          .update(customers)
          .set({
            fullName: 'Erased customer',
            phone: `erased-${r.id}`,
            email: null,
            address: null,
            latitude: null,
            longitude: null,
            locationAccuracyM: null,
            locationSource: null,
            avatarUrl: null,
            notes: null,
            kraPin: null,
            passwordHash: null,
            idType: null,
            idNumberEnc: null,
            idNumberLast4: null,
            customFields: {},
            tags: [],
            erasedAt: new Date(),
          })
          .where(eq(customers.id, r.id));
      });
      n++;
    }
    if (n) this.logger.log({ erased: n }, 'Erased deleted customers past the restore window');
    return n;
  }
}
