import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { platformPlans, tenants } from '../database/schema';
import { LIMIT_KEYS, LIMITS, limitState, resolveEntitlements } from '../entitlements/entitlements';
import { planEntitlements } from '../entitlements/entitlements.service';
import { incomeAmount, isIncome } from '../payments/income';
import { notDemo, REAL_ISPS } from './demo';
import { AGE_KEYS, ageKey, daysLate, falling, lastCompleteMonth, monthOf, movements, TRIAL_STEPS, trialProgress, type AgeKey } from './business-rules';

type Row = Record<string, string | number | boolean | Date | null>;
const num = (v: unknown) => Number(v ?? 0);
const cents = (v: unknown) => Math.round(num(v) * 100) / 100;
const DAY = 86_400_000;
/** An ISP that joined less than this ago is still starting, not stuck. */
const SETTLING_DAYS = 14;

/** A monthly bill at its full value: what is asked for plus what was paid in advance and taken off. */
const MONTHLY = sql`(i.billing_basis ? 'periodLabel')`;
const FULL = sql`(i.amount_kes + coalesce((i.billing_basis->>'creditAppliedKes')::int, 0))`;
const MONTH = sql`to_char(i.period_start at time zone 'Africa/Nairobi', 'YYYY-MM')`;

/**
 * How NetPort itself is doing, for its own team: totals per ISP, never anything about an ISP's
 * customers. Every income figure is a sum of NetPort's own invoices, so it can be checked by hand.
 */
@Injectable()
export class BusinessDashboardService {
  constructor(private readonly db: DatabaseService) {}

  async overview(now = new Date()) {
    return this.db.asSystem(async (tx) => {
      const q = async (query: ReturnType<typeof sql>) => (await tx.execute(query)).rows as Row[];
      const bills = await q(sql`
        select i.tenant_id, ${MONTH} as month, sum(${FULL})::bigint as kes
        from platform_invoices i where i.status <> 'void' and ${MONTHLY} and i.tenant_id in ${REAL_ISPS} group by 1, 2`);
      const monthly = bills.map((r) => ({ tenantId: String(r.tenant_id), month: String(r.month), kes: num(r.kes) }));
      return {
        generatedAt: now.toISOString(),
        recurring: { lastCompleteMonth: lastCompleteMonth(now), months: movements(monthly, now), invoices: await this.invoiceTotals(q) },
        trials: await this.trials(q, now),
        costs: await this.costs(q, now),
        usage: await this.usage(tx, q, now),
        unpaid: await this.unpaid(q, now),
        leaving: await this.leaving(q),
        cohorts: await this.cohorts(q, monthly, now),
      };
    });
  }

  /** How the monthly income above and every other invoice add up to the invoice list. */
  private async invoiceTotals(q: Query) {
    const [r] = await q(sql`
      select
        coalesce(sum(i.amount_kes) filter (where ${MONTHLY}), 0)::bigint as monthly,
        coalesce(sum((i.billing_basis->>'creditAppliedKes')::int) filter (where ${MONTHLY}), 0)::bigint as credit,
        coalesce(sum(i.amount_kes) filter (where not coalesce(${MONTHLY}, false) and i.billing_basis->>'kind' = 'advance'), 0)::bigint as advance,
        coalesce(sum(i.amount_kes) filter (where not coalesce(${MONTHLY}, false) and i.billing_basis->>'kind' is distinct from 'advance'), 0)::bigint as other,
        coalesce(sum(i.amount_kes) filter (where i.status = 'draft'), 0)::bigint as draft,
        coalesce(sum(i.amount_kes), 0)::bigint as total
      from platform_invoices i where i.status <> 'void' and i.tenant_id in ${REAL_ISPS}`);
    return { monthlyKes: num(r.monthly), paidAheadUsedKes: num(r.credit), paidAheadKes: num(r.advance), otherKes: num(r.other), draftKes: num(r.draft), totalKes: num(r.total) };
  }

