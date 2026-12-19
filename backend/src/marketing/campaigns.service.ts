import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { campaignEvents, campaigns, customers, plans, vouchers, type CampaignOfferRules } from '../database/schema';
import { badRequest, notFound } from '../common/errors';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { listOf, offsetOf, paged, type PageQuery } from '../common/pagination';
import { PaymentHooks } from '../payments/payment-hooks';
import { loadCustomerFacts, type CustomerFacts } from './segments';
import { isValidOfferRules } from './offer-rules';
import { percentRate, toCampaignDto, toPublicCampaignDto, type CampaignRow, type CampaignStatus } from './marketing.dto';

type CampaignAudience = CampaignRow['audience'];
type CampaignSegment = NonNullable<CampaignRow['audienceSegment']>;
export type CampaignEventType = 'impression' | 'click' | 'dismiss';

export interface CampaignInput {
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref?: string;
  bannerUrl?: string | null;
  accentColor?: string;
  audience?: CampaignAudience;
  audiencePlanIds?: string[];
  audienceSegment?: CampaignSegment | null;
  audienceUserIds?: string[];
  channels?: string[];
  linkedVoucherId?: string | null;
  offerRules?: CampaignOfferRules | null;
  startsAt: string;
  endsAt: string;
}

const CONVERSION_WINDOW_DAYS = 7;

const statusSql = sql<CampaignStatus>`case when ${campaigns.isPaused} then 'paused' when ${campaigns.endsAt} < now() then 'ended' when ${campaigns.startsAt} > now() then 'scheduled' else 'active' end`;

/** Running, not paused, not deleted. */
const liveSql = and(
  isNull(campaigns.deletedAt),
  eq(campaigns.isPaused, false),
  lte(campaigns.startsAt, sql`now()`),
  gte(campaigns.endsAt, sql`now()`),
)!;

function audienceSql(f: CustomerFacts): SQL {
  const segments = [...f.segments].filter((s): s is CampaignSegment => s !== 'all');
  return or(
    eq(campaigns.audience, 'all'),
    f.planId ? and(eq(campaigns.audience, 'plan'), sql`${campaigns.audiencePlanIds} @> ${JSON.stringify([f.planId])}::jsonb`) : undefined,
    and(eq(campaigns.audience, 'users'), sql`${campaigns.audienceCustomerIds} @> ${JSON.stringify([f.id])}::jsonb`),
    segments.length ? and(eq(campaigns.audience, 'segment'), inArray(campaigns.audienceSegment, segments)) : undefined,
  )!;
}

