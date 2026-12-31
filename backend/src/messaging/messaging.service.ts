import { WaTemplatesService } from '../whatsapp/wa-templates.service';
import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  customerCredits,
  customers,
  DEFAULT_NOTIFICATION_PREFS,
  invoices,
  messageTemplates,
  notifications,
  plans,
  subscriptions,
  tenantSettings,
  whatsappTemplates,
  type DeliveryMessageClass,
  type MessageEventKey,
  type NotificationPrefs,
  type NotificationType,
} from '../database/schema';
import { QUEUES, QueueService } from '../queues/queue.service';
import { ConsentService } from './consent.service';
import { agreedToMarketing } from './marketing-consent';
import { knownVars } from './default-message-templates';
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

/** Notices that ask the customer to pay. */
const ASKS_TO_PAY = new Set<MessageEventKey>(['renewal_reminder_3d', 'renewal_reminder_1d', 'expiry_today', 'service_suspended']);
/** Notices that say until when service is on: only true when that day is still to come. */
const SAYS_ACTIVE_UNTIL = new Set<MessageEventKey>(['payment_success', 'service_restored']);

const shortDate = (d: Date) => new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);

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
    private readonly consent: ConsentService,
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

  /**
   * In-app notification + optional SMS or WhatsApp. Must run in the tenant's context.
   * A notice with a dedupeKey goes out once: its row is written first, whatever the channel, so a
   * later run, a second worker or a failed send never repeats it.
   * Marketing (type promo, or class marketing) goes only to customers who agreed to it.
   */
  async notifyCustomer(n: CustomerNotice): Promise<boolean> {
    const respect = n.respectPrefs !== false;
    const prefs = respect ? await this.loadPrefs(n.tenantId) : DEFAULT_NOTIFICATION_PREFS;
    const wantInApp = n.inApp !== false && (!respect || prefs.enableInApp);
    const wantSms = !!n.smsTo && (!respect || prefs.enableSmsRenewals);
    const wantWhatsapp = !!n.whatsapp && !!n.smsTo && !!(respect ? prefs : await this.loadPrefs(n.tenantId)).whatsappFirst;
    const marketing = n.type === 'promo' || n.messageClass === 'marketing';
    const messageClass: DeliveryMessageClass = marketing ? 'marketing' : (n.messageClass ?? 'lifecycle');
    if (!wantInApp && !wantSms && !wantWhatsapp) return false;
    if (marketing && !(await this.db.withTenant(n.tenantId, (tx) => agreedToMarketing(tx, n.tenantId, { customerId: n.customerId })))) return false;

    let marker: string | null = null;
    if (wantInApp || n.dedupeKey) {
      const now = new Date();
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
            ...(wantInApp ? {} : { inApp: false, readAt: now, pushedAt: now }),
          })
          .onConflictDoNothing()
          .returning({ id: notifications.id }),
      );
      if (!rows.length) return false;
      if (!wantInApp) marker = rows[0].id;
    }

    // WhatsApp first (the ISP's own number, approved template); SMS stays the fallback.
    let maybeSent = false;
    if (wantWhatsapp && n.whatsapp && n.smsTo && (await this.whatsappValuesKnown(n.tenantId, n.whatsapp))) {
      const sent = await this.waTemplates.sendNotice(n.tenantId, n.whatsapp.eventKey, n.smsTo, n.whatsapp.vars).catch((err: Error) => {
        this.logger.warn({ tenantId: n.tenantId, eventKey: n.whatsapp?.eventKey, err: err.message }, 'WhatsApp notice failed; falling back to SMS');
        maybeSent = true;
        return null;
      });
      if (sent) return true;
    }

    let queued = false;
    if (wantSms && n.smsTo) {
      let text = n.smsBody ?? `${n.title}: ${n.body}`;
      if (marketing) text += `\n${await this.db.withTenant(n.tenantId, (tx) => this.consent.optOutFooter(tx, n.tenantId))}`;
      queued = await this.queueSms(n.smsTo, text, {
        jobId: n.dedupeKey ? `sms:${n.dedupeKey}` : undefined,
        tenantId: n.tenantId,
        messageClass,
        relatedType: 'customer',
        relatedId: n.customerId,
      }).then(
        () => true,
        (err: unknown) => {
          this.logger.error({ err }, 'Failed to queue SMS notification');
          return false;
        },
      );
    }

    // Nothing left this server on any channel: forget the marker, so the next run tries again.
    if (marker && !queued && !maybeSent) {
      const id = marker;
      await this.db.withTenant(n.tenantId, (tx) => tx.delete(notifications).where(eq(notifications.id, id)));
    }
    return wantInApp || queued;
  }

  /** WhatsApp prints "-" for a missing value: use SMS instead, which can leave the words out. */
  private async whatsappValuesKnown(tenantId: string, w: { eventKey: string; vars: TemplateVars }): Promise<boolean> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ params: whatsappTemplates.params })
        .from(whatsappTemplates)
        .where(and(eq(whatsappTemplates.tenantId, tenantId), eq(whatsappTemplates.eventKey, w.eventKey), eq(whatsappTemplates.status, 'approved'))),
    );
    const known: Record<string, string | undefined> = knownVars(w.vars);
    return rows.every((r) => r.params.every((p) => !!known[p]));
  }

  /** Fills in what the caller did not know from the customer's own records. */
  private async completeVars(n: TemplatedNotice): Promise<TemplateVars> {
    const known = knownVars(n.vars);
    const needsAmount = ASKS_TO_PAY.has(n.eventKey);
    const needsDate = needsAmount || SAYS_ACTIVE_UNTIL.has(n.eventKey);
    // Most callers know everything: a run over many customers then needs no extra query.
    if (known.name !== 'there' && known.plan !== 'your plan' && known.account && (known.amount || !needsAmount) && (known.due_date || !needsDate)) return known;
    const [c] = await this.db.withTenant(n.tenantId, (tx) =>
      tx
        .select({
          fullName: customers.fullName,
          account: customers.accountNumber,
          plan: plans.name,
          price: plans.price,
          status: subscriptions.status,
          expiresAt: subscriptions.expiresAt,
          open: sql<number>`(select coalesce(sum(i.amount), 0)::int from ${invoices} i where i.customer_id = ${customers.id} and i.status = 'open')`,
          credit: sql<number>`(select coalesce(sum(cc.amount), 0)::int from ${customerCredits} cc where cc.customer_id = ${customers.id})`,
        })
        .from(customers)
        .leftJoin(subscriptions, eq(subscriptions.customerId, customers.id))
        .leftJoin(plans, eq(plans.id, subscriptions.planId))
        .where(and(eq(customers.id, n.customerId), isNull(customers.deletedAt))),
    );
    if (!c) return known;
    const found: TemplateVars = { name: c.fullName.trim().split(/\s+/)[0], account: c.account, plan: c.plan ?? '' };
    // Without an open invoice, coming back costs one period of the plan.
    if (needsAmount) found.amount = Math.max(0, (c.open || (c.price ?? 0)) - c.credit).toLocaleString('en-KE');
    const until = SAYS_ACTIVE_UNTIL.has(n.eventKey) && c.status === 'active' && !!c.expiresAt && c.expiresAt > new Date();
    if (c.expiresAt && (until || needsAmount)) found.due_date = shortDate(c.expiresAt);
    // "there" and "your plan" are what callers write when they don't know: the real words are better.
    const given = Object.fromEntries(Object.entries(known).filter(([k, v]) => !(k === 'name' && v === 'there') && !(k === 'plan' && v === 'your plan')));
    return knownVars({ ...found, ...given });
  }

  /** Load templates + render + notify via channel prefs. */
  async notifyTemplated(n: TemplatedNotice): Promise<boolean> {
    const rows = await this.db.withTenant(n.tenantId, (tx) =>
      tx
        .select({ channel: messageTemplates.channel, body: messageTemplates.body })
        .from(messageTemplates)
        .where(and(eq(messageTemplates.tenantId, n.tenantId), eq(messageTemplates.eventKey, n.eventKey), eq(messageTemplates.active, true))),
    );
    const vars = await this.completeVars(n);
    const rendered = this.templates.resolveBodies(n.eventKey, vars, rows);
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
      whatsapp: { eventKey: n.eventKey, vars },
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
    if (messageClass === 'marketing') {
      const tenantId = opts?.tenantId;
      const agreed = !!tenantId && (await this.db.withTenant(tenantId, (tx) => agreedToMarketing(tx, tenantId, { email: msg.to })));
      if (!agreed) return;
    }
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