  private async trials(q: Query, now: Date) {
    const since = new Date(now.getTime() - 365 * DAY);
    const rows = await q(sql`
      select t.id, t.name, t.created_at, t.erased_at is not null as erased,
        (t.deleted_at is not null or t.status in ('cancelled', 'purge_scheduled')) as gone,
        (exists (select 1 from nas_devices n where n.tenant_id = t.id and (n.last_heartbeat_at is not null or n.last_seen_at is not null))
          or exists (select 1 from tenant_usage_daily d where d.tenant_id = t.id and d.routers_online > 0)) as router,
        exists (select 1 from customers c where c.tenant_id = t.id) as customer,
        exists (select 1 from payments p where p.tenant_id = t.id and ${isIncome()} and ${incomeAmount()} > 0) as payment,
        exists (select 1 from platform_payments x where x.tenant_id = t.id and x.status = 'success' and x.kind in ('saas_invoice', 'plan_start', 'prepay')) as paid
      from tenants t where t.created_at >= ${since} and ${notDemo()} order by t.created_at desc`);
    // An erased ISP has no records left to tell how far it got.
    const known = rows.filter((r) => !r.erased);
    const reached = TRIAL_STEPS.map(() => 0);
    const stuck: { tenantId: string; name: string; days: number; next: string; gone: boolean }[] = [];
    let starting = 0;
    for (const r of known) {
      const p = trialProgress({ router: !!r.router, customer: !!r.customer, payment: !!r.payment, paid_netport: !!r.paid });
      for (let i = 0; i < p.reached; i++) reached[i]++;
      if (!p.next) continue;
      const days = Math.floor((now.getTime() - new Date(r.created_at as string).getTime()) / DAY);
      if (days < SETTLING_DAYS && !r.gone) starting++;
      else stuck.push({ tenantId: String(r.id), name: String(r.name), days, next: p.next, gone: !!r.gone });
    }
    return {
      steps: TRIAL_STEPS.map((step, i) => ({ step, isps: reached[i], stoppedBefore: stuck.filter((s) => s.next === step).length })),
      starting,
      settlingDays: SETTLING_DAYS,
      erased: rows.length - known.length,
      stuck: stuck.filter((s) => !s.gone).slice(0, 30),
    };
  }