@Injectable()
export class CampaignsService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly hooks: PaymentHooks,
  ) {}

  /** Last-touch attribution: a payment within 7 days of a click converts the most recently clicked campaign. */
  onModuleInit() {
    this.hooks.onCredited('campaign-conversion', async (tx, payment) => {
      if (!payment.customerId || !payment.amountReceived) return;
      const [done] = await tx
        .select({ id: campaignEvents.id })
        .from(campaignEvents)
        .where(and(eq(campaignEvents.paymentId, payment.id), eq(campaignEvents.event, 'conversion')))
        .limit(1);
      if (done) return;
      const [click] = await tx
        .select({ campaignId: campaignEvents.campaignId })
        .from(campaignEvents)
        .where(
          and(
            eq(campaignEvents.customerId, payment.customerId),
            eq(campaignEvents.event, 'click'),
            gte(campaignEvents.createdAt, sql`now() - make_interval(days => ${CONVERSION_WINDOW_DAYS})`),
          ),
        )
        .orderBy(desc(campaignEvents.createdAt))
        .limit(1);
      if (!click) return;
      await tx.insert(campaignEvents).values({
        tenantId: payment.tenantId,
        campaignId: click.campaignId,
        customerId: payment.customerId,
        event: 'conversion',
        paymentId: payment.id,
        revenue: payment.amountReceived,
      });
    });
  }

  private statsQuery(tx: Tx) {
    return tx
      .select({
        campaignId: campaignEvents.campaignId,
        impressions: sql<number>`count(*) filter (where ${campaignEvents.event} = 'impression')::int`.as('impressions'),
        clicks: sql<number>`count(*) filter (where ${campaignEvents.event} = 'click')::int`.as('clicks'),
        conversions: sql<number>`count(*) filter (where ${campaignEvents.event} = 'conversion')::int`.as('conversions'),
        revenue: sql<number>`coalesce(sum(${campaignEvents.revenue}) filter (where ${campaignEvents.event} = 'conversion'), 0)::int`.as('revenue'),
      })
      .from(campaignEvents)
      .groupBy(campaignEvents.campaignId)
      .as('stats');
  }

  list(q: PageQuery & { status?: CampaignStatus }) {
    const where = and(isNull(campaigns.deletedAt), q.status ? sql`${statusSql} = ${q.status}` : undefined);
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(campaigns).where(where);
      const stats = this.statsQuery(tx);
      const rows = await tx
        .select({
          c: campaigns,
          impressions: stats.impressions,
          clicks: stats.clicks,
          conversions: stats.conversions,
          revenue: stats.revenue,
        })
        .from(campaigns)
        .leftJoin(stats, eq(stats.campaignId, campaigns.id))
        .where(where)
        .orderBy(desc(campaigns.startsAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) =>
          toCampaignDto(r.c, {
            impressions: r.impressions ?? 0,
            clicks: r.clicks ?? 0,
            conversions: r.conversions ?? 0,
            revenue: r.revenue ?? 0,
          }),
        ),
        total,
        q,
      );
    });
  }

  async create(s: StaffPrincipal, input: CampaignInput) {
    return this.db.tx(async (tx) => {
      const values = {
        tenantId: s.tenantId,
        title: input.title,
        description: input.description,
        ctaLabel: input.ctaLabel,
        ctaHref: input.ctaHref,
        bannerUrl: input.bannerUrl ?? null,
        accentColor: input.accentColor,
        audience: input.audience ?? 'all',
        audiencePlanIds: input.audiencePlanIds ?? [],
        audienceSegment: input.audienceSegment ?? null,
        audienceCustomerIds: input.audienceUserIds ?? [],
        channels: input.channels,
        linkedVoucherId: input.linkedVoucherId ?? null,
        offerRules: input.offerRules ?? null,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        createdById: s.id,
      };
      await this.validate(tx, values);
      const [row] = await tx.insert(campaigns).values(values).returning();
      return toCampaignDto(row);
    });
  }

  async update(id: string, input: Partial<CampaignInput> & { isPaused?: boolean }) {
    return this.db.tx(async (tx) => {
      const [cur] = await tx
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, id), isNull(campaigns.deletedAt)))
        .for('update');
      if (!cur) throw notFound('Campaign', 'CAMPAIGN_NOT_FOUND');
      const { audienceUserIds, startsAt, endsAt, ...rest } = input;
      const patch = {
        ...rest,
        ...(audienceUserIds !== undefined ? { audienceCustomerIds: audienceUserIds } : {}),
        ...(startsAt !== undefined ? { startsAt: new Date(startsAt) } : {}),
        ...(endsAt !== undefined ? { endsAt: new Date(endsAt) } : {}),
      };
      await this.validate(tx, { ...cur, ...patch });
      const [row] = await tx.update(campaigns).set(patch).where(eq(campaigns.id, id)).returning();
      return toCampaignDto(row);
    });
  }

  async remove(id: string) {
    const [row] = await this.db.tx((tx) =>
      tx
        .update(campaigns)
        .set({ deletedAt: new Date(), isPaused: true })
        .where(and(eq(campaigns.id, id), isNull(campaigns.deletedAt)))
        .returning({ id: campaigns.id }),
    );
    if (!row) throw notFound('Campaign', 'CAMPAIGN_NOT_FOUND');
    return { success: true };
  }

  async analytics(id: string) {
    return this.db.tx(async (tx) => {
      const [c] = await tx
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, id), isNull(campaigns.deletedAt)));
      if (!c) throw notFound('Campaign', 'CAMPAIGN_NOT_FOUND');
      const ev = campaignEvents;
      const [t] = await tx
        .select({
          impressions: sql<number>`count(*) filter (where ${ev.event} = 'impression')::int`,
          clicks: sql<number>`count(*) filter (where ${ev.event} = 'click')::int`,
          dismissals: sql<number>`count(*) filter (where ${ev.event} = 'dismiss')::int`,
          conversions: sql<number>`count(*) filter (where ${ev.event} = 'conversion')::int`,
          revenue: sql<number>`coalesce(sum(${ev.revenue}) filter (where ${ev.event} = 'conversion'), 0)::int`,
          uniqueReach: sql<number>`count(distinct ${ev.customerId}) filter (where ${ev.event} = 'impression')::int`,
        })
        .from(ev)
        .where(eq(ev.campaignId, id));
      const day = sql<string>`to_char(date_trunc('day', ${ev.createdAt}), 'YYYY-MM-DD')`;
      const daily = await tx
        .select({
          date: day,
          impressions: sql<number>`count(*) filter (where ${ev.event} = 'impression')::int`,
          clicks: sql<number>`count(*) filter (where ${ev.event} = 'click')::int`,
          conversions: sql<number>`count(*) filter (where ${ev.event} = 'conversion')::int`,
          revenue: sql<number>`coalesce(sum(${ev.revenue}) filter (where ${ev.event} = 'conversion'), 0)::int`,
        })
        .from(ev)
        .where(and(eq(ev.campaignId, id), gte(ev.createdAt, sql`now() - interval '30 days'`)))
        .groupBy(day)
        .orderBy(day);
      return {
        campaign: toCampaignDto(c),
        ...t,
        ctr: percentRate(t.clicks, t.impressions),
        cvr: percentRate(t.conversions, t.clicks),
        daily,
      };
    });
  }

  async kpis() {
    return this.db.tx(async (tx) => {
      const [c] = await tx
        .select({
          total: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${statusSql} = 'active')::int`,
          scheduled: sql<number>`count(*) filter (where ${statusSql} = 'scheduled')::int`,
          paused: sql<number>`count(*) filter (where ${statusSql} = 'paused')::int`,
          ended: sql<number>`count(*) filter (where ${statusSql} = 'ended')::int`,
        })
        .from(campaigns)
        .where(isNull(campaigns.deletedAt));
      const ev = campaignEvents;
      const [e] = await tx
        .select({
          totalImpressions: sql<number>`count(*) filter (where ${ev.event} = 'impression')::int`,
          totalClicks: sql<number>`count(*) filter (where ${ev.event} = 'click')::int`,
          totalConversions: sql<number>`count(*) filter (where ${ev.event} = 'conversion')::int`,
          totalRevenue: sql<number>`coalesce(sum(${ev.revenue}) filter (where ${ev.event} = 'conversion'), 0)::int`,
        })
        .from(ev)
        .innerJoin(campaigns, and(eq(campaigns.id, ev.campaignId), isNull(campaigns.deletedAt)));
      return {
        ...c,
        ...e,
        ctr: percentRate(e.totalClicks, e.totalImpressions),
        cvr: percentRate(e.totalConversions, e.totalClicks),
      };
    });
  }

  /** Live campaigns whose audience includes the subscriber, minus ones they dismissed. */
  async forCustomer(s: SubscriberPrincipal) {
    return this.db.tx(async (tx) => {
      const facts = await loadCustomerFacts(tx, s.id);
      if (!facts) return listOf([]);
      const rows = await tx
        .select()
        .from(campaigns)
        .where(
          and(
            liveSql,
            audienceSql(facts),
            sql`not exists (select 1 from ${campaignEvents} where ${campaignEvents.campaignId} = ${campaigns.id} and ${campaignEvents.customerId} = ${s.id} and ${campaignEvents.event} = 'dismiss')`,
          ),
        )
        .orderBy(desc(campaigns.startsAt))
        .limit(20);
      return listOf(rows.map(toPublicCampaignDto));
    });
  }

  /** Impressions count once per customer per day, dismissals once ever. */
  async track(s: SubscriberPrincipal, id: string, event: CampaignEventType) {
    return this.db.tx(async (tx) => {
      const facts = await loadCustomerFacts(tx, s.id);
      if (!facts) throw notFound('Campaign', 'CAMPAIGN_NOT_FOUND');
      const [c] = await tx
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(and(eq(campaigns.id, id), liveSql, audienceSql(facts)));
      if (!c) throw notFound('Campaign', 'CAMPAIGN_NOT_FOUND');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`campaign:${id}:${s.id}`}))`);
      if (event !== 'click') {
        const [seen] = await tx
          .select({ id: campaignEvents.id })
          .from(campaignEvents)
          .where(
            and(
              eq(campaignEvents.campaignId, id),
              eq(campaignEvents.customerId, s.id),
              eq(campaignEvents.event, event),
              event === 'impression' ? gte(campaignEvents.createdAt, sql`date_trunc('day', now())`) : undefined,
            ),
          )
          .limit(1);
        if (seen) return { success: true, recorded: false };
      }
      await tx.insert(campaignEvents).values({ tenantId: s.tenantId, campaignId: id, customerId: s.id, event });
      return { success: true, recorded: true };
    });
  }

  private async validate(
    tx: Tx,
    c: Pick<
      CampaignRow,
      'audience' | 'audiencePlanIds' | 'audienceSegment' | 'audienceCustomerIds' | 'linkedVoucherId' | 'offerRules' | 'startsAt' | 'endsAt'
    >,
  ) {
    if (c.endsAt <= c.startsAt) throw badRequest('CAMPAIGN_WINDOW_INVALID', 'The end date must be after the start date');
    if (c.audience === 'plan' && c.audiencePlanIds.length === 0) throw badRequest('AUDIENCE_INVALID', 'Choose at least one plan');
    if (c.audience === 'segment' && !c.audienceSegment) throw badRequest('AUDIENCE_INVALID', 'Choose a customer segment');
    if (c.audience === 'users' && c.audienceCustomerIds.length === 0) throw badRequest('AUDIENCE_INVALID', 'Choose at least one customer');
    if (c.audiencePlanIds.length) {
      const [{ n }] = await tx.select({ n: count() }).from(plans).where(and(inArray(plans.id, c.audiencePlanIds), isNull(plans.deletedAt)));
      if (n !== new Set(c.audiencePlanIds).size) throw badRequest('AUDIENCE_INVALID', 'One or more plans do not exist');
    }
    if (c.audienceCustomerIds.length) {
      const [{ n }] = await tx
        .select({ n: count() })
        .from(customers)
        .where(and(inArray(customers.id, c.audienceCustomerIds), isNull(customers.deletedAt)));
      if (n !== new Set(c.audienceCustomerIds).size) throw badRequest('AUDIENCE_INVALID', 'One or more customers do not exist');
    }
    if (c.linkedVoucherId) {
      const [v] = await tx
        .select({ id: vouchers.id })
        .from(vouchers)
        .where(and(eq(vouchers.id, c.linkedVoucherId), isNull(vouchers.deletedAt)));
      if (!v) throw badRequest('VOUCHER_NOT_FOUND', 'The linked voucher does not exist');
    }
    if (c.offerRules != null && !isValidOfferRules(c.offerRules)) {
      throw badRequest('OFFER_RULES_INVALID', 'Check offer audience, type, and value');
    }
  }
}
