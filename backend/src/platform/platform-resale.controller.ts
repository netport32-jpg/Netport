import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { Audit, Principals } from '../common/decorators';
import { zBody, zPhone } from '../common/zod.pipe';
import { env } from '../config/env';
import { notDemo, REAL_ISPS } from './demo';
import { DatabaseService } from '../database/database.service';
import { PlatformSmsService } from '../messaging/gateways/platform-sms.service';
import { SmsStockService } from './sms-stock.service';

const gatewayBody = z
  .object({
    provider: z.string().trim().min(2).max(40),
    name: z.string().trim().max(60).optional(),
    priority: z.coerce.number().int().min(1).max(1000).optional(),
    enabled: z.boolean().optional(),
    costKesPerSegment: z.coerce.number().min(0).max(20).optional(),
    senderId: z.string().trim().max(20).nullable().optional(),
    config: z.record(z.string(), z.string().max(300)).optional(),
    secrets: z.record(z.string(), z.string().max(500)).optional(),
  })
  .strict();
type GatewayBody = z.infer<typeof gatewayBody>;

const range = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });

/**
 * What NetPort resells to ISPs: its own SMS providers (cheapest first, with failover) and the
 * margin on SMS and assistant credits, so the platform owner sees cost, revenue and profit.
 */
@Principals('platform_owner')
@Controller('platform/resale')
export class PlatformResaleController {
  constructor(
    private readonly sms: PlatformSmsService,
    private readonly db: DatabaseService,
    private readonly stock: SmsStockService,
  ) {}

  @Get('sms-providers')
  list() {
    return this.sms.list();
  }

  @Audit('platform.sms_provider_add', 'platform_sms_gateway')
  @Post('sms-providers')
  add(@Body(zBody(gatewayBody)) b: GatewayBody) {
    return this.sms.save(null, b);
  }

  @Audit('platform.sms_provider_update', 'platform_sms_gateway')
  @Put('sms-providers/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(gatewayBody.partial())) b: Partial<GatewayBody>) {
    return this.sms.save(id, b as GatewayBody);
  }

  @Audit('platform.sms_provider_remove', 'platform_sms_gateway')
  @Delete('sms-providers/:id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.sms.remove(id);
  }

