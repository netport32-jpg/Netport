import { randomBytes, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { scrubText } from '../common/scrub';
import { env, isStaging } from '../config/env';
import { MessagingService } from '../messaging/messaging.service';
import { SmsSender } from '../messaging/senders';
import { AlertState } from './alert-state';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface AlertPayload {
  /** What sort of fault, e.g. `security.burst`, `stk.failures`, `sms.credit_low`. */
  kind: string;
  title: string;
  /** What happened, who is affected, and the first step to take. */
  body: string;
  severity?: AlertSeverity;
  tenantId?: string | null;
  metadata?: Record<string, unknown>;
  /** One open alert per key (default: the kind). A fault is told once, however often it is reported. */
  key?: string;
  /** `resolve`: the caller reports the end with {@link AlertsService.resolve}. Default: over when it has been quiet for a while. */
  ends?: 'resolve' | 'quiet';
  /** Each one is a separate loss (a payment): every one is sent, and none is ever called over. */
  everyTime?: boolean;
}

/** Signs of someone trying to get in. Ordinary sign-ins and security changes are recorded but never add up to an attack. */
const ATTACK_SIGNS = new Set([
  'security.login_failed',
  'security.login_blocked',
  'security.account_locked',
  'security.mfa_failed',
  'security.step_up_failed',
  'security.session_ended_step_up',
  'security.webhook_anomaly',
]);

/** What is kept about an open alert. The texts are already scrubbed. */
interface OpenAlert {
  kind: string;
  title: string;
  text: string;
  severity: AlertSeverity;
  ends: 'resolve' | 'quiet' | 'never';
  openedAt: number;
  /** Secret part of the "I am on it" link. */
  token: string;
}

type Person = 'first' | 'second';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Another try for an alert that reached nobody. */
const RETRY_AFTER_MS = 5 * MINUTE;

/**
 * Tells the people who run NetPort about faults. One fault: one message, then one when it is over.
 * An urgent one goes to a second person when the first has not confirmed in time.
 * Recipients come from settings only; without any, alerts are only logged.
 *
 * Nothing here may break the work that reports a fault, so no public method ever throws.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);
  private readonly state = new AlertState();
  private readonly quietMs = env.ALERT_COOLDOWN_SECONDS * 1000;
  private readonly escalateMs = env.ALERT_ESCALATE_AFTER_MINUTES * MINUTE;

  constructor(
    private readonly messaging: MessagingService,
    private readonly smsSender: SmsSender,
  ) {}

  private recipients(who: Person) {
    return who === 'first'
      ? { emails: env.ALERT_EMAIL_TO, phone: env.ALERT_SMS_TO }
      : { emails: env.ALERT_SECOND_EMAIL_TO, phone: env.ALERT_SECOND_SMS_TO };
  }

  private reachable(who: Person): boolean {
    const { emails, phone } = this.recipients(who);
    return emails.length > 0 || !!phone;
  }

  /** True when at least one outbound channel is configured. */
  get configured(): boolean {
    return this.reachable('first');
  }

  /** Always logs. Sends when the fault is new, or when a known one has become urgent. */
  async notify(payload: AlertPayload): Promise<void> {
    const severity = payload.severity ?? 'warning';
    this.logger.warn({ ...payload.metadata, tenantId: payload.tenantId, kind: payload.kind }, `[alert:${severity}] ${payload.kind} — ${payload.title}`);
    if (!this.configured) return;
    await this.safely(async () => {
      const now = Date.now();
      const key = payload.everyTime ? `${payload.kind}:${randomUUID()}` : (payload.key ?? payload.kind);
      const alert: OpenAlert = {
        kind: payload.kind,
        title: scrubText(payload.title),
        text: this.describe(payload, severity),
        severity,
        ends: payload.everyTime ? 'never' : (payload.ends ?? 'quiet'),
        openedAt: now,
        token: randomBytes(16).toString('hex'),
      };
      await this.state.set('seen', key, String(now));
      const isNew = await this.state.claim('open', key, JSON.stringify(alert));
      const nowUrgent = severity === 'critical' && (await this.state.claim('urgent', key, String(now)));
      if (!isNew && !nowUrgent) return;
      if (!isNew) {
        // Worse than when it was told: it needs a new answer, and its text says why.
        await this.state.set('open', key, JSON.stringify(alert));
        await this.state.drop('ack', key);
        await this.state.drop('told', key);
      }
      await this.tellFirst(key, alert);
      if (severity === 'critical' && this.escalateMs === 0) await this.tellSecond(key, alert);
    });
  }

  /** The fault is over: tells everybody who heard of it, once. Does nothing when no such alert is open. */
  async resolve(key: string): Promise<void> {
    await this.safely(async () => {
      if (await this.state.has('open', key)) await this.end(key, 'Solved', 'The check is good again. Nothing more to do unless it comes back.');
    });
  }

  /** Keys of the alerts that are open now. */
  async open(): Promise<Set<string>> {
    return new Set((await this.state.all('open')).keys());
  }

  /** From the link in an urgent alert: somebody is on it, so the second person is not called. */
  async acknowledge(token: string): Promise<boolean> {
    for (const [key, alert] of await this.openAlerts()) {
      if (alert.token !== token) continue;
      await this.state.claim('ack', key, String(Date.now()));
      this.logger.log({ kind: alert.kind }, 'Alert confirmed');
      return true;
    }
    return false;
  }

  async isOpenToken(token: string): Promise<boolean> {
    return [...(await this.openAlerts()).values()].some((a) => a.token === token);
  }

  /** Every half minute (WatchService): second person, unsent alerts, and faults that went quiet. */
  async sweep(): Promise<void> {
    if (!this.configured) return;
    await this.safely(async () => {
      const now = Date.now();
      const [alerts, seen, urgent, tried, told, second, ack] = await Promise.all([
        this.openAlerts(),
        this.state.all('seen'),
        this.state.all('urgent'),
        this.state.all('tried'),
        this.state.all('told'),
        this.state.all('second'),
        this.state.all('ack'),
      ]);
      for (const [key, alert] of alerts) {
        const quietFor = now - Number(seen.get(key) ?? alert.openedAt);
        if (alert.ends === 'quiet' && quietFor >= this.quietMs) {
          await this.end(key, 'No longer happening', `No new case for ${Math.round(quietFor / MINUTE)} minutes. Cases already reported may still need a person.`);
          continue;
        }
        const lastTry = Number(tried.get(key) ?? alert.openedAt);
        if (!told.has(key) && now - lastTry >= RETRY_AFTER_MS) await this.tellFirst(key, alert);
        const since = urgent.get(key);
        if (since && !ack.has(key) && !second.has(key) && now - Number(since) >= this.escalateMs) await this.tellSecond(key, alert);
        // A separate loss is dealt with by a person; a check that no longer reports was removed.
        if (alert.ends !== 'quiet' && quietFor >= DAY && (told.has(key) || quietFor >= 7 * DAY)) await this.state.close(key);
      }
    });
  }

  /** Call on each `security.*` audit write to detect credential-stuffing bursts. */
  async noteSecurityEvent(action: string, tenantId?: string | null): Promise<void> {
    if (!ATTACK_SIGNS.has(action)) return;
    const count = await this.burst('security', env.ALERT_SECURITY_BURST_WINDOW_SECONDS, env.ALERT_SECURITY_BURST_THRESHOLD);
    if (!count) return;
    await this.notify({
      kind: 'security.burst',
      title: `Security event burst (${count} in window)`,
      body: `Saw ${count} security events (latest: ${action}) within ${env.ALERT_SECURITY_BURST_WINDOW_SECONDS}s. Check /platform/security and consider enabling Turnstile.`,
      severity: 'critical',
      tenantId,
      metadata: { count, action },
    });
  }

  /** Call when STK push/query/reconcile fails repeatedly. */
  async noteStkFailure(reason: string, tenantId?: string | null): Promise<void> {
    const count = await this.burst('stk', env.ALERT_STK_FAILURE_WINDOW_SECONDS, env.ALERT_STK_FAILURE_THRESHOLD);
    if (!count) return;
    await this.notify({
      kind: 'stk.failures',
      title: `STK / reconcile failure spike (${count})`,
      body: `${count} STK or reconcile failures within ${env.ALERT_STK_FAILURE_WINDOW_SECONDS}s. Latest: ${reason}`,
      severity: 'critical',
      tenantId,
      metadata: { count, reason },
    });
  }

  /** Call when Africa's Talking balance or prepaid SMS credits are low. The caller limits how often. */
  async noteSmsCreditLow(detail: string, tenantId?: string | null): Promise<void> {
    await this.notify({
      kind: 'sms.credit_low',
      title: 'SMS credit / AT balance low',
      body: detail,
      severity: 'warning',
      tenantId,
      everyTime: true,
    });
  }

  /** Hook used by MessagingCreditsService when prepaid balance crosses the low threshold. */
  async notifyLowSmsBalance(tenantId: string, balanceAfter: number, lowThreshold: number): Promise<void> {
    await this.noteSmsCreditLow(
      `Tenant ${tenantId} SMS credit balance is ${balanceAfter} segments (threshold ${lowThreshold}).`,
      tenantId,
    );
  }

  /** Counts one case; returns the number once it reaches the limit, and starts again. */
  async burst(name: string, windowSeconds: number, limit: number): Promise<number> {
    const count = await this.state.count(name, windowSeconds * 1000);
    if (count < limit) return 0;
    await this.state.resetCount(name);
    return count;
  }

  private describe(p: AlertPayload, severity: AlertSeverity): string {
    const lines = [
      p.title,
      p.body,
      [
        `Kind: ${p.kind}`,
        `Severity: ${severity}`,
        p.tenantId ? `Tenant: ${p.tenantId}` : null,
        p.metadata ? `Meta: ${JSON.stringify(p.metadata)}` : null,
        `Time: ${new Date(Date.now()).toISOString()}`,
      ]
        .filter(Boolean)
        .join('\n'),
      'See /platform/security and Render logs for detail.',
    ];
    return scrubText(lines.join('\n\n'));
  }

  private async openAlerts(): Promise<Map<string, OpenAlert>> {
    return new Map([...(await this.state.all('open'))].map(([key, json]) => [key, JSON.parse(json) as OpenAlert]));
  }

  private async tellFirst(key: string, alert: OpenAlert): Promise<void> {
    await this.state.set('tried', key, String(Date.now()));
    if (await this.send('first', alert)) await this.state.claim('told', key, String(Date.now()));
  }

  private async tellSecond(key: string, alert: OpenAlert): Promise<void> {
    if (!this.reachable('second') || !(await this.state.claim('second', key, String(Date.now())))) return;
    // Reached nobody: leave it open, so the next sweep tries again.
    if (!(await this.send('second', alert))) await this.state.drop('second', key);
  }

  private async end(key: string, word: string, text: string): Promise<void> {
    const alert = (await this.openAlerts()).get(key);
    const [first, second] = [await this.state.has('told', key), await this.state.has('second', key)];
    if (!alert || !(await this.state.close(key))) return;
    this.logger.log({ kind: alert.kind }, `[alert:over] ${alert.title}`);
    const minutes = Math.max(1, Math.round((Date.now() - alert.openedAt) / MINUTE));
    const over = { ...alert, token: undefined, title: `${word}: ${alert.title}`, text: `${word}: ${alert.title}\n\n${text}\n\nIt was open for ${minutes} minutes.` };
    if (first) await this.send('first', over);
    if (second) await this.send('second', over);
  }

  /** By email and SMS. True when at least one of them was accepted. */
  private async send(who: Person, alert: Omit<OpenAlert, 'token'> & { token?: string }): Promise<boolean> {
    const { emails, phone } = this.recipients(who);
    const label = `NetPort${isStaging ? ' STAGING' : ''}`;
    const link = alert.token && alert.severity === 'critical' ? `${env.API_PUBLIC_URL.replace(/\/$/, '')}/alerts/${alert.token}` : null;
    const text = link ? `${alert.text}\n\n${who === 'first' ? 'Open this link to say you are on it, or the second person is told' : 'The first person has not confirmed. Open this link to say you are on it'}:\n${link}` : alert.text;
    let reached = false;
    for (const to of emails) {
      try {
        await this.messaging.sendEmailNow({ to, subject: `[${label} ${alert.severity.toUpperCase()}] ${alert.title}`, text });
        reached = true;
      } catch (err) {
        this.logger.error({ err, kind: alert.kind }, 'Failed to send alert email');
      }
    }
    if (phone) {
      const room = 160 - (link ? link.length + 1 : 0);
      const sms = `${`${label} ${alert.severity}: ${alert.title}`.slice(0, room)}${link ? ` ${link}` : ''}`;
      try {
        // The normal route needs the database, which may be the thing that is broken.
        await this.messaging.sendSmsNow(phone, sms, null, { messageClass: 'platform', platformPaid: true }).catch(() => this.smsSender.send({ to: phone, message: sms }));
        reached = true;
      } catch (err) {
        this.logger.error({ err, kind: alert.kind }, 'Failed to send alert SMS');
      }
    }
    return reached;
  }

  private async safely(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.logger.error({ err }, 'Alerting failed');
    }
  }
}
