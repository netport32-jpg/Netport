import { Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { lateness } from '../alerts/watch.service';
import { notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { jobRuns } from '../queues/pulse';
import { SCHEDULES } from '../queues/worker.host';

export type ProblemArea = 'payments' | 'sms' | 'email' | 'routers' | 'jobs' | 'sign_in' | 'tax';
export interface Problem {
  key: string;
  area: ProblemArea;
  level: 'urgent' | 'warning';
  /** What failed. Never a password, a message's words, a provider's raw error or a customer's name. */
  title: string;
  since: string | null;
  /** How often, when one fault repeats. */
  times: number | null;
  /** Null when it cannot be told. */
  customers: number | null;
  next: string;
  /** True when it is not this ISP's own fault but touches all of them. */
  everyone?: boolean;
}

/** A fault older than this with nothing new since is history, not a problem. */
const WINDOW_DAYS = 7;
const ROUTER_LATE_MIN = 10;
const STUCK_MIN = 15;
const MANY_FAILED = 10;
const MANY_SHARE = 0.3;
/** A customer who closes the M-Pesa window or has no money is not a fault. */
const CUSTOMERS_OWN = '(cancel|insufficient|balance|wrong pin|timed? ?out|timeout|unreachable|no answer|did not)';

interface Found {
  since: Date | string | null;
  times: number;
  customers: number | null;
  names?: string | null;
}

/**
 * What is wrong at one ISP right now, worst first. Read from the work itself and never stored: a line
 * is there while the newest tries fail and goes by itself after the first good one.
 */
@Injectable()
export class ProblemsService {
  private readonly logger = new Logger(ProblemsService.name);

  constructor(private readonly db: DatabaseService) {}

  async list(tenantId: string): Promise<{ problems: Problem[]; checkedAt: string; notChecked: string[] }> {
    const found = await this.db.withTenant(tenantId, async (tx) => {
      const [isp] = (await tx.execute(sql`select 1 from tenants where id = ${tenantId}`)).rows;
      if (!isp) return null;
      // One connection: one after the other.
      const one = async (q: SQL): Promise<Found> => (await tx.execute(q)).rows[0] as unknown as Found;
      const since = sql`now() - make_interval(days => ${WINDOW_DAYS})`;
      /** Count from the last good one; while many of today's fail, a good one in between does not end it. */
      const from = (lastGood: SQL, bad: SQL, at: SQL) => sql`
        case when count(*) filter (where ${bad} and ${at} > now() - interval '24 hours') >= ${MANY_FAILED}
          and count(*) filter (where ${bad} and ${at} > now() - interval '24 hours') >= ${MANY_SHARE}::numeric * count(*) filter (where ${at} > now() - interval '24 hours')
          then now() - interval '24 hours' else ${lastGood} end`;
      const failedPayment = sql`(p.status = 'failed' and p.approved_by_id is null and coalesce(p.failure_reason, '') !~* ${CUSTOMERS_OWN})`;
      const sms = (channel: 'sms' | 'email', bad: SQL) => sql`
        with good as (select ${from(sql`max(l.created_at) filter (where l.status = 'sent' and l.dlr_status is distinct from 'failed')`, bad, sql`l.created_at`)} as at
          from message_delivery_logs l where l.tenant_id = ${tenantId} and l.channel = ${channel} and l.created_at > ${since})
        select min(l.created_at) as since, count(distinct coalesce(l.message_key, l.id::text))::int as times, count(distinct coalesce(l.customer_id::text, l.to_masked))::int as customers
        from message_delivery_logs l, good where l.tenant_id = ${tenantId} and l.channel = ${channel} and l.created_at > ${since} and l.created_at > coalesce(good.at, '-infinity') and ${bad}`;
      return {
        payments: await one(sql`
          with good as (select ${from(sql`max(p.paid_at) filter (where p.status = 'success')`, failedPayment, sql`p.created_at`)} as at
            from payments p where p.tenant_id = ${tenantId} and p.provider not in ('credit', 'voucher', 'cash') and p.created_at > ${since})
          select min(p.created_at) as since, count(*)::int as times, count(distinct coalesce(p.customer_id::text, p.phone))::int as customers
          from payments p, good where p.tenant_id = ${tenantId} and p.created_at > ${since} and p.created_at > coalesce(good.at, '-infinity') and ${failedPayment}`),
        callbacks: await one(sql`
          with good as (select max(created_at) as at from mpesa_callbacks where tenant_id = ${tenantId} and result in ('accepted', 'duplicate') and created_at > ${since})
          select min(c.created_at) as since, count(*)::int as times, null::int as customers
          from mpesa_callbacks c, good where c.tenant_id = ${tenantId} and c.result in ('rejected', 'error') and c.created_at > ${since} and c.created_at > coalesce(good.at, '-infinity')`),
        smsFailing: await one(sms('sms', sql`(l.status in ('failed', 'unknown') or l.dlr_status = 'failed')`)),
        smsNoBalance: await one(sms('sms', sql`l.status = 'skipped_unpaid'`)),
        emailFailing: await one(sms('email', sql`l.status = 'failed'`)),
        routersOff: await one(sql`
          select min(n.last_heartbeat_at) as since, count(*)::int as times, string_agg(n.name, ', ' order by n.last_heartbeat_at) as names,
            (select count(distinct a.customer_id)::int from service_accounts a join subscriptions s on s.customer_id = a.customer_id and s.status = 'active' and s.expires_at > now()
              where a.tenant_id = ${tenantId} and a.nas_id in (select x.id from nas_devices x where x.tenant_id = ${tenantId} and x.onboarding = 'adopted' and x.blocked_at is null and x.last_heartbeat_at < now() - make_interval(mins => ${ROUTER_LATE_MIN}))) as customers
          from nas_devices n where n.tenant_id = ${tenantId} and n.onboarding = 'adopted' and n.blocked_at is null and n.last_heartbeat_at < now() - make_interval(mins => ${ROUTER_LATE_MIN})`),
        routersTotal: await one(sql`select null as since, count(*)::int as times, null as customers from nas_devices where tenant_id = ${tenantId} and onboarding = 'adopted' and blocked_at is null and last_heartbeat_at is not null`),
        commands: await one(sql`
          select min(c.created_at) as since, count(*)::int as times, count(distinct c.customer_id)::int as customers from access_commands c
          where c.tenant_id = ${tenantId} and c.status = 'failed' and c.created_at > ${since}
            and not exists (select 1 from access_commands n where n.tenant_id = c.tenant_id and n.target_type = c.target_type and n.target_id = c.target_id and n.created_at > c.created_at and n.status in ('applied', 'failed', 'skipped'))`),
        stuck: await one(sql`
          select min(at) as since, count(*)::int as times, count(distinct customer_id)::int as customers from (
            select created_at as at, customer_id from access_commands where tenant_id = ${tenantId} and status in ('queued', 'running') and created_at between ${since} and now() - make_interval(mins => ${STUCK_MIN})
            union all
            select created_at, customer_id from message_delivery_logs where tenant_id = ${tenantId} and status = 'queued' and created_at between ${since} and now() - make_interval(mins => ${STUCK_MIN})) w`),
        webhooks: await one(sql`
          with good as (select endpoint_id, max(created_at) as at from webhook_deliveries where tenant_id = ${tenantId} and status = 'delivered' group by 1)
          select min(w.created_at) as since, count(*)::int as times, null::int as customers from webhook_deliveries w left join good on good.endpoint_id = w.endpoint_id
          where w.tenant_id = ${tenantId} and w.status = 'failed' and w.created_at > ${since} and w.created_at > coalesce(good.at, '-infinity')`),
        taxStopped: await one(sql`select min(connection_problem_at) as since, count(*)::int as times, null::int as customers from tax_sellers where tenant_id = ${tenantId} and mode = 'automatic' and connection_problem is not null`),
        taxRefused: await one(sql`select min(updated_at) as since, count(*)::int as times, count(distinct customer_id)::int as customers from tax_documents where tenant_id = ${tenantId} and environment = 'live' and status = 'refused'`),
        taxLate: await one(sql`select min(created_at) as since, count(*)::int as times, count(distinct customer_id)::int as customers from tax_documents where tenant_id = ${tenantId} and environment = 'live' and status in ('waiting', 'sent') and created_at < now() - interval '1 day'`),
        locked: await one(sql`select min(updated_at) as since, count(*)::int as times, 0 as customers from staff_users where tenant_id = ${tenantId} and locked_until > now()`),
      };
    });
    if (!found) throw notFound('Tenant', 'TENANT_NOT_FOUND');

    const out: Problem[] = [];
    const add = (key: string, area: ProblemArea, level: Problem['level'], f: Found, title: string, next: string) =>
      out.push({ key, area, level, title, since: f.since ? new Date(f.since).toISOString() : null, times: f.times, customers: f.customers, next });
    const some = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
    const f = found;

    if (f.callbacks.times) add('payments.notices', 'payments', 'urgent', f.callbacks, 'M-Pesa tells us about payments, but we cannot accept them', "Compare the ISP's paybill or till and its keys with the Safaricom portal. Then use Missed payments to find the money.");
    // One or two can be anything; from three in a row it is the connection.
    if (f.payments.times >= 3) add('payments.failing', 'payments', 'urgent', f.payments, 'Customer payments keep failing', "Ask the ISP to press Test on its payment account. Wrong or expired keys are the usual cause.");
    if (f.smsNoBalance.times) add('sms.balance', 'sms', 'urgent', f.smsNoBalance, 'SMS are not sent: the message balance is used up', 'Ask the ISP to top up, or add credit for them under Messages.');
    if (f.smsFailing.times >= 3) add('sms.failing', 'sms', 'warning', f.smsFailing, 'SMS keep failing', "Check the ISP's own SMS company if it has one, then NetPort's SMS providers.");
    if (f.emailFailing.times >= 3) add('email.failing', 'email', 'warning', f.emailFailing, 'Emails keep failing', "Check NetPort's email provider, and the ISP's sender name and address.");
    if (f.routersOff.times) {
      const all = f.routersOff.times === f.routersTotal.times;
      const names = (f.routersOff.names ?? '').split(', ').slice(0, 3).join(', ');
      add('routers.offline', 'routers', all || (f.routersOff.customers ?? 0) >= 10 ? 'urgent' : 'warning', { ...f.routersOff, times: 1 }, `${all && f.routersTotal.times > 1 ? `All ${f.routersTotal.times} routers are` : some(f.routersOff.times, 'router is', 'routers are')} offline: ${names}${f.routersOff.times > 3 ? '…' : ''}`, 'Ask the ISP to check power and internet at that place. Nothing at NetPort needs to change if other ISPs are fine.');
    }
    if (f.commands.times) add('routers.commands', 'routers', 'urgent', f.commands, 'A router refused to switch customers on or off', 'Customers may have paid and still be off. Open the router, press Test, then sync it.');
    if (f.stuck.times) add('jobs.stuck', 'jobs', 'urgent', f.stuck, `Work has been waiting for more than ${STUCK_MIN} minutes`, "Check that NetPort's background worker runs in Render.");
    if (f.webhooks.times) add('jobs.webhooks', 'jobs', 'warning', f.webhooks, "The ISP's own system does not take our updates", 'Ask whoever built that system to check its address. The ISP can send missed ones again under Developers.');
    if (f.taxStopped.times) add('tax.stopped', 'tax', 'urgent', f.taxStopped, 'The tax provider does not accept the key of this ISP', 'Tax invoices wait. Ask the ISP to make a new key with the provider and connect it under Tax & eTIMS.');
    if (f.taxRefused.times) add('tax.refused', 'tax', 'warning', f.taxRefused, `KRA refused ${some(f.taxRefused.times, 'tax invoice', 'tax invoices')}`, 'The ISP sees the reason of each one under Tax & eTIMS and can send it again.');
    if (f.taxLate.times) add('tax.late', 'tax', 'warning', f.taxLate, `${some(f.taxLate.times, 'tax invoice has', 'tax invoices have')} waited for more than a day`, 'Look at Tax & eTIMS in the platform: a pause, a first invoice to approve, or the provider is away.');
    if (f.locked.times) add('sign_in.locked', 'sign_in', 'warning', { ...f.locked, times: null as unknown as number }, `${some(f.locked.times, 'team member is', 'team members are')} locked out after wrong passwords`, 'It ends by itself within minutes. If they did not try to sign in, tell the owner: someone may be guessing.');

    const notChecked: string[] = [];
    const late = await this.lateJobs();
    if (late === null) notChecked.push('background jobs');
    else if (late.length) {
      out.push({ key: 'jobs.late', area: 'jobs', level: 'urgent', title: `${some(late.length, 'timed job has', 'timed jobs have')} stopped for all ISPs`, since: new Date(Math.min(...late)).toISOString(), times: null, customers: null, next: "Look for \"Job failed\" in the worker's logs in Render.", everyone: true });
    }
    const rank = (p: Problem) => (p.level === 'urgent' ? 0 : 1);
    out.sort((a, b) => rank(a) - rank(b) || (b.customers ?? 0) - (a.customers ?? 0) || (a.since ?? '').localeCompare(b.since ?? ''));
    return { problems: out, checkedAt: new Date().toISOString(), notChecked };
  }

  /** When each timed job that is late last ran well. Null when that cannot be read. */
  private async lateJobs(): Promise<number[] | null> {
    try {
      const { done } = await jobRuns();
      const now = Date.now();
      return SCHEDULES.flatMap((s) => {
        const at = Number(done[`${s.queue}:${s.name}`]);
        return at && lateness(s.everyMs, at, now) ? [at] : [];
      });
    } catch (err) {
      this.logger.warn({ err }, 'Could not read when the timed jobs last ran');
      return null;
    }
  }
}