  @Post('sms-providers/:id/test')
  test(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(z.object({ to: zPhone }).strict())) b: { to: string }) {
    return this.sms.test(id, b.to);
  }

  /** SMS left at NetPort's providers against what ISPs paid for and did not use yet. */
  @Get('sms-stock')
  smsStock() {
    return this.stock.overview();
  }

  @Post('sms-stock/refresh')
  refreshStock() {
    return this.stock.refresh();
  }

  @Audit('platform.sms_stock_level', 'platform_sms_gateway')
  @Put('sms-stock/:id/level')
  stockLevel(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(z.object({ lowSms: z.number().int().min(1).max(10_000_000).nullable() }).strict())) b: { lowSms: number | null }) {
    return this.stock.setLevel(id, b.lowSms);
  }

  /** Revenue, cost and profit on resold SMS and assistant credits, overall and per ISP. */
  @Get('profit')
  async profit(@Query(zBody(range)) q: { days: number }) {
    const since = new Date(Date.now() - q.days * 86_400_000);
    const kesPerUsd = env.ASSISTANT_KES_PER_USD;
    return this.db.asSystem(async (tx) => {
      const sms = await tx.execute<{ tenant_id: string; name: string; segments: number; revenue: number; refunds: number; cost: number }>(sql`
        with l as (
          select tenant_id,
                 (coalesce(sum(segments) filter (where direction = 'debit' and reason not in ('adjustment', 'conversion')), 0) - coalesce(sum(segments) filter (where reason = 'refund'), 0))::int as segments,
                 coalesce(sum(kes_amount) filter (where direction = 'debit' and reason not in ('adjustment', 'conversion')), 0)::float8 as revenue,
                 coalesce(sum(kes_amount) filter (where direction = 'credit' and reason = 'refund'), 0)::float8 as refunds
          from tenant_message_ledger where created_at >= ${since} group by tenant_id
        ), d as (
          select tenant_id, coalesce(sum(cost_kes), 0)::float8 as cost
          from message_delivery_logs where created_at >= ${since} and status = 'sent' and cost_kes is not null and tenant_id is not null group by tenant_id
        )
        select t.id as tenant_id, t.name, coalesce(l.segments, 0) as segments, coalesce(l.revenue, 0) as revenue, coalesce(l.refunds, 0) as refunds, coalesce(d.cost, 0) as cost
        from tenants t left join l on l.tenant_id = t.id left join d on d.tenant_id = t.id
        where (l.tenant_id is not null or d.tenant_id is not null) and ${notDemo()}
        order by coalesce(l.revenue, 0) desc`);
      const byProvider = await tx.execute<{ provider: string; messages: number; segments: number; cost: number }>(sql`
        select coalesce(provider, 'unknown') as provider, count(*)::int as messages, coalesce(sum(segments), 0)::int as segments, coalesce(sum(cost_kes), 0)::float8 as cost
        from message_delivery_logs where created_at >= ${since} and status = 'sent' and channel = 'sms' and gateway_id is null
        group by 1 order by 2 desc`);
      const ai = await tx.execute<{ tenant_id: string; name: string; credits: number; cost_micro: string; conversations: number }>(sql`
        select t.id as tenant_id, t.name, coalesce(-sum(l.credits), 0)::int as credits,
               coalesce(sum(l.cost_micro_usd) filter (where l.credits <> 0), 0)::text as cost_micro,
               count(distinct l.conversation_id)::int as conversations
        from assistant_ledger l join tenants t on t.id = l.tenant_id
        where l.reason = 'usage' and l.created_at >= ${since} and ${notDemo()}
        group by t.id, t.name having sum(l.credits) <> 0 order by 3 desc`);
      const cash = await tx.execute<{ kind: string; amount: number; payments: number }>(sql`
        select kind, coalesce(sum(amount_kes), 0)::int as amount, count(*)::int as payments
        from platform_payments where status = 'success' and coalesce(paid_at, created_at) >= ${since} and kind in ('sms_credits', 'ai_credits') and tenant_id in ${REAL_ISPS}
        group by kind`);

      const round = (n: number) => Math.round(n * 100) / 100;
      const smsRows = sms.rows.map((r) => {
        const revenue = r.revenue - r.refunds;
        return { tenantId: r.tenant_id, name: r.name, segments: r.segments, revenueKes: round(revenue), costKes: round(r.cost), profitKes: round(revenue - r.cost) };
      });
      const aiRows = ai.rows.map((r) => {
        const revenue = r.credits / 100;
        const cost = (Number(r.cost_micro) / 1e6) * kesPerUsd;
        return { tenantId: r.tenant_id, name: r.name, conversations: r.conversations, revenueKes: round(revenue), costKes: round(cost), profitKes: round(revenue - cost) };
      });
      const sum = (rows: { revenueKes: number; costKes: number; profitKes: number }[]) => ({
        revenueKes: round(rows.reduce((n, r) => n + r.revenueKes, 0)),
        costKes: round(rows.reduce((n, r) => n + r.costKes, 0)),
        profitKes: round(rows.reduce((n, r) => n + r.profitKes, 0)),
      });
      return {
        days: q.days,
        sms: { ...sum(smsRows), segments: smsRows.reduce((n, r) => n + r.segments, 0), tenants: smsRows, providers: byProvider.rows.map((p) => ({ ...p, cost: round(p.cost) })) },
        ai: { ...sum(aiRows), markup: env.ASSISTANT_MARKUP, kesPerUsd, tenants: aiRows },
        cashInKes: Object.fromEntries(cash.rows.map((c) => [c.kind, { amountKes: c.amount, payments: c.payments }])),
      };
    });
  }
}
