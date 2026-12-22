import { Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  campaignEvents,
  campaigns,
  customers,
  subscriptions,
  type CampaignOfferRules,
} from '../database/schema';
import { MessagingService } from '../messaging/messaging.service';
import {
  isValidOfferRules,
  matchesOfferAudience,
  mergeOfferWithVoucher,
  quoteOffer,
  type OfferQuote,
} from './offer-rules';

export type EligibleOffer = OfferQuote & { title: string; description: string };

/**
 * Evaluates conditional campaign offers for a customer (pay sheet + daily notify job).
 * Idempotent notify via unique (tenant, campaign, customer) on offer_notified events.
 */
/** Customers read at a time; every page is read, however many customers the ISP has. */
const PAGE = 1_000;

@Injectable()
export class OffersService {
  private readonly logger = new Logger(OffersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
  ) {}

  /** Best live offer for this customer (newest campaign wins). */
  async findEligible(tx: Tx, tenantId: string, customerId: string): Promise<EligibleOffer | null> {
    const [c] = await tx
      .select({
        status: customers.status,
        updatedAt: customers.updatedAt,
        lastLoginAt: customers.lastLoginAt,
        subscriptionStatus: subscriptions.status,
        expiresAt: subscriptions.expiresAt,
      })
      .from(customers)
      .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
      .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));
    if (!c) return null;

    const rows = await tx
      .select()
      .from(campaigns)
      .where(
        and(
          eq(campaigns.tenantId, tenantId),
          isNull(campaigns.deletedAt),
          eq(campaigns.isPaused, false),
          sql`${campaigns.offerRules} is not null`,
          sql`${campaigns.startsAt} <= now()`,
          sql`${campaigns.endsAt} >= now()`,
        ),
      )
      .orderBy(desc(campaigns.startsAt))
      .limit(20);

    const ctx = {
      status: c.status,
      subscriptionStatus: c.subscriptionStatus,
      expiresAt: c.expiresAt,
      inactiveSince: c.lastLoginAt ?? c.updatedAt,
    };

    for (const row of rows) {
      const rules = row.offerRules;
      if (!isValidOfferRules(rules)) continue;
      if (!matchesOfferAudience(rules, ctx)) continue;
      const q = quoteOffer(0, rules, row.id); // discount recalculated with subtotal by caller
      return { ...q, title: row.title, description: row.description, offerValue: rules.offerValue, offerType: rules.offerType };
    }
    return null;
  }

  /** Quote money/extra-days against a plan subtotal + optional voucher. */
  applyToSubtotal(subtotal: number, voucherDiscount: number, offer: EligibleOffer | null) {
    if (!offer) return { discount: voucherDiscount, extraDays: 0, offer: null as EligibleOffer | null, applyOfferMoney: false };
    const quoted = quoteOffer(subtotal, {
      audience: 'active',
      offerType: offer.offerType,
      offerValue: offer.offerValue,
      stackWithVoucher: offer.stackWithVoucher,
      requirePayBeforeDue: offer.requirePayBeforeDue,
    } satisfies CampaignOfferRules, offer.campaignId);
    const merged = mergeOfferWithVoucher(subtotal, voucherDiscount, quoted);
    return {
      discount: merged.discount,
      extraDays: merged.extraDays,
      offer: merged.applyOfferMoney || quoted.extraDays > 0 ? { ...offer, ...quoted, discount: quoted.discount } : null,
      applyOfferMoney: merged.applyOfferMoney,
    };
  }

  /** Record offer_applied once payment settles an invoice that carried the campaign. */
  async markApplied(tx: Tx, tenantId: string, campaignId: string, customerId: string, paymentId?: string | null) {
    const [seen] = await tx
      .select({ id: campaignEvents.id })
      .from(campaignEvents)
      .where(
        and(
          eq(campaignEvents.campaignId, campaignId),
          eq(campaignEvents.customerId, customerId),
          eq(campaignEvents.event, 'offer_applied'),
        ),
      )
      .limit(1);
    if (seen) return;
    await tx.insert(campaignEvents).values({
      tenantId,
      campaignId,
      customerId,
      event: 'offer_applied',
      paymentId: paymentId ?? null,
      revenue: 0,
    });
  }

  /**
   * Daily: notify eligible customers once per offer campaign (idempotent).
   * Call inside tenant context from the billing-cycle worker.
   */
  async notifyEligible(tenantId: string): Promise<number> {
    let sent = 0;
    const live = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(campaigns)
        .where(
          and(
            isNull(campaigns.deletedAt),
            eq(campaigns.isPaused, false),
            sql`${campaigns.offerRules} is not null`,
            sql`${campaigns.startsAt} <= now()`,
            sql`${campaigns.endsAt} >= now()`,
          ),
        )
        .limit(20),
    );

    for (const camp of live) {
      if (!isValidOfferRules(camp.offerRules)) continue;
      for (let after = '00000000-0000-0000-0000-000000000000'; ; ) {
      const recipients = await this.db.withTenant(tenantId, (tx) =>
        tx
          .select({
            id: customers.id,
            phone: customers.phone,
            fullName: customers.fullName,
            status: customers.status,
            updatedAt: customers.updatedAt,
            lastLoginAt: customers.lastLoginAt,
            subscriptionStatus: subscriptions.status,
            expiresAt: subscriptions.expiresAt,
          })
          .from(customers)
          .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
          .where(
            and(
              isNull(customers.deletedAt),
              gt(customers.id, after),
              sql`not exists (select 1 from ${campaignEvents} e where e.campaign_id = ${camp.id} and e.customer_id = ${customers.id} and e.event = 'offer_notified')`,
            ),
          )
          .orderBy(asc(customers.id))
          .limit(PAGE),
      );

      for (const r of recipients) {
        if (
          !matchesOfferAudience(camp.offerRules, {
            status: r.status,
            subscriptionStatus: r.subscriptionStatus,
            expiresAt: r.expiresAt,
            inactiveSince: r.lastLoginAt ?? r.updatedAt,
          })
        ) {
          continue;
        }
        const q = quoteOffer(0, camp.offerRules, camp.id);
        const claimed = await this.db.withTenant(tenantId, async (tx) => {
          const [seen] = await tx
            .select({ id: campaignEvents.id })
            .from(campaignEvents)
            .where(
              and(
                eq(campaignEvents.campaignId, camp.id),
                eq(campaignEvents.customerId, r.id),
                eq(campaignEvents.event, 'offer_notified'),
              ),
            )
            .limit(1);
          if (seen) return false;
          await tx.insert(campaignEvents).values({
            tenantId,
            campaignId: camp.id,
            customerId: r.id,
            event: 'offer_notified',
          });
          return true;
        });
        if (!claimed) continue;

        const body = `${camp.title}: ${camp.description} (${q.label}). Open the app to renew.`;
        await this.messaging
          .notifyCustomer({
            tenantId,
            customerId: r.id,
            type: 'promo',
            title: camp.title,
            body,
            href: '/app/subscription',
            dedupeKey: `offer:${camp.id}:${r.id}`,
            smsTo: r.phone,
          })
          .catch((err) => this.logger.error({ err, campaignId: camp.id, customerId: r.id }, 'Offer notify failed'));
        sent++;
      }
      if (recipients.length < PAGE) break;
      after = recipients[recipients.length - 1].id;
      }
    }
    return sent;
  }
}
