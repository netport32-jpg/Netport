import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { platformUsers, tenantHealth, tenants, tenantUsageDaily } from '../database/schema';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { MessagingService } from '../messaging/messaging.service';
import { tenantUrl } from '../tenancy/portal-url';
import { incomeAmount, isIncome } from '../payments/income';
import { scoreHealth, type HealthSignals } from './tenant-health';

const DAY = 86_400_000;
const LIVE = ['trial', 'active', 'past_due', 'suspended'] as const;

/** Hourly: usage snapshot per ISP, health score, churn alerts to us, "near your limit" to the ISP. */
@Injectable()
export class SaasOpsService {
  private readonly logger = new Logger(SaasOpsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async runHourly(now = new Date()) {
    const snapshots = await this.snapshot(now);
    const health = await this.scoreAll(now);
    const nudged = await this.nudgeLimits(now);
    return { snapshots, ...health, nudged };
  }

  /** Writes today's row and, because late payments and sessions arrive after midnight, yesterday's totals once more. */
  async snapshot(now = new Date()): Promise<number> {
    const stale = new Date(now.getTime() - env.ROUTER_HEARTBEAT_STALE_SECONDS * 1000);
    return this.db.asMaintenance(async (tx) => {
      const totals = (daysBack: number) => sql`
        select t.id as tenant_id, d.day,
          (select coalesce(sum(${incomeAmount()}), 0)::int from payments p where p.tenant_id = t.id and ${isIncome()} and p.paid_at >= d.from_at and p.paid_at < d.to_at) as collections,
          (select coalesce(sum(${incomeAmount()}), 0)::int from payments p where p.tenant_id = t.id and ${isIncome()} and p.paid_at >= d.from_at and p.paid_at < d.to_at
             and exists (select 1 from service_accounts sa where sa.tenant_id = t.id and sa.customer_id = p.customer_id and sa.type = 'hotspot')) as hotspot,
          (select coalesce(sum(l.segments), 0)::int from tenant_message_ledger l where l.tenant_id = t.id and l.direction = 'debit' and l.reason not in ('adjustment', 'conversion') and l.created_at >= d.from_at and l.created_at < d.to_at) as sms,
          (select count(*)::int from assistant_messages m join assistant_conversations c on c.id = m.conversation_id where m.tenant_id = t.id and c.channel = 'whatsapp' and m.author in ('agent','staff') and m.created_at >= d.from_at and m.created_at < d.to_at) as whatsapp,
          (select (coalesce(-sum(a.credits), 0) + coalesce(ceil(sum(a.cost_micro_usd) filter (where a.credits = 0) / 1e6 * ${env.ASSISTANT_KES_PER_USD}::numeric * 100), 0))::int
             from assistant_ledger a where a.tenant_id = t.id and a.reason = 'usage' and a.created_at >= d.from_at and a.created_at < d.to_at) as ai
        from tenants t
        cross join (
          select x.day, (x.day::timestamp at time zone 'Africa/Nairobi') as from_at, ((x.day + 1)::timestamp at time zone 'Africa/Nairobi') as to_at
          from (select (${now}::timestamptz at time zone 'Africa/Nairobi')::date - ${daysBack}::int as day) x
        ) d
        where t.deleted_at is null and t.status in ('trial','active','past_due','suspended')`;
      const res = await tx.execute(sql`
        with base as (${totals(0)})
        insert into tenant_usage_daily (tenant_id, day, active_subscribers, active_pppoe, customers, collections_kes, hotspot_revenue_kes, sms_segments, whatsapp_messages, ai_credits, routers, routers_online, staff, sites)
        select b.tenant_id, b.day,
          (select count(distinct s.customer_id)::int from subscriptions s where s.tenant_id = b.tenant_id and s.status = 'active' and s.expires_at > ${now}),
          (select count(distinct s.customer_id)::int from subscriptions s join service_accounts sa on sa.customer_id = s.customer_id and sa.type = 'pppoe' where s.tenant_id = b.tenant_id and s.status = 'active' and s.expires_at > ${now}),
          (select count(*)::int from customers c where c.tenant_id = b.tenant_id and c.deleted_at is null),
          b.collections, b.hotspot, b.sms, b.whatsapp, b.ai,
          (select count(*)::int from nas_devices n where n.tenant_id = b.tenant_id),
          (select count(*)::int from nas_devices n where n.tenant_id = b.tenant_id and n.last_heartbeat_at >= ${stale}),
          (select count(*)::int from staff_users u where u.tenant_id = b.tenant_id and u.status <> 'suspended' and u.email is not null),
          (select count(*)::int from sites x where x.tenant_id = b.tenant_id)
        from base b
        on conflict (tenant_id, day) do update set
          -- The day's peak is what matters for limits and billing; money and messages only grow.
          active_subscribers = greatest(tenant_usage_daily.active_subscribers, excluded.active_subscribers),
          active_pppoe = greatest(tenant_usage_daily.active_pppoe, excluded.active_pppoe),
          customers = excluded.customers, collections_kes = excluded.collections_kes, hotspot_revenue_kes = excluded.hotspot_revenue_kes,
          sms_segments = excluded.sms_segments, whatsapp_messages = excluded.whatsapp_messages, ai_credits = excluded.ai_credits,
          routers = excluded.routers, routers_online = excluded.routers_online, staff = excluded.staff, sites = excluded.sites, updated_at = now()`);
      await tx.execute(sql`
        with base as (${totals(1)})
        update tenant_usage_daily u set collections_kes = b.collections, hotspot_revenue_kes = b.hotspot, sms_segments = b.sms, whatsapp_messages = b.whatsapp, ai_credits = b.ai, updated_at = now()
        from base b where u.tenant_id = b.tenant_id and u.day = b.day`);
      return res.rowCount ?? 0;
    });
  }

  private async signals(now: Date): Promise<{ id: string; name: string; signals: HealthSignals }[]> {
    const stale = new Date(now.getTime() - env.ROUTER_HEARTBEAT_STALE_SECONDS * 1000);
    const weekAgo = new Date(now.getTime() - 7 * DAY);
    const res = await this.db.asMaintenance((tx) =>
      tx.execute<Record<string, string | number | null>>(sql`
        select t.id, t.name,
          floor(extract(epoch from ${now}::timestamptz - t.created_at) / 86400)::int as age_days,
          (select floor(extract(epoch from ${now}::timestamptz - max(greatest(u.last_seen_at, u.last_login_at))) / 86400)::int from staff_users u where u.tenant_id = t.id) as seen,
          (select count(*)::int from payments p where p.tenant_id = t.id and ${isIncome()} and p.created_at >= ${weekAgo}) as ok,
          (select count(*)::int from payments p where p.tenant_id = t.id and p.status = 'failed' and p.created_at >= ${weekAgo}) as failed,
          (select count(*)::int from nas_devices n where n.tenant_id = t.id) as routers,
          (select count(*)::int from nas_devices n where n.tenant_id = t.id and n.last_heartbeat_at >= ${stale}) as online,
          (select count(*)::int from nas_devices n where n.tenant_id = t.id and n.last_heartbeat_at is not null) as monitored,
          (select count(distinct s.customer_id)::int from subscriptions s where s.tenant_id = t.id and s.status = 'active' and s.expires_at > ${now}) as active_now,
          (select d.active_subscribers from tenant_usage_daily d where d.tenant_id = t.id and d.day <= (${now}::timestamptz at time zone 'Africa/Nairobi')::date - 30 order by d.day desc limit 1) as active_before,
          (select count(*)::int from tickets k where k.tenant_id = t.id and k.status in ('open','in_progress')) as open_tickets,
          (select count(*)::int from tickets k where k.tenant_id = t.id and k.status in ('open','in_progress') and k.sla_due_at < ${now}) as late_tickets,
          (select floor(extract(epoch from ${now}::timestamptz - min(i.due_at)) / 86400)::int from platform_invoices i where i.tenant_id = t.id and i.status in ('open','overdue') and i.due_at < ${now}) as overdue
        from tenants t
        where t.deleted_at is null and t.status in ('trial','active','past_due','suspended')`),
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      signals: {
        ageDays: Number(r.age_days),
        daysSinceStaffSeen: r.seen === null ? null : Math.max(0, Number(r.seen)),
        paymentsOk: Number(r.ok),
        paymentsFailed: Number(r.failed),
        routers: Number(r.routers),
        monitored: Number(r.monitored),
        routersOnline: Number(r.online),
        activeNow: Number(r.active_now),
        active30dAgo: r.active_before === null ? null : Number(r.active_before),
        openTickets: Number(r.open_tickets),
        overdueTickets: Number(r.late_tickets),
        invoiceDaysOverdue: r.overdue === null ? null : Number(r.overdue),
      },
    }));
  }

  async scoreAll(now = new Date()) {
    const rows = await this.signals(now);
    const fresh: { name: string; id: string; reasons: string[] }[] = [];
    for (const r of rows) {
      const h = scoreHealth(r.signals);
      const alert = await this.db.asSystem(async (tx) => {
        const [prev] = await tx.select().from(tenantHealth).where(eq(tenantHealth.tenantId, r.id)).for('update');
        const changed = prev?.level !== h.level;
        // Tell us once per red spell, and only once it has lasted an hour (a router reboot is not churn).
        const due = h.level === 'red' && !changed && !prev.alertedAt;
        const values = {
          level: h.level,
          score: h.score,
          reasons: h.reasons,
          signals: { ...r.signals },
          computedAt: now,
          levelSince: changed ? now : prev.levelSince,
          alertedAt: h.level !== 'red' ? null : due ? now : (prev?.alertedAt ?? null),
        };
        await tx.insert(tenantHealth).values({ tenantId: r.id, ...values }).onConflictDoUpdate({ target: tenantHealth.tenantId, set: values });
        return due;
      });
      if (alert) fresh.push({ id: r.id, name: r.name, reasons: h.reasons.map((x) => x.message) });
    }
    if (fresh.length) await this.churnAlert(fresh, now);
    return { scored: rows.length, alerted: fresh.length };
  }

  private async churnAlert(list: { name: string; id: string; reasons: string[] }[], now: Date) {
    const owners = await this.db.asSystem((tx) => tx.select({ id: platformUsers.id, email: platformUsers.email }).from(platformUsers).where(eq(platformUsers.status, 'active')));
    const text = list.map((t) => `${t.name}\n${t.reasons.map((r) => `  - ${r}`).join('\n')}\n  ${env.PUBLIC_APP_URL}/platform/tenants/${t.id}`).join('\n\n');
    for (const o of owners) {
      await this.messaging
        .queueEmail(
          { to: o.email, subject: list.length === 1 ? `${list[0].name} needs attention` : `${list.length} ISPs need attention`, text: `These ISPs turned red:\n\n${text}` },
          `churn:${o.id}:${now.toISOString().slice(0, 13)}`,
        )
        .catch((err: Error) => this.logger.warn({ err: err.message }, 'Churn alert failed'));
    }
  }

  /** One email per limit per month when an ISP passes 90% of its plan. */
  private async nudgeLimits(now: Date): Promise<number> {
    const month = now.toISOString().slice(0, 7);
    const list = await this.db.asSystem((tx) =>
      tx
        .select({ id: tenants.id, slug: tenants.slug, ownerName: tenants.ownerName, ownerEmail: tenants.ownerEmail })
        .from(tenants)
        .where(and(inArray(tenants.status, ['trial', 'active']), isNull(tenants.deletedAt))),
    );
    let sent = 0;
    for (const t of list) {
      const s = await this.entitlements.summary(t.id);
      for (const l of s.limits) {
        // Reaching a small limit (1 router of 1) is normal use, not a warning.
        if (l.limit === null || l.limit < 10 || l.state === 'ok' || !t.ownerEmail) continue;
        await this.messaging
          .queueEmail(
            {
              to: t.ownerEmail,
              subject: `You are using ${l.used.toLocaleString('en-KE')} of ${l.limit.toLocaleString('en-KE')} ${l.label}`,
              text: `Hello ${t.ownerName},\n\nYour ${s.trial ? 'free trial' : `NetPort ${s.plan} plan`} includes ${l.limit.toLocaleString('en-KE')} ${l.label} and you have ${l.used.toLocaleString('en-KE')}. You can go up to 10% over; after that new ones cannot be added. Payments and reconnects always keep working.\n\nSee your plan: ${tenantUrl(t.slug, '/admin/billing')}`,
            },
            `limit-near:${t.id}:${l.key}:${month}`,
            { tenantId: t.id, messageClass: 'staff', brand: 'netport' },
          )
          .then(() => sent++)
          .catch((err: Error) => this.logger.warn({ tenantId: t.id, err: err.message }, 'Limit notice failed'));
      }
    }
    return sent;
  }

  // ---------------------------------------------------------------- reads

  async healthList() {
    const rows = await this.db.asSystem((tx) =>
      tx
        .select({ h: tenantHealth, name: tenants.name, slug: tenants.slug, status: tenants.status, planTier: tenants.planTier })
        .from(tenantHealth)
        .innerJoin(tenants, eq(tenants.id, tenantHealth.tenantId))
        .where(and(isNull(tenants.deletedAt), inArray(tenants.status, [...LIVE])))
        .orderBy(asc(tenantHealth.score), asc(tenants.name)),
    );
    return rows.map((r) => ({
      tenantId: r.h.tenantId,
      name: r.name,
      slug: r.slug,
      status: r.status,
      planTier: r.planTier,
      level: r.h.level,
      score: r.h.score,
      reasons: r.h.reasons,
      levelSince: r.h.levelSince.toISOString(),
      computedAt: r.h.computedAt.toISOString(),
    }));
  }

  /** One ISP: plan and limits, 60 days of usage, health. */
  async tenantUsage(tenantId: string) {
    const [t] = await this.db.asSystem((tx) => tx.select({ overrides: tenants.entitlementOverrides }).from(tenants).where(eq(tenants.id, tenantId)));
    if (!t) throw notFound('Tenant', 'TENANT_NOT_FOUND');
    const [h] = await this.db.asSystem((tx) => tx.select().from(tenantHealth).where(eq(tenantHealth.tenantId, tenantId)));
    return {
      entitlements: await this.entitlements.summary(tenantId),
      overrides: t.overrides,
      days: await this.usageDays(tenantId),
      health: h ? { level: h.level, score: h.score, reasons: h.reasons, levelSince: h.levelSince.toISOString() } : null,
    };
  }

  usageDays(tenantId: string, days = 60) {
    const from = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
    return this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(tenantUsageDaily)
        .where(and(eq(tenantUsageDaily.tenantId, tenantId), gte(tenantUsageDaily.day, from)))
        .orderBy(asc(tenantUsageDaily.day)),
    );
  }
}
