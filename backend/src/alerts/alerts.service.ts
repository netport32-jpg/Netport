import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';
import { MessagingService } from '../messaging/messaging.service';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface AlertPayload {
  /** Stable key for dedupe / burst windows, e.g. `security.burst`, `stk.failures`, `sms.credit_low`. */
  kind: string;
  title: string;
  body: string;
  severity?: AlertSeverity;
  tenantId?: string | null;
  metadata?: Record<string, unknown>;
  /** Skip the cooldown: each one is a separate loss (a payment), so none may be swallowed. */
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

/**
 * Minimal outbound alert dispatcher for platform ops.
 * Other modules call {@link AlertsService.notify}; email goes via platform SMTP.
 * Optional SMS when `ALERT_SMS_TO` is set (uses platform SMS provider — costs AT credits).
 *
 * Burst / spike helpers ({@link noteSecurityEvent}, {@link noteStkFailure}, {@link noteSmsCreditLow})
 * are the hooks another agent can call without knowing email plumbing.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);
  private readonly emailTo = env.ALERT_EMAIL_TO;
  private readonly smsTo = env.ALERT_SMS_TO;
  private readonly securityWindowMs = env.ALERT_SECURITY_BURST_WINDOW_SECONDS * 1000;
  private readonly securityThreshold = env.ALERT_SECURITY_BURST_THRESHOLD;
  private readonly stkWindowMs = env.ALERT_STK_FAILURE_WINDOW_SECONDS * 1000;
  private readonly stkThreshold = env.ALERT_STK_FAILURE_THRESHOLD;
  private readonly cooldownMs = env.ALERT_COOLDOWN_SECONDS * 1000;

  private readonly securityHits: number[] = [];
  private readonly stkHits: number[] = [];
  private readonly lastSent = new Map<string, number>();

  constructor(private readonly messaging: MessagingService) {}

  /** True when at least one outbound channel is configured. */
  get configured(): boolean {
    return this.emailTo.length > 0 || !!this.smsTo;
  }

  /**
   * Send (or log) an alert. Always logs; emails when `ALERT_EMAIL_TO` is set;
   * optional SMS when `ALERT_SMS_TO` is set. Cooldown per `kind` avoids pager storms.
   */
  async notify(payload: AlertPayload): Promise<void> {
    const severity = payload.severity ?? 'warning';
    const line = `[alert:${severity}] ${payload.kind} — ${payload.title}`;
    this.logger.warn({ ...payload.metadata, tenantId: payload.tenantId, kind: payload.kind }, line);

    if (!this.configured) return;
    if (!payload.everyTime && this.inCooldown(payload.kind)) {
      this.logger.debug({ kind: payload.kind }, 'Alert suppressed (cooldown)');
      return;
    }

    const text = [
      payload.title,
      '',
      payload.body,
      '',
      `Kind: ${payload.kind}`,
      `Severity: ${severity}`,
      payload.tenantId ? `Tenant: ${payload.tenantId}` : null,
      payload.metadata ? `Meta: ${JSON.stringify(payload.metadata)}` : null,
      '',
      `Time: ${new Date().toISOString()}`,
      'See /platform/security and Render logs for detail.',
    ]
      .filter(Boolean)
      .join('\n');

    this.lastSent.set(payload.kind, Date.now());

    for (const to of this.emailTo) {
      try {
        await this.messaging.sendEmailNow({
          to,
          subject: `[NetPort ${severity.toUpperCase()}] ${payload.title}`,
          text,
        });
      } catch (err) {
        this.logger.error({ err, to, kind: payload.kind }, 'Failed to send alert email');
      }
    }

    if (this.smsTo) {
      try {
        const sms = `NetPort ${severity}: ${payload.title}`.slice(0, 160);
        await this.messaging.sendSmsNow(this.smsTo, sms, null, { messageClass: 'platform', platformPaid: true });
      } catch (err) {
        this.logger.error({ err, kind: payload.kind }, 'Failed to send alert SMS');
      }
    }
  }

  /** Call on each `security.*` audit write to detect credential-stuffing bursts. */
  async noteSecurityEvent(action: string, tenantId?: string | null): Promise<void> {
    if (!ATTACK_SIGNS.has(action)) return;
    const now = Date.now();
    this.securityHits.push(now);
    this.prune(this.securityHits, now - this.securityWindowMs);
    if (this.securityHits.length < this.securityThreshold) return;
    const count = this.securityHits.length;
    this.securityHits.length = 0;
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
    const now = Date.now();
    this.stkHits.push(now);
    this.prune(this.stkHits, now - this.stkWindowMs);
    if (this.stkHits.length < this.stkThreshold) return;
    const count = this.stkHits.length;
    this.stkHits.length = 0;
    await this.notify({
      kind: 'stk.failures',
      title: `STK / reconcile failure spike (${count})`,
      body: `${count} STK or reconcile failures within ${env.ALERT_STK_FAILURE_WINDOW_SECONDS}s. Latest: ${reason}`,
      severity: 'critical',
      tenantId,
      metadata: { count, reason },
    });
  }

  /** Call when Africa's Talking balance or prepaid SMS credits are low. */
  async noteSmsCreditLow(detail: string, tenantId?: string | null): Promise<void> {
    await this.notify({
      kind: 'sms.credit_low',
      title: 'SMS credit / AT balance low',
      body: detail,
      severity: 'warning',
      tenantId,
    });
  }

  /** Hook used by MessagingCreditsService when prepaid balance crosses the low threshold. */
  async notifyLowSmsBalance(tenantId: string, balanceAfter: number, lowThreshold: number): Promise<void> {
    await this.noteSmsCreditLow(
      `Tenant ${tenantId} SMS credit balance is ${balanceAfter} segments (threshold ${lowThreshold}).`,
      tenantId,
    );
  }

  private inCooldown(kind: string): boolean {
    const last = this.lastSent.get(kind);
    return last !== undefined && Date.now() - last < this.cooldownMs;
  }

  private prune(arr: number[], cutoff: number) {
    while (arr.length && arr[0] < cutoff) arr.shift();
  }
}
