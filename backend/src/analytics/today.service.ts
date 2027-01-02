import { Injectable } from '@nestjs/common';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, plans, subscriptions, tenantSettings } from '../database/schema';
import type { StaffPrincipal } from '../common/principal';
import { MessagingCreditsService } from '../messaging/messaging-credits.service';
import { WalletWarningsService } from '../messaging/wallet-warnings.service';
import { MessagingService } from '../messaging/messaging.service';
import { RenewalRemindersService, type ReminderTarget } from '../billing/renewal-reminders.service';
import { nairobiDate } from '../billing/renewal-reminders.service';
import { normalizeKePhone } from '../common/zod.pipe';
import { normalizeMac } from '../hotspot/chap';
import { incomeAmount, isIncome } from '../payments/income';

/** Raw SQL rows: scalars only (dates arrive as strings or Date, both print fine). */
type Row = Record<string, string | number | boolean | null>;
const num = (v: unknown) => Number(v ?? 0);

/** "Live" = accounting heard from the session in the last 15 minutes. `a` is a fixed table alias. */
// security-check: a fixed table name
const live = (a: 's') => sql.raw(`(${a}.stopped_at is null and ${a}.updated_at > now() - interval '15 minutes')`);

/**
 * The Today screen (MASTER_PLAN §7.1): one round trip, every number scoped by RLS and gated by
 * the viewer's permissions (a card they may not see is simply absent).
 */
@Injectable()
export class TodayService {
  constructor(
    private readonly db: DatabaseService,
    private readonly credits: MessagingCreditsService,
    private readonly warnings: WalletWarningsService,
    private readonly messaging: MessagingService,
    private readonly reminders: RenewalRemindersService,
  ) {}