  /** Each ISP's latest monthly bill against what NetPort paid for its SMS and AI in exactly that period. */
  private async costs(q: Query, now: Date) {
    const rows = await q(sql`
      with last as (
        select distinct on (i.tenant_id) i.tenant_id, i.period_start as a, i.period_end as b, i.billing_basis->>'periodName' as period, ${FULL} as bill
        from platform_invoices i
        where i.status <> 'void' and ${MONTHLY} and i.period_end is not null and i.period_start >= ${new Date(now.getTime() - 95 * DAY)}
        order by i.tenant_id, i.period_start desc),
      charged as (
        select l.tenant_id,
          sum(case when l.direction = 'debit' and l.reason not in ('adjustment', 'conversion') then coalesce(l.amount_cents, round(l.kes_amount::numeric * 100))
                   when l.direction = 'credit' and l.reason = 'refund' then -coalesce(l.amount_cents, round(l.kes_amount::numeric * 100)) else 0 end) as cents
        from tenant_message_ledger l join last on last.tenant_id = l.tenant_id and l.created_at >= last.a and l.created_at < last.b group by 1),
      sent as (
        select m.tenant_id, sum(m.cost_kes) as cost, count(*) filter (where m.cost_kes is null) as unknown, count(*) as n
        from message_delivery_logs m join last on last.tenant_id = m.tenant_id and m.created_at >= last.a and m.created_at < last.b
        where m.channel = 'sms' and m.status = 'sent' and m.gateway_id is null group by 1),
      ai as (
        select g.tenant_id, -sum(g.credits) as credits, sum(g.cost_micro_usd) as micro
        from assistant_ledger g join last on last.tenant_id = g.tenant_id and g.created_at >= last.a and g.created_at < last.b
        where g.reason = 'usage' and g.credits <> 0 group by 1),
      wa as (
        select d.tenant_id, sum(d.whatsapp_messages) as n from tenant_usage_daily d
        join last on last.tenant_id = d.tenant_id and d.day >= (last.a at time zone 'Africa/Nairobi')::date and d.day < (last.b at time zone 'Africa/Nairobi')::date group by 1)
      select t.id, t.name, last.period, last.bill, charged.cents, sent.cost, sent.unknown, sent.n as sms, ai.credits, ai.micro, wa.n as whatsapp
      from last join tenants t on t.id = last.tenant_id
      left join charged on charged.tenant_id = t.id left join sent on sent.tenant_id = t.id left join ai on ai.tenant_id = t.id left join wa on wa.tenant_id = t.id
      where t.erased_at is null and ${notDemo()}`);
    const isps = rows
      .map((r) => {
        const income = { billKes: num(r.bill), smsKes: num(r.cents) / 100, aiKes: num(r.credits) / 100 };
        const cost = { smsKes: cents(r.cost), aiKes: cents((num(r.micro) / 1e6) * env.ASSISTANT_KES_PER_USD) };
        const incomeKes = cents(income.billKes + income.smsKes + income.aiKes);
        const costKes = cents(cost.smsKes + cost.aiKes);
        return { tenantId: String(r.id), name: String(r.name), period: r.period === null ? null : String(r.period), income, cost, incomeKes, costKes, leftKes: cents(incomeKes - costKes), smsSent: num(r.sms), smsCostUnknown: num(r.unknown), whatsappMessages: num(r.whatsapp) };
      })
      .sort((a, b) => a.leftKes - b.leftKes);
    const sum = (f: (x: (typeof isps)[number]) => number) => cents(isps.reduce((s, x) => s + f(x), 0));
    return {
      isps,
      totals: { incomeKes: sum((x) => x.incomeKes), costKes: sum((x) => x.costKes), leftKes: sum((x) => x.leftKes), smsCostUnknown: sum((x) => x.smsCostUnknown), whatsappMessages: sum((x) => x.whatsappMessages) },
      kesPerUsd: env.ASSISTANT_KES_PER_USD,
      /** What the figures leave out, because nothing in NetPort records it. */
      notRecorded: ['whatsapp', 'server'] as const,
    };
  }

  /** Close to a plan limit, or fewer active customers than a month ago, from the daily counts. */
  private async usage(tx: Tx, q: Query, now: Date) {
    const list = await tx
      .select({ t: tenants, p: platformPlans })
      .from(tenants)
      .leftJoin(platformPlans, sql`${platformPlans.id} = ${tenants.planTier}`)
      .where(sql`${tenants.deletedAt} is null and ${tenants.demoSince} is null and ${tenants.status} in ('trial', 'active', 'past_due', 'suspended')`);
    const today = sql`(${now}::timestamptz at time zone 'Africa/Nairobi')::date`;
    const latest = new Map((await q(sql`select distinct on (tenant_id) tenant_id, active_subscribers as customers, routers, staff, sites from tenant_usage_daily where day > ${today} - 3 order by tenant_id, day desc`)).map((r) => [String(r.tenant_id), r]));
    const before = new Map((await q(sql`select distinct on (tenant_id) tenant_id, active_subscribers as n from tenant_usage_daily where day <= ${today} - 30 and day > ${today} - 38 order by tenant_id, day desc`)).map((r) => [String(r.tenant_id), num(r.n)]));
    const nearLimit: { tenantId: string; name: string; what: string; used: number; limit: number; state: 'near' | 'over' | 'blocked' }[] = [];
    const fewer: { tenantId: string; name: string; now: number; before: number; percent: number }[] = [];
    let noCounts = 0;
    let tooNew = 0;
    for (const { t, p } of list) {
      const u = latest.get(t.id);
      if (!u) {
        noCounts++;
        continue;
      }
      const limits = resolveEntitlements(t, p ? planEntitlements(p) : null, env.TRIAL_SUBSCRIBER_CAP ?? null, now).limits;
      for (const k of LIMIT_KEYS) {
        const state = limitState(num(u[k]), limits[k]);
        if (state !== 'ok') nearLimit.push({ tenantId: t.id, name: t.name, what: LIMITS[k], used: num(u[k]), limit: limits[k]!, state });
      }
      const old = before.get(t.id) ?? null;
      if (old === null) tooNew++;
      const pct = falling(num(u.customers), old);
      if (pct !== null) fewer.push({ tenantId: t.id, name: t.name, now: num(u.customers), before: old!, percent: pct });
    }
    return {
      isps: list.length,
      noCounts,
      tooNew,
      nearLimit: nearLimit.sort((a, b) => b.used / b.limit - a.used / a.limit),
      falling: fewer.sort((a, b) => a.percent - b.percent),
    };
  }

