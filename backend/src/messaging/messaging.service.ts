import { WaTemplatesService } from '../whatsapp/wa-templates.service';
import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  DEFAULT_NOTIFICATION_PREFS,
  messageTemplates,
  notifications,
  tenantSettings,
  type DeliveryMessageClass,
  type MessageEventKey,
  type NotificationPrefs,
  type NotificationType,
} from '../database/schema';
import { QUEUES, QueueService } from '../queues/queue.service';
import { MessagingCreditsService } from './messaging-credits.service';
import { SmsRouter } from './gateways/sms-router.service';
import { EmailSender, type EmailMessage } from './senders';
import { TemplatesService, type TemplateVars } from './templates.service';

export interface CustomerNotice {
  tenantId: string;
  customerId: string;
  type: NotificationType;
  title: string;
  body: string;
  href?: string;
  dedupeKey?: string;
  /** Also send as SMS to this number (queued), subject to tenant prefs when respectPrefs is true. */
  smsTo?: string | null;
  /** When false, skip in-app insert (SMS-only). Default true. */
  inApp?: boolean;
  /** Apply tenant notification prefs (SMS renewals / in-app). Default true for automated notices. */
  respectPrefs?: boolean;
  smsBody?: string;
  /** Billing class for prepaid debit (default lifecycle). */
  messageClass?: DeliveryMessageClass;
  /** Try this notice as an approved WhatsApp template first when the ISP turned that on. */
  whatsapp?: { eventKey: string; vars: TemplateVars };
}

export interface TemplatedNotice {
  tenantId: string;
  customerId: string;
  eventKey: MessageEventKey;
  vars: TemplateVars;
  href?: string;
  dedupeKey?: string;
  smsTo?: string | null;
  /** Override default prefs behaviour (OTP etc. should set respectPrefs: false via notifyCustomer). */
  respectPrefs?: boolean;
  messageClass?: DeliveryMessageClass;
}

export interface SmsSendOpts {
  /** Platform messages only: tenant messages use the tenant's route and sender. */
  senderId?: string | null;
  tenantId?: string | null;
  messageClass?: DeliveryMessageClass;
  relatedType?: string | null;
  relatedId?: string | null;
  /** When true, skip prepaid debit (platform dunning to ISP, etc.). */
  platformPaid?: boolean;
  jobId?: string;
}

/** Queued SMS job (notifications queue). `key` is the message key used for de-duplication. */
export type SmsJob = {
  to: string;
  message: string;
  key?: string;
  senderId?: string | null;
  tenantId?: string | null;
  messageClass?: DeliveryMessageClass;
  relatedType?: string | null;
  relatedId?: string | null;
  platformPaid?: boolean;
};

/**
 * Result of {@link MessagingService.sendAuthSms}.
 * Password-auth agent: soft-fail on `insufficient_credits` with a generic response.
 */
export interface AuthSmsResult {
  sent: boolean;
  segments: number;
  reason?: 'insufficient_credits' | 'delivery_failed';
  providerMessageId?: string;
}

