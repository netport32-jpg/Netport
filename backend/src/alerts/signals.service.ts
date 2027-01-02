import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { getRedis } from '../infra/redis';
import { AlertsService, type AlertPayload, type AlertSeverity } from './alerts.service';
import { errorRate, takeWindow } from './server-errors';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ROUND_MS = 5 * MINUTE;
/** Watching must never load a busy database: a question that takes longer is given up. */
const QUERY_LIMIT_MS = 3_000;
/** One good round may be chance. */
const GOOD_BEFORE_END = 2;
const BLIND_AFTER = 3;

/** As in MpesaCallbacksService.retryUnfinished: after this many tries it stops and reports the loss itself. */
const CALLBACK_TRIES = 12;
const CALLBACK_RETRY_DAYS = 3;

/** An ISP's hour is busy when it had this many payments in it on at least 26 of the last 28 days (9 in 10). */
const BUSY_PAYMENTS = 10;
const BUSY_DAYS = 26;
/** More quiet ISPs than this is one fault, not many. */
const MANY = 3;

const MESSAGES_WINDOW_MIN = 30;
const MIN_FAILED_MESSAGES = 10;

const ROUTER_LATE_MIN = 5;
/** A hub reports every 5 minutes, so a connection may look this old when all is well. */
const HANDSHAKE_LATE_MS = 10 * MINUTE;
const HUB_REPORT_FRESH_MIN = 12;
/** Silent for longer than this: the router is gone, which is not news. */
const ROUTER_GONE_DAYS = 7;
const MIN_ROUTERS = 3;

type Told = AlertPayload & { ends: 'resolve' };
/** `still`: open alerts whose end cannot be seen yet. Everything else that is open and not told again is over. */
interface Finding {
  tell: Told[];
  still?: (key: string) => boolean;
}
interface Check {
  name: string;
  /** Owns the open alerts with this key, and those starting with it and a colon. */
  kind: string;
  run: (now: number) => Promise<Finding>;
}

const NOTHING: Finding = { tell: [] };
const UNKNOWN: Finding = { tell: [], still: () => true };
const level = (share: number, warning: number, critical: number): AlertSeverity | null => (share >= critical ? 'critical' : share >= warning ? 'warning' : null);
const percent = (share: number) => `${Math.round(share * 100)}%`;

/**
 * Faults that only the data shows, looked for every 5 minutes: WatchService asks "does it run?",
 * this asks "does it do its work?". Each check only reads, in its own short transaction, and one
 * that fails does not stop the others. The rules are described in docs/ALERTS.md.
 */
@Injectable()
export class SignalsService implements OnApplicationShutdown {
  private readonly logger = new Logger(SignalsService.name);
  private readonly good = new Map<string, number>();
  private readonly failed = new Map<string, number>();
  private readonly memory = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private routersLateBefore = false;

  private readonly checks: Check[] = [
    { name: 'payment messages', kind: 'payments.waiting', run: (now) => this.waitingPayments(now) },
    { name: 'ISPs without payments', kind: 'payments.quiet', run: (now) => this.quietIsps(now) },
    { name: 'failed messages', kind: 'messages.failing', run: (now) => this.failingMessages(now) },
    { name: 'routers', kind: 'routers.silent', run: (now) => this.silentRouters(now) },
    { name: 'server errors', kind: 'service.errors', run: (now) => this.serverErrors(now) },
    { name: 'database storage', kind: 'database.storage', run: () => this.storage() },
    { name: 'database connections', kind: 'database.connections', run: () => this.connections() },
  ];

  constructor(
    private readonly db: DatabaseService,
    private readonly alerts: AlertsService,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.round(), ROUND_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  async round(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const open = await this.alerts.open();
      for (const check of this.checks) {
        try {
          await this.settle(check, await check.run(now), open);
          this.failed.delete(check.name);
        } catch (err) {
          this.failed.set(check.name, (this.failed.get(check.name) ?? 0) + 1);
          this.logger.warn({ check: check.name, err: (err as Error).message }, 'A check could not run');
        }
      }
      const blind = [...this.failed].filter(([, times]) => times >= BLIND_AFTER).map(([name]) => name);
      const tell: Told[] = blind.length
        ? [
            {
              kind: 'watch.blind',
              title: 'NetPort cannot watch everything',
              body: `These checks did not work for 15 minutes: ${blind.join(', ')}. A fault there would not be reported. First step: look for "A check could not run" in the logs in Render.`,
              severity: 'warning',
              ends: 'resolve',
            },
          ]
        : [];
      await this.settle({ kind: 'watch.blind' }, { tell }, open);
    } catch (err) {
      this.logger.error({ err }, 'The slow watch could not finish its round');
    } finally {
      this.busy = false;
    }
  }

