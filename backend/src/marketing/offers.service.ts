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
import { claimOffers, forgetOldOffers, offeredToday, releaseOffer } from './offer-limit';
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

/** The offer in words, before a price is known: quoted against its own value, or "KES 200 off" would read "KES 0 off". */
const offerLabel = (rules: CampaignOfferRules, campaignId: string) => quoteOffer(rules.offerValue, rules, campaignId).label;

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
      return { ...q, label: offerLabel(rules, row.id), title: row.title, description: row.description, offerValue: rules.offerValue, offerType: rules.offerType };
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
   * Tells eligible customers who agreed to marketing, once per offer and at most one offer a day.
   * Call inside tenant context from the billing-cycle worker.
   */
  async notifyEligible(tenantId: string): Promise<number> {
    let sent = 0;
    await this.db.withTenant(tenantId, (tx) => forgetOldOffers(tx));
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
                eq(customers.marketingConsent, true),
                gt(customers.id, after),
                sql`not exists (select 1 from ${campaignEvents} e where e.campaign_id = ${camp.id} and e.customer_id = ${customers.id} and e.event = 'offer_notified')`,
                sql`not ${offeredToday(tenantId, customers.id)}`,
              ),
            )
            .orderBy(asc(customers.id))
            .limit(PAGE),
        );

        for (const r of recipients) {
          const audience = { status: r.status, subscriptionStatus: r.subscriptionStatus, expiresAt: r.expiresAt, inactiveSince: r.lastLoginAt ?? r.updatedAt };
          if (!matchesOfferAudience(camp.offerRules, audience)) continue;
          if (!(await this.claim(tenantId, camp.id, r.id))) continue;
          const told = await this.messaging
            .notifyCustomer({
              tenantId,
              customerId: r.id,
              type: 'promo',
              title: camp.title,
              body: `${camp.description.trim().replace(/[.!\s]+$/, '')} (${offerLabel(camp.offerRules, camp.id)}). Open the app to renew.`,
              href: '/app/subscription',
              dedupeKey: `offer:${camp.id}:${r.id}`,
              smsTo: r.phone,
            })
            .catch((err) => {
              // It may have gone out before the error, so the day stays taken.
              this.logger.error({ err, campaignId: camp.id, customerId: r.id }, 'Offer notify failed');
              return null;
            });
          if (told) sent++;
          else if (told === false) await this.db.withTenant(tenantId, (tx) => releaseOffer(tx, tenantId, r.id, camp.id));
        }
        if (recipients.length < PAGE) break;
        after = recipients[recipients.length - 1].id;
      }
    }
    return sent;
  }

  /** Books one offer message for this customer: once per campaign, one a day, also with two workers. */
  private claim(tenantId: string, campaignId: string, customerId: string): Promise<boolean> {
    return this.db.withTenant(tenantId, async (tx) => {
      if (!(await claimOffers(tx, tenantId, [customerId], { source: 'campaign', sourceId: campaignId })).size) return false;
      const rows = await tx.insert(campaignEvents).values({ tenantId, campaignId, customerId, event: 'offer_notified' }).onConflictDoNothing().returning({ id: campaignEvents.id });
      // Another worker told them about this same offer before today.
      if (!rows.length) await releaseOffer(tx, tenantId, customerId, campaignId);
      return rows.length > 0;
    });
  }
}