  private async unpaid(q: Query, now: Date) {
    const rows = await q(sql`
      select i.tenant_id, t.name, i.amount_kes, i.due_at from platform_invoices i join tenants t on t.id = i.tenant_id
      where i.status in ('open', 'overdue') and ${notDemo()}`);
    const ages = Object.fromEntries(AGE_KEYS.map((k) => [k, { kes: 0, bills: 0 }])) as Record<AgeKey, { kes: number; bills: number }>;
    const late = new Map<string, { tenantId: string; name: string; kes: number; days: number }>();
    for (const r of rows) {
      const days = daysLate(new Date(r.due_at as string), now);
      const a = ages[ageKey(days)];
      a.kes += num(r.amount_kes);
      a.bills++;
      if (days <= 0) continue;
      const id = String(r.tenant_id);
      const l = late.get(id) ?? { tenantId: id, name: String(r.name), kes: 0, days: 0 };
      late.set(id, { ...l, kes: l.kes + num(r.amount_kes), days: Math.max(l.days, days) });
    }
    return {
      ages: AGE_KEYS.map((age) => ({ age, ...ages[age] })),
      totalKes: rows.reduce((s, r) => s + num(r.amount_kes), 0),
      late: [...late.values()].sort((a, b) => b.days - a.days || b.kes - a.kes).slice(0, 30),
    };
  }

  /** Nobody asks an ISP why it leaves. The reason of its last pause is all there is, for some. */
  private async leaving(q: Query) {
    const rows = await q(sql`
      select nullif(trim(suspended_reason), '') as reason, count(*)::int as n from tenants
      where demo_since is null and (deleted_at is not null or erased_at is not null or status in ('cancelled', 'purge_scheduled')) group by 1 order by 2 desc, 1`);
    const known = rows.filter((r) => r.reason !== null);
    return {
      left: rows.reduce((s, r) => s + num(r.n), 0),
      notRecorded: rows.filter((r) => r.reason === null).reduce((s, r) => s + num(r.n), 0),
      pauseReasons: known.slice(0, 10).map((r) => ({ reason: String(r.reason), isps: num(r.n) })),
    };
  }

  /** All monthly income so far, by the month the ISP joined. */
  private async cohorts(q: Query, monthly: { tenantId: string; month: string; kes: number }[], now: Date) {
    const joined = new Map((await q(sql`select id, created_at from tenants where demo_since is null`)).map((r) => [String(r.id), monthOf(new Date(r.created_at as string))]));
    const last = lastCompleteMonth(now);
    const out = new Map<string, { month: string; isps: number; kes: number; lastMonthKes: number; stillPaying: number }>();
    const of = (month: string) => {
      const c = out.get(month) ?? { month, isps: 0, kes: 0, lastMonthKes: 0, stillPaying: 0 };
      out.set(month, c);
      return c;
    };
    for (const m of joined.values()) of(m).isps++;
    for (const b of monthly) {
      const c = of(joined.get(b.tenantId)!);
      c.kes += b.kes;
      if (b.month !== last || b.kes <= 0) continue;
      c.lastMonthKes += b.kes;
      c.stillPaying++;
    }
    return [...out.values()].sort((a, b) => b.month.localeCompare(a.month));
  }
}

type Query = (query: ReturnType<typeof sql>) => Promise<Row[]>;