  /** Tells what is wrong now, and ends what has been right for two rounds. */
  private async settle({ kind }: Pick<Check, 'kind'>, { tell, still }: Finding, open: Set<string>): Promise<void> {
    const wrong = new Set(tell.map((t) => t.key ?? t.kind));
    for (const payload of tell) await this.alerts.notify(payload);
    for (const key of open) {
      if (key !== kind && !key.startsWith(`${kind}:`)) continue;
      const goodRounds = wrong.has(key) || still?.(key) ? 0 : (this.good.get(key) ?? 0) + 1;
      this.good.set(key, goodRounds);
      if (goodRounds < GOOD_BEFORE_END) continue;
      this.good.delete(key);
      await this.alerts.resolve(key);
    }
  }

  /** Questions across all ISPs: read only, and stopped when slow. */
  read<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.asSystem(async (tx) => {
      // security-check: a fixed number from this file
      await tx.execute(sql.raw(`set local transaction_read_only = on; set local statement_timeout = ${QUERY_LIMIT_MS}`));
      return work(tx);
    });
  }

  private async rows<T>(query: SQL): Promise<T[]> {
    return (await this.read((tx) => tx.execute(query))).rows as T[];
  }

  /** Small notes that must survive a restart. Without Redis this server remembers for itself. */
  private async recall<T extends object>(name: string): Promise<T> {
    const shared = await Promise.resolve(getRedis()?.get(`netport:watch:${name}`)).catch(() => null);
    return JSON.parse(shared ?? this.memory.get(name) ?? '{}') as T;
  }

  private async remember(name: string, value: object): Promise<void> {
    const json = JSON.stringify(value);
    this.memory.set(name, json);
    await Promise.resolve(getRedis()?.set(`netport:watch:${name}`, json)).catch(() => null);
  }

  // ------------------------------------------------------------- payments

  /**
   * Messages that are stored but not finished. One the retry has given up was already reported as
   * lost: it opens no alert here, but it is no reason to call an open one solved either.
   */
  private async waitingPayments(now: number): Promise<Finding> {
    const at = new Date(now).toISOString();
    const [r] = await this.rows<{ waiting: number; isps: number; stuck: number; given_up: number; minutes: number | null }>(
      sql`
        select count(*) filter (where not given_up)::int as waiting,
          count(distinct tenant_id) filter (where not given_up)::int as isps,
          count(*) filter (where not given_up and (attempts >= ${CALLBACK_TRIES} or account_id is null or created_at < ${at}::timestamptz - make_interval(days => ${CALLBACK_RETRY_DAYS})))::int as stuck,
          count(*) filter (where given_up)::int as given_up,
          (extract(epoch from ${at}::timestamptz - min(created_at) filter (where not given_up)) / 60)::float8 as minutes
        from (
          select tenant_id, account_id, attempts, created_at, (result = 'error' and attempts >= ${CALLBACK_TRIES}) as given_up
          from mpesa_callbacks
          where result in ('received', 'error') and kind in ('stk', 'c2b_confirmation')
            and created_at < ${at}::timestamptz - interval '5 minutes' and created_at > ${at}::timestamptz - interval '30 days'
        ) m`,
    );
    if (!r.waiting) return r.given_up ? UNKNOWN : NOTHING;
    const minutes = Math.round(r.minutes ?? 0);
    return {
      tell: [
        {
          kind: 'payments.waiting',
          title: `${r.waiting} M-Pesa payment message${r.waiting === 1 ? '' : 's'} not processed`,
          body: `The oldest has waited ${minutes} minutes; ${r.isps} ISP${r.isps === 1 ? ' is' : 's are'} affected. These customers may have paid and still be offline.${r.stuck ? ` ${r.stuck} of them will not be tried again: a person must credit them.` : ' NetPort keeps trying.'} First step: check that the job payments:sweep runs, then look for "callback processing failed" in the logs in Render.`,
          severity: (r.minutes ?? 0) >= 10 ? 'critical' : 'warning',
          ends: 'resolve',
        },
      ],
    };
  }

  /**
   * An ISP is reported when it is silent in a time of day that is always busy for it. From then on
   * only a new payment ends it, not the end of the busy hour. Cash and imported payments do not count.
   */
  private async quietIsps(now: number): Promise<Finding> {
    const at = new Date(now).toISOString();
    const live = sql`p.tenant_id = t.id and p.status = 'success' and p.method in ('stk', 'c2b', 'checkout')`;
    const busyDays = (minutes: number) => sql`(
      select count(*) from generate_series(1, 28) d where (
        select count(*) from (
          select 1 from payments p where ${live}
            and p.paid_at > ${at}::timestamptz - make_interval(hours => 24 * d, mins => ${minutes})
            and p.paid_at <= ${at}::timestamptz - make_interval(hours => 24 * d)
          limit ${BUSY_PAYMENTS}) x) >= ${BUSY_PAYMENTS})::int`;
    const silent = await this.rows<{ id: string; minutes: number; half_hour: number; hour: number }>(
      sql`
        select t.id, (extract(epoch from ${at}::timestamptz - l.paid_at) / 60)::float8 as minutes, ${busyDays(30)} as half_hour, ${busyDays(60)} as hour
        from tenants t
        cross join lateral (
          select p.paid_at from payments p where ${live} and p.paid_at > ${at}::timestamptz - interval '29 days'
          order by p.paid_at desc limit 1) l
        where t.demo_since is null and t.status in ('trial', 'active', 'past_due') and l.paid_at <= ${at}::timestamptz - interval '30 minutes'`,
    );
    const before = await this.recall<Record<string, { at: number; severity: AlertSeverity }>>('quiet');
    const quiet: typeof before = {};
    const minutesOf = new Map(silent.map((s) => [s.id, Math.round(s.minutes)]));
    for (const s of silent) {
      const known = before[s.id] && now - s.minutes * MINUTE < before[s.id].at ? before[s.id] : null;
      const severity = s.minutes >= 60 && s.hour >= BUSY_DAYS ? 'critical' : s.half_hour >= BUSY_DAYS ? 'warning' : null;
      if (severity || known) quiet[s.id] = { at: known?.at ?? now, severity: known?.severity === 'critical' ? 'critical' : (severity ?? known!.severity) };
    }
    if (Object.keys(before).length || Object.keys(quiet).length) await this.remember('quiet', quiet);

    const ids = Object.keys(quiet);
    const step = 'First step: check the M-Pesa status page, then the failed payments on this ISP\'s page.';
    if (ids.length > MANY) {
      return {
        tell: [
          {
            kind: 'payments.quiet',
            title: `${ids.length} ISPs receive no payments`,
            body: `Each normally has at least ${BUSY_PAYMENTS} payments in this time of day and now has none for 30 minutes or more. So many together points to M-Pesa or to NetPort, not to one ISP. First step: check the M-Pesa status page, then "callback" in the logs in Render. ISPs: ${ids.slice(0, 20).join(', ')}`,
            severity: ids.some((id) => quiet[id].severity === 'critical') ? 'critical' : 'warning',
            ends: 'resolve',
          },
        ],
        still: (key) => ids.some((id) => key.endsWith(`:${id}`)),
      };
    }
    return {
      tell: ids.map((id) => ({
        kind: 'payments.quiet',
        key: `payments.quiet:${id}`,
        tenantId: id,
        title: `An ISP has had no payment for ${minutesOf.get(id)} minutes`,
        body: `It normally has at least ${BUSY_PAYMENTS} in this time of day. ${step}`,
        severity: quiet[id].severity,
        ends: 'resolve',
      })),
    };
  }

  // ------------------------------------------------------------- messages

  /** Counted per message, not per try: one that arrived by a second route did not fail. */
  private async failingMessages(now: number): Promise<Finding> {
    const since = new Date(now - MESSAGES_WINDOW_MIN * MINUTE).toISOString();
    const columns = sql`l.tenant_id, l.channel, coalesce(l.message_key, l.message_class || l.to_masked) as message, (l.status = 'sent' and l.dlr_status is distinct from 'failed') as arrived`;
    const counts = await this.rows<{ channel: string; total: number; failed: number; isps: number }>(
      sql`
        with tries as (
          select x.* from tenants t cross join lateral (
            select ${columns} from message_delivery_logs l where l.tenant_id = t.id and l.created_at > ${since}::timestamptz and l.status in ('sent', 'failed')) x
          union all
          select ${columns} from message_delivery_logs l where l.tenant_id is null and l.created_at > ${since}::timestamptz and l.status in ('sent', 'failed')
          union all
          select c.tenant_id, 'whatsapp', m.id::text, m.delivery_status not in ('failed', 'undelivered')
          from tenants t
          join assistant_conversations c on c.tenant_id = t.id and c.status in ('agent', 'waiting', 'human', 'closed') and c.last_message_at > ${since}::timestamptz
          join assistant_messages m on m.conversation_id = c.id and m.created_at > ${since}::timestamptz
          where c.channel = 'whatsapp' and m.author in ('agent', 'staff') and m.delivery_status is not null
        ), messages as (
          select tenant_id, channel, message, bool_or(arrived) as arrived from tries group by 1, 2, 3
        )
        select channel, count(*)::int as total, count(*) filter (where not arrived)::int as failed,
          count(distinct tenant_id) filter (where not arrived)::int as isps
        from messages group by channel`,
    );
    const names: Record<string, string> = { sms: 'SMS', email: 'emails', whatsapp: 'WhatsApp messages' };
    const tell: Told[] = [];
    for (const c of counts) {
      const severity = c.failed >= MIN_FAILED_MESSAGES ? level(c.failed / c.total, 0.1, 0.5) : null;
      if (!severity) continue;
      tell.push({
        kind: 'messages.failing',
        key: `messages.failing:${c.channel}`,
        title: `${percent(c.failed / c.total)} of ${names[c.channel] ?? c.channel} fail`,
        body: `${c.failed} of ${c.total} in the last ${MESSAGES_WINDOW_MIN} minutes did not go out; ${c.isps} ISP${c.isps === 1 ? ' is' : 's are'} affected. Sign-in codes and payment notices may be missing. First step: check the provider's status page and credit${c.isps === 1 ? ', and this ISP\'s own gateway' : ''}.`,
        severity,
        ends: 'resolve',
      });
    }
    // Nothing went out: nobody knows whether it would work.
    const works = new Set(counts.filter((c) => c.total > c.failed).map((c) => `messages.failing:${c.channel}`));
    return { tell, still: (key) => !works.has(key) };
  }

  // ------------------------------------------------------------- routers

  /**
   * Routers silent together: a quarter of all by their check-ins, or a quarter of one hub's by its
   * own report. One alert, and only after two rounds, so an outage of NetPort itself is not blamed on them.
   */
  private async silentRouters(now: number): Promise<Finding> {
    const at = new Date(now).toISOString();
    const [all] = await this.rows<{ total: number; late: number; isps: number }>(
      sql`
        select count(*)::int as total, count(*) filter (where late)::int as late, count(distinct tenant_id) filter (where late)::int as isps from (
          select n.tenant_id, n.last_heartbeat_at < ${at}::timestamptz - make_interval(mins => ${ROUTER_LATE_MIN}) as late
          from nas_devices n join tenants t on t.id = n.tenant_id
          where n.onboarding = 'adopted' and n.blocked_at is null and t.demo_since is null and t.status in ('trial', 'active', 'past_due')
            and n.last_heartbeat_at > ${at}::timestamptz - make_interval(days => ${ROUTER_GONE_DAYS})
        ) r`,
    );
    const hubs = await this.hubs(now);
    const many = (late: number, total: number) => late >= MIN_ROUTERS && late / total >= 0.25;
    const lost = hubs.filter((h) => h.fresh && many(h.late, h.total));
    const allLate = many(all.late, all.total);
    const unseen = new Set(hubs.filter((h) => !h.fresh).map((h) => `routers.silent:${h.name}`));
    const still = (key: string) => unseen.has(key) || lost.some((h) => key === `routers.silent:${h.name}`);

    const before = this.routersLateBefore;
    this.routersLateBefore = allLate || lost.length > 0;
    if (!this.routersLateBefore) return { tell: [], still };
    if (!before) return UNKNOWN;
    if (allLate || lost.length > 1) {
      return {
        tell: [
          {
            kind: 'routers.silent',
            title: allLate ? `${all.late} of ${all.total} routers are silent` : `Routers of ${lost.length} hubs are silent`,
            body: `${allLate ? `They have not checked in for ${ROUTER_LATE_MIN} minutes; ${all.isps} ISP${all.isps === 1 ? ' is' : 's are'} affected. ` : ''}${lost.map((h) => `Hub ${h.name}: ${h.late} of ${h.total} lost their connection. `).join('')}First step: check the hubs, then ask an affected ISP about power and internet.`,
            severity: 'critical',
            ends: 'resolve',
          },
        ],
        still,
      };
    }
    const [h] = lost;
    return {
      tell: [
        {
          kind: 'routers.silent',
          key: `routers.silent:${h.name}`,
          title: `${h.late} of ${h.total} routers lost hub ${h.name}`,
          body: `The hub answers, but these routers no longer connect to it. Customers can still sign in where another hub works. First step: check that this hub's tunnel runs and that its port is open.`,
          severity: 'critical',
          ends: 'resolve',
        },
      ],
      still,
    };
  }

  /**
   * How many routers each hub has lost. A restarted hub no longer knows earlier connections, so the
   * last one of each router is remembered here. A router that never connected is not counted.
   */
  private async hubs(now: number): Promise<{ name: string; fresh: boolean; total: number; late: number }[]> {
    const reports = await this.rows<{ name: string; at: number; report: { publicKey: string; handshakeAt: string | null }[] | null }>(
      sql`select name, (extract(epoch from reported_at) * 1000)::float8 as at,
            case when reported_at > ${new Date(now - HUB_REPORT_FRESH_MIN * MINUTE).toISOString()}::timestamptz then report end as report
          from router_hubs where reported_at is not null`,
    );
    const out = [];
    for (const { name, at, report } of reports) {
      if (!report) {
        out.push({ name, fresh: false, total: 0, late: 0 });
        continue;
      }
      const before = await this.recall<Record<string, number>>(`hub:${name}`);
      const last: Record<string, number> = {};
      for (const p of report) {
        const seen = Math.max(before[p.publicKey] ?? 0, p.handshakeAt ? Date.parse(p.handshakeAt) : 0);
        if (at - seen < ROUTER_GONE_DAYS * DAY) last[p.publicKey] = seen;
      }
      await this.remember(`hub:${name}`, last);
      const times = Object.values(last);
      out.push({ name, fresh: true, total: times.length, late: times.filter((t) => at - t > HANDSHAKE_LATE_MS).length });
    }
    return out;
  }

  // ------------------------------------------------------------- server and database

  private async serverErrors(now: number): Promise<Finding> {
    const answers = await takeWindow(now);
    const rate = errorRate(answers);
    if (rate !== 'bad') return rate === 'good' ? NOTHING : UNKNOWN;
    return {
      tell: [
        {
          kind: 'service.errors',
          title: `${percent(answers.failed / answers.total)} of requests fail`,
          body: `${answers.failed} of ${answers.total} answers in the last 5 minutes were server errors. First step: look for "Unhandled error" in the logs in Render. If it began with a release, undo the release.`,
          severity: 'critical',
          ends: 'resolve',
        },
      ],
    };
  }

  private async storage(): Promise<Finding> {
    if (!env.DATABASE_STORAGE_GB) return NOTHING;
    const [{ bytes }] = await this.rows<{ bytes: number }>(sql`select pg_database_size(current_database())::float8 as bytes`);
    const share = bytes / (env.DATABASE_STORAGE_GB * 1e9);
    return this.load('database.storage', share, 'The database is', 'full', 'When it is full, nothing can be saved, payments included. First step: open the database in Render and choose more storage.');
  }

  private async connections(): Promise<Finding> {
    const [{ share }] = await this.rows<{ share: number }>(
      sql`select (select sum(numbackends) from pg_stat_database)::float8 / (current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int) as share`,
    );
    return this.load('database.connections', share, 'Database connections are', 'used', 'When none is left, requests fail. First step: open the database in Render and look for old servers that are still connected, then restart them.');
  }

  private load(kind: string, share: number, what: string, word: string, body: string): Finding {
    const severity = level(share, 0.7, 0.85);
    return severity ? { tell: [{ kind, title: `${what} ${percent(share)} ${word}`, body: `All ISPs would be affected. ${body}`, severity, ends: 'resolve' }] } : NOTHING;
  }
}