@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);

  constructor(
    private readonly router: SmsRouter,
    private readonly email: EmailSender,
    private readonly queue: QueueService,
    private readonly db: DatabaseService,
    private readonly templates: TemplatesService,
    private readonly credits: MessagingCreditsService,
    private readonly waTemplates: WaTemplatesService,
  ) {}

  /**
   * Synchronous SMS for OTP / SMS password reset, through the tenant's route (§18).
   * Never throws: on no credits returns `{ sent: false, reason: 'insufficient_credits' }` and callers soft-fail generically.
   */
  async sendAuthSms(opts: {
    tenantId: string;
    to: string;
    message: string;
    senderId?: string | null;
    messageClass?: 'otp' | 'password_reset';
    relatedType?: string;
    relatedId?: string;
  }): Promise<AuthSmsResult> {
    const r = await this.router.send({
      tenantId: opts.tenantId,
      to: opts.to,
      message: opts.message,
      messageClass: opts.messageClass ?? 'otp',
      relatedType: opts.relatedType,
      relatedId: opts.relatedId,
    });
    return {
      sent: r.sent,
      segments: r.segments,
      providerMessageId: r.providerMessageId,
      reason: r.sent ? undefined : r.reason === 'insufficient_credits' ? 'insufficient_credits' : 'delivery_failed',
    };
  }

  /** Synchronous send. Prefer {@link queueSms}; use {@link sendAuthSms} for OTP. */
  async sendSmsNow(to: string, message: string, senderId?: string | null, opts?: SmsSendOpts) {
    const r = await this.router.send({
      tenantId: opts?.tenantId ?? null,
      to,
      message,
      messageClass: opts?.messageClass ?? 'lifecycle',
      relatedType: opts?.relatedType,
      relatedId: opts?.relatedId,
      platformPaid: opts?.platformPaid,
      senderId: senderId ?? opts?.senderId,
      key: opts?.jobId,
    });
    if (!r.sent && r.reason === 'delivery_failed') throw new Error('SMS could not be delivered');
    return { providerMessageId: r.providerMessageId };
  }

  sendEmailNow(msg: EmailMessage, opts?: { tenantId?: string | null; messageClass?: DeliveryMessageClass }) {
    return this.dispatchEmail(msg, opts);
  }

  /** Queue one SMS. The job id doubles as the message key, so a re-queued message is never sent twice. */
  queueSms(to: string, message: string, opts?: SmsSendOpts) {
    const key = opts?.jobId ?? randomUUID();
    const data: SmsJob = {
      to,
      message,
      key,
      senderId: opts?.senderId ?? null,
      tenantId: opts?.tenantId ?? null,
      messageClass: opts?.messageClass ?? 'lifecycle',
      relatedType: opts?.relatedType ?? null,
      relatedId: opts?.relatedId ?? null,
      platformPaid: opts?.platformPaid ?? false,
    };
    return this.queue.add(QUEUES.notifications, 'sms', data, { jobId: key });
  }

  queueEmail(
    msg: EmailMessage,
    jobId?: string,
    opts?: { tenantId?: string | null; messageClass?: DeliveryMessageClass },
  ) {
    return this.queue.add(
      QUEUES.notifications,
      'email',
      { ...msg, tenantId: opts?.tenantId ?? null, messageClass: opts?.messageClass ?? 'other' },
      jobId ? { jobId } : undefined,
    );
  }

  private async loadPrefs(tenantId: string): Promise<NotificationPrefs> {
    const [s] = await this.db.withTenant(tenantId, (tx) =>
      tx.select({ prefs: tenantSettings.notificationPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)),
    );
    return s?.prefs ?? DEFAULT_NOTIFICATION_PREFS;
  }

  /** In-app notification (deduplicated by dedupeKey) + optional SMS. Must run in the tenant's context. */
  async notifyCustomer(n: CustomerNotice): Promise<boolean> {
    const respect = n.respectPrefs !== false;
    const prefs = respect ? await this.loadPrefs(n.tenantId) : DEFAULT_NOTIFICATION_PREFS;
    const wantInApp = n.inApp !== false && (!respect || prefs.enableInApp);
    const wantSms = !!n.smsTo && (!respect || prefs.enableSmsRenewals);
    const messageClass: DeliveryMessageClass = n.messageClass ?? 'lifecycle';

    let inserted = false;
    if (wantInApp) {
      const rows = await this.db.withTenant(n.tenantId, (tx) =>
        tx
          .insert(notifications)
          .values({
            tenantId: n.tenantId,
            customerId: n.customerId,
            type: n.type,
            title: n.title,
            body: n.body,
            href: n.href,
            dedupeKey: n.dedupeKey,
          })
          .onConflictDoNothing()
          .returning({ id: notifications.id }),
      );
      inserted = rows.length > 0;
      if (!inserted && n.dedupeKey) {
        return false;
      }
    } else if (n.dedupeKey) {
      const [existing] = await this.db.withTenant(n.tenantId, (tx) =>
        tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.tenantId, n.tenantId), eq(notifications.dedupeKey, n.dedupeKey!)))
          .limit(1),
      );
      if (existing) return false;
    }

    // WhatsApp first (the ISP's own number, approved template); SMS stays the fallback.
    if (n.whatsapp && n.smsTo) {
      const p = respect ? prefs : await this.loadPrefs(n.tenantId);
      if (p.whatsappFirst) {
        const sent = await this.waTemplates
          .sendNotice(n.tenantId, n.whatsapp.eventKey, n.smsTo, n.whatsapp.vars)
          .catch((err: Error) => {
            this.logger.warn({ tenantId: n.tenantId, eventKey: n.whatsapp?.eventKey, err: err.message }, 'WhatsApp notice failed; falling back to SMS');
            return null;
          });
        if (sent) return wantInApp ? inserted || !n.dedupeKey : true;
      }
    }

    if (wantSms && n.smsTo) {
      await this.queueSms(n.smsTo, n.smsBody ?? `${n.title}: ${n.body}`, {
        jobId: n.dedupeKey ? `sms:${n.dedupeKey}` : undefined,
        tenantId: n.tenantId,
        messageClass,
        relatedType: 'customer',
        relatedId: n.customerId,
      }).catch((err) => this.logger.error({ err }, 'Failed to queue SMS notification'));
    }

    return wantInApp ? inserted || !n.dedupeKey : wantSms;
  }

  /** Load templates + render + notify via channel prefs. */
  async notifyTemplated(n: TemplatedNotice): Promise<boolean> {
    const rows = await this.db.withTenant(n.tenantId, (tx) =>
      tx
        .select({ channel: messageTemplates.channel, body: messageTemplates.body })
        .from(messageTemplates)
        .where(and(eq(messageTemplates.tenantId, n.tenantId), eq(messageTemplates.eventKey, n.eventKey), eq(messageTemplates.active, true))),
    );
    const rendered = this.templates.resolveBodies(n.eventKey, n.vars, rows);
    return this.notifyCustomer({
      tenantId: n.tenantId,
      customerId: n.customerId,
      type: rendered.type,
      title: rendered.title,
      body: rendered.inAppBody,
      smsBody: rendered.smsBody,
      href: n.href,
      dedupeKey: n.dedupeKey,
      smsTo: n.smsTo,
      respectPrefs: n.respectPrefs,
      messageClass: n.messageClass ?? 'lifecycle',
      whatsapp: { eventKey: n.eventKey, vars: n.vars },
    });
  }

  // ---- processors (run in the worker) ----
  /** Throws when every route failed so the queue retries; the message key makes retries safe. */
  async processSmsJob(data: SmsJob) {
    const r = await this.router.send({
      tenantId: data.tenantId ?? null,
      to: data.to,
      message: data.message,
      messageClass: data.messageClass ?? 'lifecycle',
      key: data.key,
      relatedType: data.relatedType,
      relatedId: data.relatedId,
      platformPaid: data.platformPaid,
      senderId: data.senderId,
    });
    if (!r.sent && r.reason === 'delivery_failed') throw new Error('SMS delivery failed on every route');
    return r;
  }

  async processEmailJob(data: EmailMessage & { tenantId?: string | null; messageClass?: DeliveryMessageClass }) {
    const { tenantId, messageClass, ...msg } = data;
    await this.dispatchEmail(msg, { tenantId, messageClass });
  }

  private async dispatchEmail(
    msg: EmailMessage,
    opts?: { tenantId?: string | null; messageClass?: DeliveryMessageClass },
  ) {
    const messageClass = opts?.messageClass ?? 'other';
    try {
      await this.email.send(msg);
      await this.credits.logDelivery({
        tenantId: opts?.tenantId,
        channel: 'email',
        messageClass,
        to: msg.to,
        segments: 0,
        status: 'sent',
        provider: this.email.name,
      });
    } catch (err) {
      await this.credits.logDelivery({
        tenantId: opts?.tenantId,
        channel: 'email',
        messageClass,
        to: msg.to,
        segments: 0,
        status: 'failed',
        provider: this.email.name,
        error: err instanceof Error ? err.message : 'send failed',
      });
      throw err;
    }
  }
}
