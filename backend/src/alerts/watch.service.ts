import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { readiness, type Check, type Checks } from '../health/readiness';
import { HubClient } from '../network/hub.client';
import { jobRuns } from '../queues/pulse';
import { SCHEDULES } from '../queues/worker.host';
import { AlertsService, type AlertSeverity } from './alerts.service';

const TICK_MS = 30_000;
const MINUTE = 60_000;
/** A restart or a release takes a minute or two; a fault lasts longer. */
const FAILS_BEFORE_ALERT = { database: 2, redis: 2, worker: 4 } as const;
/** Half a minute each: 1 minute is a warning, 2 minutes are urgent. */
const HUB_FAILS = { warning: 2, critical: 4 } as const;
/** After a start or an outage the timed jobs first get time to catch up. */
const SETTLE_MS = 5 * MINUTE;
/** More late jobs than this is one fault, not many. */
const MANY = 3;

const TEXTS: Record<keyof Checks, { title: string; body: string }> = {
  database: {
    title: 'The database does not answer',
    body: 'All ISPs are affected: nobody can sign in and payments wait. First step: open the database in Render and look at its status, storage and connections.',
  },
  redis: {
    title: 'Redis does not answer',
    body: 'All ISPs are affected: messages, reconnections and payment checks wait until it is back. Signing in and payment messages still work. First step: open the Key Value service in Render.',
  },
  worker: {
    title: 'The background worker has stopped',
    body: 'All ISPs are affected: paid customers are not reconnected and messages are not sent. First step: open the logs of the service in Render, then restart it.',
  },
};

/** How late a timed job is. Null = on time. Exported for its test. */
export function lateness(everyMs: number, lastGoodRun: number, now: number): AlertSeverity | null {
  const grace = Math.max(5 * MINUTE, everyMs / 24);
  const late = now - lastGoodRun;
  if (late > Math.max(2 * everyMs + grace, 15 * MINUTE)) return 'critical';
  return late > everyMs + grace ? 'warning' : null;
}

/**
 * The API watches the parts that cannot report their own end: the database, Redis, the worker, its
 * timed jobs and the hubs. NetPort itself stopping is for the outside monitor (docs/ALERTS.md).
 */
@Injectable()
export class WatchService implements OnApplicationShutdown {
  private readonly logger = new Logger(WatchService.name);
  private readonly fails: Record<keyof Checks, number> = { database: 0, redis: 0, worker: 0 };
  private readonly hubFails = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private goodSince: number | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly alerts: AlertsService,
    private readonly hub: HubClient,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const checks = await readiness(this.db);
      const open = await this.alerts.open();
      for (const [name, result] of Object.entries(checks) as [keyof Checks, Check][]) {
        // The worker reports through Redis: without Redis nobody knows how it is.
        if (name === 'worker' && checks.redis === 'fail') continue;
        await this.part(name, result, open);
      }
      await this.hubs(open);
      const good = Object.values(checks).every((c) => c === 'ok');
      this.goodSince = good ? (this.goodSince ?? Date.now()) : null;
      if (this.goodSince && Date.now() - this.goodSince >= SETTLE_MS) await this.jobs(open);
      await this.alerts.sweep();
    } catch (err) {
      this.logger.error({ err }, 'The watch could not finish its round');
    } finally {
      this.busy = false;
    }
  }

  private async part(name: keyof Checks, result: Check, open: Set<string>): Promise<void> {
    const kind = `service.${name}`;
    this.fails[name] = result === 'fail' ? this.fails[name] + 1 : 0;
    if (this.fails[name] >= FAILS_BEFORE_ALERT[name]) await this.alerts.notify({ kind, ...TEXTS[name], severity: 'critical', ends: 'resolve' });
    else if (result === 'ok' && open.has(kind)) await this.alerts.resolve(kind);
  }

  /** Asks each hub itself, so a stopped worker is not blamed on the hubs. */
  private async hubs(open: Set<string>): Promise<void> {
    const hubs = await this.hub.health();
    for (const h of hubs) {
      const key = `service.hub:${h.name}`;
      const fails = h.ok && h.api !== false ? 0 : (this.hubFails.get(h.name) ?? 0) + 1;
      this.hubFails.set(h.name, fails);
      if (fails >= HUB_FAILS.warning) {
        await this.alerts.notify({
          kind: 'service.hub',
          key,
          title: h.ok ? `Hub ${h.name} cannot reach NetPort` : `Hub ${h.name} does not answer`,
          body: `${hubs.length > 1 ? 'Routers use the other hub while that one works.' : 'It is the only hub: new sign-ins at the routers may fail.'} First step: ${h.ok ? 'check the internet connection of this server and the NetPort address in its settings.' : "open this server in the hosting company's dashboard and look whether it runs."}`,
          severity: fails >= HUB_FAILS.critical ? 'critical' : 'warning',
          ends: 'resolve',
        });
      } else if (!fails && open.has(key)) await this.alerts.resolve(key);
    }
    for (const key of open) if (key.startsWith('service.hub:') && !hubs.some((h) => key === `service.hub:${h.name}`)) await this.alerts.resolve(key);
  }

  private async jobs(open: Set<string>): Promise<void> {
    const { done, errors } = await jobRuns();
    const now = Date.now();
    const late = SCHEDULES.flatMap((s) => {
      const job = `${s.queue}:${s.name}`;
      const severity = done[job] ? lateness(s.everyMs, Number(done[job]), now) : null;
      return severity ? [{ job, severity, minutes: Math.round((now - Number(done[job])) / MINUTE), error: errors[job] }] : [];
    });
    const keyOf = (job: string) => `jobs.late:${job}`;
    const stillLate = new Set(late.map((l) => keyOf(l.job)));
    for (const key of open) if (key.startsWith('jobs.late:') && !stillLate.has(key)) await this.alerts.resolve(key);

    if (late.length > MANY) {
      await this.alerts.notify({
        kind: 'jobs.late',
        title: `${late.length} timed jobs are not running`,
        body: `No good run lately: ${late.map((l) => `${l.job} (${l.minutes} min)`).join(', ')}. First step: look for "Job failed" in the worker's logs in Render.`,
        severity: late.some((l) => l.severity === 'critical') ? 'critical' : 'warning',
        ends: 'resolve',
      });
      return;
    }
    if (open.has('jobs.late')) await this.alerts.resolve('jobs.late');
    for (const l of late) {
      await this.alerts.notify({
        kind: 'jobs.late',
        key: keyOf(l.job),
        title: `Timed job ${l.job} is not running`,
        body: `Its last good run was ${l.minutes} minutes ago. ${l.error ? `Last error: ${l.error}` : 'It reported no error.'} First step: look for this job in the worker's logs in Render.`,
        severity: l.severity,
        ends: 'resolve',
      });
    }
  }
}