  private async timezone(tx: Tx, tenantId: string): Promise<string> {
    const [s] = await tx.select({ tz: tenantSettings.timezone }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
    return s?.tz || 'Africa/Nairobi';
  }

  async today(staff: StaffPrincipal) {
    const can = (code: string) => staff.permissions.has(code);
    return this.db.tx(async (tx) => {
      const tz = await this.timezone(tx, staff.tenantId);
      const one = async (q: ReturnType<typeof sql>) => ((await tx.execute(q)).rows[0] ?? {}) as Row;
      const many = async (q: ReturnType<typeof sql>) => (await tx.execute(q)).rows as Row[];
      // Start of today / tomorrow / the day after in the ISP's own timezone.
      const day = sql`(date_trunc('day', now() at time zone ${tz}) at time zone ${tz})`;

      const setupRow = await one(sql`
        select
          exists(select 1 from tenant_collection_accounts a where a.is_active
                 and (a.collection_mode = 'stk_live' or a.c2b_registered_at is not null or a.type = 'paystack')) as paybill,
          exists(select 1 from nas_devices n where n.status = 'online' or n.last_seen_at is not null) as router,
          exists(select 1 from plans p where p.is_active and p.deleted_at is null) as package,
          exists(select 1 from payments p where p.status = 'success') as payment,
          exists(select 1 from tenant_branding b where b.logo_url is not null or b.logo_key is not null) as brand,
          (exists(select 1 from tenant_message_balances m where m.balance_cents > 0) or exists(select 1 from tenant_sms_gateways g where g.is_active)) as sms,
          (select count(*) > 1 from staff_users u where u.status = 'active') as team`);
      const setup = {
        paybillVerified: !!setupRow.paybill,
        routerConnected: !!setupRow.router,
        packageReady: !!setupRow.package,
        testPayment: !!setupRow.payment,
      };
      const goLive = Object.values(setup).every(Boolean);
      // Good to have, but an ISP that works without them is live all the same.
      const extras = { brandReady: !!setupRow.brand, smsReady: !!setupRow.sms, teamReady: !!setupRow.team };

      const out: Record<string, unknown> = { timezone: tz, mode: goLive ? 'operate' : 'setup', setup: { ...setup, ...extras }, generatedAt: new Date().toISOString() };

      if (can('payments.view')) {
        const m = await one(sql`
          select
            coalesce(sum(${incomeAmount()}) filter (where paid_at >= ${day}), 0)::int as today,
            coalesce(sum(${incomeAmount()}) filter (where paid_at >= ${day} - interval '7 days' and paid_at < now() - interval '7 days'), 0)::int as last_week,
            count(*) filter (where paid_at >= ${day})::int as count
          from payments p where ${isIncome()} and paid_at >= ${day} - interval '7 days'`);
        const rails = await many(sql`
          select coalesce(nullif(method, ''), provider) as rail, provider, sum(${incomeAmount()})::int as amount, count(*)::int as count
          from payments p where ${isIncome()} and paid_at >= ${day}
          group by 1, 2 order by 3 desc`);
        const recent = await many(sql`
          select p.id, p.amount_received as amount, p.method, p.provider, p.provider_receipt as receipt, p.paid_at, c.full_name as customer, c.id as customer_id
          from payments p left join customers c on c.id = p.customer_id
          where ${isIncome()} order by p.paid_at desc nulls last limit 5`);
        const suspense = await one(sql`
          select count(*)::int as n, coalesce(sum(amount), 0)::int as amount from payments
          where status = 'pending_approval' or (status = 'pending' and method = 'c2b')`);
        out.money = {
          today: num(m.today),
          sameTimeLastWeek: num(m.last_week),
          payments: num(m.count),
          byRail: rails.map((r) => ({ rail: String(r.rail ?? 'other'), provider: r.provider, amount: num(r.amount), count: num(r.count) })),
          recent: recent.map((r) => ({ ...r, amount: num(r.amount) })),
          suspense: { count: num(suspense.n), amount: num(suspense.amount) },
        };
      }

      if (can('network.view')) {
        const o = await one(sql`
          select
            count(*) filter (where s.voucher_id is not null or a.type = 'hotspot')::int as hotspot,
            count(*) filter (where a.type = 'pppoe')::int as pppoe
          from radius_sessions s left join service_accounts a on a.id = s.service_account_id
          where ${live('s')}`);
        const active = await one(sql`select count(*)::int as n from service_accounts where type = 'pppoe' and status = 'active'`);
        const spark = await many(sql`
          select h.at, count(s.id)::int as n
          from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') as h(at)
          left join radius_sessions s on s.updated_at > now() - interval '25 hours'
            and s.started_at < h.at + interval '1 hour' and coalesce(s.stopped_at, s.updated_at) >= h.at
          group by h.at order by h.at`);
        const routers = await one(sql`
          select count(*)::int as total, count(*) filter (where status = 'online')::int as online from nas_devices`);
        const down = await many(sql`
          select id, name, last_seen_at from nas_devices where status <> 'online' order by last_seen_at desc nulls last limit 5`);
        out.online = { hotspot: num(o.hotspot), pppoe: num(o.pppoe), pppoeActive: num(active.n), last24h: spark.map((r) => ({ at: r.at, n: num(r.n) })) };
        const openIncidents = await many(sql`
          select i.id, i.number, i.title, i.status, i.severity, i.affected_count, i.started_at, i.customer_impact
          from incidents i where i.status <> 'resolved'
          order by case i.severity when 'critical' then 0 when 'major' then 1 else 2 end, i.started_at desc limit 5`);
        out.network = {
          routersOnline: num(routers.online),
          routersTotal: num(routers.total),
          offlineRouters: down,
          openIncidents: openIncidents.map((r) => ({ ...r, affected_count: num(r.affected_count) })),
        };
      }

      if (can('payments.view') || can('analytics.view')) {
        const s = await one(sql`
          select
            (select count(*) from payments p join invoices i on i.id = p.invoice_id join plans pl on pl.id = i.plan_id
              where ${isIncome()} and p.paid_at >= ${day} and pl.kind = 'hotspot')::int as hotspot_sold,
            (select count(*) from access_vouchers v where v.first_used_at >= ${day})::int as vouchers,
            (select count(*) from customers c where c.created_at >= ${day} and c.deleted_at is null)::int as new_customers`);
        out.sales = { hotspotSold: num(s.hotspot_sold), vouchersRedeemed: num(s.vouchers), newCustomers: num(s.new_customers) };
      }

      if (can('customers.view')) {
        const r = await one(sql`
          select
            count(*) filter (where s.expires_at < ${day} + interval '1 day')::int as today,
            count(*) filter (where s.expires_at >= ${day} + interval '1 day')::int as tomorrow
          from subscriptions s
          where s.status = 'active' and s.expires_at > now() and s.expires_at < ${day} + interval '2 days'`);
        out.renewals = { expiringToday: num(r.today), expiringTomorrow: num(r.tomorrow), canRemind: can('broadcasts.send') };
      }

      if (can('tickets.view')) {
        const t = await one(sql`
          select
            count(*) filter (where status in ('open', 'in_progress'))::int as open,
            count(*) filter (where status in ('open', 'in_progress') and sla_due_at < now())::int as breached,
            count(*) filter (where status in ('open', 'in_progress') and assigned_to_id = ${staff.id})::int as mine,
            min(created_at) filter (where status = 'open') as oldest
          from tickets`);
        out.support = { open: num(t.open), slaBreached: num(t.breached), mine: num(t.mine), oldestWaitingSince: t.oldest ?? null };
      }

      if (can('billing.manage') || can('finance.view')) {
        const sms = await this.warnings.balance(staff.tenantId).catch(() => null);
        const inv = await one(sql`
          select count(*)::int as n, coalesce(sum(amount_kes), 0)::int as amount, min(due_at) as due_at
          from platform_invoices where tenant_id = ${staff.tenantId} and status in ('open', 'overdue')`);
        out.balances = {
          sms: sms ? { balanceKes: sms.balanceKes, low: sms.lowBalance } : null,
          saasInvoice: num(inv.n) ? { amount: num(inv.amount), dueAt: inv.due_at } : null,
        };
      }

      if (can('customers.extend') || can('payments.approve')) {
        const a = await one(sql`
          select count(*)::int as n from approval_requests where status = 'requested' and expires_at > now()
            and ((kind = 'extend' and ${can('customers.extend')}) or (kind = 'credit' and ${can('payments.approve')}))`);
        out.approvals = { waiting: num(a.n) };
      }

      if (can('staff.manage') || staff.isOwner) {
        const sec = await one(sql`
          select
            (select count(*) from staff_users u where u.status = 'active' and u.mfa_grace_until is not null
               and not exists (select 1 from mfa_factors f where f.principal_type = 'staff' and f.principal_id = u.id and f.confirmed_at is not null))::int as without_mfa,
            (select count(*) from audit_logs where action = 'credentials.reveal' and created_at >= ${day})::int as reveals`);
        out.security = { staffWithoutMfa: num(sec.without_mfa), credentialRevealsToday: num(sec.reveals) };
      }

      return out;
    });
  }

  // ----------------------------------------------------------------- renewals "remind everyone"

  /** At most 2,000 at a time, without those the button already reached today: pressing again takes the next ones. */
  private async expiring(tx: Tx, tenantId: string, window: 'today' | 'tomorrow'): Promise<ReminderTarget[]> {
    const tz = await this.timezone(tx, tenantId);
    const day = sql`(date_trunc('day', now() at time zone ${tz}) at time zone ${tz})`;
    const from = window === 'today' ? sql`now()` : sql`${day} + interval '1 day'`;
    const to = window === 'today' ? sql`${day} + interval '1 day'` : sql`${day} + interval '2 days'`;
    // Read once for everybody: a key made for each customer cannot use the index, which is too slow on a big ISP.
    const notReached = sql`${subscriptions.id}::text not in (select split_part(n.dedupe_key, ':', 2) from notifications n where n.tenant_id = ${tenantId} and n.dedupe_key like ${`manual-remind:%:${nairobiDate(new Date())}`})`;
    return tx
      .select({ sub: subscriptions, phone: customers.phone, fullName: customers.fullName, accountNumber: customers.accountNumber, planName: plans.name })
      .from(subscriptions)
      .innerJoin(customers, eq(customers.id, subscriptions.customerId))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .where(and(eq(subscriptions.tenantId, tenantId), eq(subscriptions.status, 'active'), gt(subscriptions.expiresAt, sql`${from}`), lt(subscriptions.expiresAt, sql`${to}`), sql`${customers.deletedAt} is null`, notReached))
      .orderBy(subscriptions.expiresAt, subscriptions.id)
      .limit(2000);
  }

  /** What "send a reminder to all" would cost, shown before anything is sent. */
  async remindEstimate(staff: StaffPrincipal, window: 'today' | 'tomorrow') {
    const targets = await this.db.tx((tx) => this.expiring(tx, staff.tenantId, window));
    if (!targets.length) return { recipients: 0, segmentsEach: 0, totalSegments: 0, kes: 0, balanceKes: null, balanceWarning: null, sample: null };
    const paybill = await this.reminders.paybillCode(staff.tenantId);
    const sample = await this.reminders.sampleSms(staff.tenantId, targets[0], window === 'today' ? '0d' : '1d', paybill);
    const est = this.credits.estimate(sample, targets.length);
    const { costKes, balanceKes, balanceWarning } = await this.messaging.smsCost(staff.tenantId, 'lifecycle', est.segments, targets.length);
    return {
      recipients: targets.length,
      segmentsEach: est.segments,
      totalSegments: est.totalSegments,
      /** Nothing to pay NetPort when the ISP's own gateway sends it. */
      kes: costKes,
      balanceKes,
      balanceWarning,
      sample,
    };
  }

  async remindAll(staff: StaffPrincipal, window: 'today' | 'tomorrow') {
    const targets = await this.db.tx((tx) => this.expiring(tx, staff.tenantId, window));
    const est = await this.remindEstimate(staff, window);
    // Nobody is charged for SMS when reminders go to the app only.
    if (est.kes && (await this.messaging.remindsBySms(staff.tenantId))) await this.messaging.mustAfford(staff.tenantId, 'lifecycle', est.segmentsEach, est.recipients);
    const paybill = await this.reminders.paybillCode(staff.tenantId);
    const stamp = nairobiDate(new Date());
    let sent = 0;
    let skipped = 0;
    for (const t of targets) {
      // One manual reminder per subscription per day, however often the button is pressed.
      const ok = await this.reminders.remind(staff.tenantId, t, window === 'today' ? '0d' : '1d', paybill, `manual-remind:${t.sub.id}:${stamp}`);
      if (ok) sent++;
      else skipped++;
    }
    return { sent, skipped };
  }

  // ----------------------------------------------------------------- queue (customer service home)

  /** One box for phone, account, name, email, M-Pesa code, MAC, IP or PPPoE username (§7.2). */
  async search(q: string) {
    const term = q.trim();
    const results: { type: string; customerId: string | null; title: string; subtitle: string; matched: string }[] = [];
    await this.db.tx(async (tx) => {
      const rows = async (query: ReturnType<typeof sql>) => (await tx.execute(query)).rows as Row[];
      // A bare 12-digit string is far more likely a phone number than a MAC.
      const looksMac = /^([0-9a-f]{2}[:.-]){5}[0-9a-f]{2}$/i.test(term) || (/^[0-9a-f]{12}$/i.test(term) && /[a-f]/i.test(term));
      const mac = looksMac ? normalizeMac(term) : null;
      const isMac = !!mac;
      const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(term);
      const isReceipt = /^(?=.*\d)(?=.*[a-z])[a-z0-9]{10}$/i.test(term);

      if (isReceipt) {
        for (const r of await rows(sql`
          select p.id, p.customer_id, coalesce(p.amount_received, p.amount) as amount_received, p.status, coalesce(p.provider_receipt, p.claimed_reference) as provider_receipt, p.paid_at, c.full_name, c.account_number
          from payments p left join customers c on c.id = p.customer_id
          where p.provider_receipt = ${term.toUpperCase()} or p.claimed_reference = ${term.toUpperCase()}
          order by p.provider_receipt is null, p.created_at desc limit 5`)) {
          results.push({
            type: 'payment',
            customerId: (r.customer_id as string) ?? null,
            title: `${r.provider_receipt} · KES ${num(r.amount_received)}`,
            subtitle: r.full_name ? `${String(r.full_name)} · ${String(r.account_number)} · ${String(r.status)}` : `Not matched to a customer · ${String(r.status)}`,
            matched: 'M-Pesa code',
          });
        }
      }
      if (isMac) {
        const formatted = mac;
        for (const r of await rows(sql`
          select distinct on (c.id) c.id, c.full_name, c.account_number, s.framed_ip, s.updated_at, ${live('s')} as live
          from radius_sessions s join customers c on c.id = s.customer_id
          where s.calling_station_id = ${formatted} order by c.id, s.updated_at desc limit 5`)) {
          results.push({ type: 'customer', customerId: r.id as string, title: String(r.full_name), subtitle: `${String(r.account_number)} · ${r.live ? 'online now' : 'seen ' + new Date(r.updated_at as string).toLocaleDateString('en-KE')}`, matched: 'Device MAC' });
        }
        for (const r of await rows(sql`
          select c.id, c.full_name, c.account_number, d.label from subscriber_devices d join customers c on c.id = d.customer_id
          where d.mac = ${formatted} limit 5`)) {
          if (!results.some((x) => x.customerId === r.id)) {
            results.push({ type: 'customer', customerId: r.id as string, title: String(r.full_name), subtitle: `${String(r.account_number)} · ${String(r.label ?? 'registered device')}`, matched: 'Device MAC' });
          }
        }
      }
      if (isIp) {
        for (const r of await rows(sql`
          select distinct on (c.id) c.id, c.full_name, c.account_number, ${live('s')} as live
          from radius_sessions s join customers c on c.id = s.customer_id
          where s.framed_ip = ${term} and s.updated_at > now() - interval '7 days' order by c.id, s.updated_at desc limit 5`)) {
          results.push({ type: 'customer', customerId: r.id as string, title: String(r.full_name), subtitle: `${String(r.account_number)} · ${r.live ? 'has this IP now' : 'had this IP recently'}`, matched: 'IP address' });
        }
        for (const r of await rows(sql`
          select c.id, c.full_name, c.account_number from service_accounts a join customers c on c.id = a.customer_id where a.framed_ip = ${term} limit 5`)) {
          if (!results.some((x) => x.customerId === r.id)) {
            results.push({ type: 'customer', customerId: r.id as string, title: String(r.full_name), subtitle: `${String(r.account_number)} · static IP`, matched: 'IP address' });
          }
        }
      }
      if (!isIp) {
        const phone = normalizeKePhone(term);
        const like = `%${term.replace(/[%_\\]/g, (m) => '\\' + m)}%`;
        for (const r of await rows(sql`
          select c.id, c.full_name, c.account_number, c.phone, c.status,
            case when c.phone = ${phone ?? ''} then 'Phone'
                 when lower(c.account_number) = lower(${term}) then 'Account number'
                 when c.email ilike ${like} then 'Email'
                 when c.external_ref = ${term} then 'Old system ID'
                 when exists (select 1 from service_accounts a where a.customer_id = c.id and a.username ilike ${like}) then 'Username'
                 else 'Name' end as matched
          from customers c
          where c.deleted_at is null and (
            c.phone = ${phone ?? ''} or lower(c.account_number) = lower(${term}) or c.full_name ilike ${like}
            or c.email ilike ${like} or c.external_ref = ${term}
            or exists (select 1 from service_accounts a where a.customer_id = c.id and a.username ilike ${like}))
          order by (c.phone = ${phone ?? ''} or lower(c.account_number) = lower(${term})) desc, c.full_name
          limit 10`)) {
          results.push({ type: 'customer', customerId: r.id as string, title: String(r.full_name), subtitle: `${String(r.account_number)} · ${String(r.phone)} · ${String(r.status)}`, matched: String(r.matched) });
        }
      }
    });
    return { query: term, data: results.slice(0, 20) };
  }

  /** Paid in the last 24 h, package live, but no RADIUS session since paying: the CS "why am I offline" list. */
  async paidNotOnline() {
    const rows = await this.db.tx(async (tx) =>
      (
        await tx.execute(sql`
        select c.id, c.full_name, c.account_number, c.phone, p.paid_at, p.amount_received, p.provider_receipt,
               (select max(updated_at) from radius_sessions s where s.customer_id = c.id) as last_seen
        from (select distinct on (customer_id) customer_id, paid_at, amount_received, provider_receipt
              from payments p where ${isIncome()} and paid_at > now() - interval '24 hours' and customer_id is not null
              order by customer_id, paid_at desc) p
        join customers c on c.id = p.customer_id and c.deleted_at is null
        join subscriptions sub on sub.customer_id = c.id and sub.status = 'active' and sub.expires_at > now()
        where exists (select 1 from service_accounts a where a.customer_id = c.id)
          and not exists (select 1 from radius_sessions s where s.customer_id = c.id and s.updated_at >= p.paid_at)
        order by p.paid_at desc limit 25`)
      ).rows as Row[],
    );
    return {
      data: rows.map((r) => ({
        customerId: r.id,
        name: r.full_name,
        accountNumber: r.account_number,
        phone: r.phone,
        paidAt: r.paid_at,
        amount: num(r.amount_received),
        receipt: r.provider_receipt,
        lastSeenAt: r.last_seen ?? null,
      })),
    };
  }
}
