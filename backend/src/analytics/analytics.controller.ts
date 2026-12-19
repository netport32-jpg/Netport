import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { CurrentStaff, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { DatabaseService } from '../database/database.service';
import { ReportsService } from './reports.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const businessQuery = z
  .object({ from: day, to: day, siteId: z.uuid().optional(), planId: z.uuid().optional(), service: z.enum(['home', 'hotspot']).optional() })
  .strict();
const teamQuery = z.object({ from: day, to: day }).strict();

const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

/** Tenant KPIs computed from live data (RLS scopes every query to the caller's ISP). */
@Controller('analytics')
export class AnalyticsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly reports: ReportsService,
  ) {}

  /** Reports → Business: any date range, compared with the period just before it. */
  @RequirePermissions('analytics.view')
  @Get('business')
  business(@CurrentStaff() s: StaffPrincipal, @Query(zBody(businessQuery)) q: z.infer<typeof businessQuery>) {
    return this.reports.business(s.tenantId, q);
  }

  /** Optional AI read of the business report. Only totals leave NetPort, never customer details. */
  @RequirePermissions('analytics.view')
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post('insights')
  insights(@CurrentStaff() s: StaffPrincipal, @Body(zBody(businessQuery)) q: z.infer<typeof businessQuery>) {
    return this.reports.insights(s.tenantId, q);
  }

  /** Hotspot → Agent sales: vouchers per agent and package, stock held, use over time. */
  @RequireAnyPermission('resellers.view', 'analytics.view')
  @Get('agents')
  agents(@CurrentStaff() s: StaffPrincipal, @Query(zBody(teamQuery)) q: z.infer<typeof teamQuery>) {
    return this.reports.agents(s.tenantId, q);
  }

  /** Reports → Team performance: tickets, field jobs and customer ratings per person. */
  @RequirePermissions('analytics.view')
  @Get('team')
  team(@CurrentStaff() s: StaffPrincipal, @Query(zBody(teamQuery)) q: z.infer<typeof teamQuery>) {
    return this.reports.team(s.tenantId, q);
  }

  @RequirePermissions('analytics.view')
  @Get('admin')
  async admin() {
    return this.db.tx(async (tx) => {
      const one = async <T>(q: ReturnType<typeof sql>) => (await tx.execute(q)).rows[0] as T;
      const many = async <T>(q: ReturnType<typeof sql>) => (await tx.execute(q)).rows as T[];

      const counts = await one<{
        total_customers: number;
        active_subscriptions: number;
        expiring_soon: number;
        open_tickets: number;
      }>(sql`
        select
          (select count(*)::int from customers where deleted_at is null) as total_customers,
          (select count(*)::int from subscriptions where status = 'active' and expires_at > now()) as active_subscriptions,
          (select count(*)::int from subscriptions where status = 'active' and expires_at > now() and expires_at < now() + interval '7 days') as expiring_soon,
          (select count(*)::int from tickets where status in ('open','in_progress')) as open_tickets
      `);

      const money = await one<{ revenue30: number; failed30: number }>(sql`
        select
          coalesce(sum(amount_received) filter (where status in ('success','reversed') and credited_at > now() - interval '30 days' and provider in ('mpesa','bank','manual')), 0)::int as revenue30,
          count(*) filter (where status in ('failed','cancelled','expired') and created_at > now() - interval '30 days')::int as failed30
        from payments
      `);

      const revenueSeries = await many<{ month: string; revenue: number; customers: number }>(sql`
        with months as (
          select generate_series(
            date_trunc('month', (now() at time zone 'Africa/Nairobi')) - interval '5 months',
            date_trunc('month', (now() at time zone 'Africa/Nairobi')),
            interval '1 month'
          ) as m
        )
        select
          to_char(m, 'Mon YYYY') as month,
          coalesce((
            select sum(p.amount_received) from payments p
            where p.status in ('success','reversed') and p.provider in ('mpesa','bank','manual')
              and (p.credited_at at time zone 'Africa/Nairobi') >= m
              and (p.credited_at at time zone 'Africa/Nairobi') < m + interval '1 month'
          ), 0)::int as revenue,
          (select count(*) from customers c
            where c.deleted_at is null and (c.created_at at time zone 'Africa/Nairobi') < m + interval '1 month')::int as customers
        from months order by m
      `);

      const planDistribution = await many<{ name: string; value: number }>(sql`
        select pl.name as name, count(*)::int as value
        from subscriptions s join plans pl on pl.id = s.plan_id
        where s.status = 'active' and s.expires_at > now()
        group by pl.name order by value desc limit 8
      `);

      const renewals = await one<{ due: number; renewed: number }>(sql`
        select count(*)::int as due, count(*) filter (where status = 'paid')::int as renewed
        from invoices
        where kind = 'renewal' and status <> 'void' and due_at > now() - interval '30 days' and due_at <= now()
      `);

      const churn = await one<{ lapsed: number; base: number }>(sql`
        select
          count(*) filter (where status in ('expired','cancelled') and expires_at > now() - interval '30 days')::int as lapsed,
          count(*) filter (where expires_at > now() - interval '30 days' and started_at is not null)::int as base
        from subscriptions
      `);

      return {
        totalCustomers: counts.total_customers,
        activeSubscriptions: counts.active_subscriptions,
        revenue30: money.revenue30,
        failed30: money.failed30,
        expiringSoon: counts.expiring_soon,
        openTickets: counts.open_tickets,
        revenueSeries,
        planDistribution,
        renewalRate: pct(renewals.renewed, renewals.due),
        churnRate: pct(churn.lapsed, churn.base),
        arpu: counts.active_subscriptions > 0 ? Math.round(money.revenue30 / counts.active_subscriptions) : 0,
      };
    });
  }
}
