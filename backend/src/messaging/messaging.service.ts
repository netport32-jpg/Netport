import { WaTemplatesService } from '../whatsapp/wa-templates.service';
import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import {
  customDomains,
  customerCredits,
  customers,
  DEFAULT_NOTIFICATION_PREFS,
  invoices,
  messageTemplates,
  notifications,
  plans,
  subscriptions,
  tenantBranding,
  tenantSettings,
  whatsappTemplates,
  type DeliveryMessageClass,
  type DeliveryStatus,
  type MessageEventKey,
  type NotificationPrefs,
  type NotificationType,
} from '../database/schema';
import { QUEUES, QueueService } from '../queues/queue.service';
import { ispName } from '../tenancy/isp-name';
import { publicFileUrl } from '../uploads/uploads.service';
import { ConsentService } from './consent.service';
import { agreedToMarketing } from './marketing-consent';
import { knownVars } from './default-message-templates';
import { MessagingCreditsService } from './messaging-credits.service';
import { BLOCK_TEXT, EmailGuardService, nextPeriod, type EmailPriority } from './email-guard.service';
import { netportBrand, renderEmailHtml, renderEmailText, type EmailBrand } from './email-html';
import { SmsRouter } from './gateways/sms-router.service';
import { EmailQuotaError, EmailSender, type EmailMessage } from './senders';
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
  /** The SMS waits until then (quiet hours); the note in the app does not. */
  notBefore?: Date | null;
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
  /** Who it is for, when `relatedType` names something else. */
  customerId?: string | null;
  /** The delivery log row this is sent again for. */
  resendOfId?: string | null;
  /** Wait until then: for a message that is not urgent and would go out in quiet hours. */
  notBefore?: Date | null;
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
  customerId?: string | null;
  resendOfId?: string | null;
};

export interface EmailOpts {
  /** The ISP this mail belongs to: its delivery log, its list of addresses that do not work, and its name on the mail. */
  tenantId?: string | null;
  messageClass?: DeliveryMessageClass;
  /** `netport`: NetPort writes to the ISP itself, about its NetPort account. Default: the ISP's name when there is a tenant. */
  brand?: 'isp' | 'netport';
  /** Goes out even when the day's emails are nearly used up. Codes, password links and receipts always do. */
  urgent?: boolean;
  /** A link that stops working then is not worth sending later. */
  usefulUntil?: Date;
}

/** Queued email. `key` is the same for every try; `firstAt` is set once it had to wait for the email limit. */
export type EmailJob = EmailMessage & Omit<EmailOpts, 'usefulUntil'> & { usefulUntil?: string; firstAt?: string };

type EmailOutcome = { sent: true } | { sent: false; reason: string; later?: Date };

/** Mail held back by the limit is dropped after this long: old news helps nobody. */
const LONGEST_WAIT_MS = 3 * 24 * 60 * 60_000;
/** Mail that waited does not all leave in the first second of the new day. */
const SPREAD_MS = 20 * 60_000;
const GOES_FIRST = new Set<DeliveryMessageClass>(['otp', 'password_reset', 'lifecycle']);
const PLAIN_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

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
const ASKS_TO_PAY = new Set<MessageEventKey>([
  'renewal_reminder_7d', 'renewal_reminder_5d', 'renewal_reminder_3d', 'renewal_reminder_2d', 'renewal_reminder_1d',
  'expiry_today', 'expiry_1d_ago', 'expiry_3d_ago', 'service_suspended',
]);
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
    private readonly guard: EmailGuardService,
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
    if (!r.sent && (r.reason === 'delivery_failed' || r.reason === 'no_answer')) throw new Error('SMS could not be delivered');
    return { providerMessageId: r.providerMessageId };
  }

  /** For codes and alerts somebody waits for. Throws when it did not go out. */
  async sendEmailNow(msg: EmailMessage, opts?: EmailOpts): Promise<void> {
    const r = await this.dispatchEmail({ key: randomUUID(), ...msg }, { ...opts, urgent: true });
    if (!r.sent) throw new Error(`Email not sent: ${r.reason}`);
  }

  /** False when mail to this address came back or was reported as spam. Unknown counts as working. */
  async emailWorks(tenantId: string, email: string): Promise<boolean> {
    return !(await this.guard.blockedNow(tenantId, email));
  }

  /** What an SMS to so many people takes from the ISP's balance. Nulls: the ISP's own gateway carries it, so NetPort charges nothing. */
  async smsCost(tenantId: string, messageClass: DeliveryMessageClass, parts: number, recipients: number): Promise<{ eachKes: number | null; costKes: number | null; balanceKes: number | null; balanceWarning: string | null }> {
    if (!(await this.router.platformCarries(tenantId, messageClass))) return { eachKes: null, costKes: null, balanceKes: null, balanceWarning: null };
    const c = await this.credits.cost(tenantId, parts, recipients);
    return { eachKes: c.eachKes, costKes: c.totalKes, balanceKes: c.balanceKes, balanceWarning: c.balanceWarning };
  }

  async remindsBySms(tenantId: string): Promise<boolean> {
    return (await this.loadPrefs(tenantId)).enableSmsRenewals;
  }

  /** Refuses a bulk send that the balance cannot pay in full, before anything goes out. */
  async mustAfford(tenantId: string, messageClass: DeliveryMessageClass, parts: number, recipients: number): Promise<void> {
    if (!recipients || !(await this.router.platformCarries(tenantId, messageClass))) return;
    const c = await this.credits.cost(tenantId, parts, recipients);
    if (c.totalCents > c.balanceCents) throw this.credits.notEnough(c.totalCents, c.balanceCents);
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
      ...(opts?.customerId ? { customerId: opts.customerId } : {}),
      ...(opts?.resendOfId ? { resendOfId: opts.resendOfId } : {}),
    };
    const delay = opts?.notBefore ? opts.notBefore.getTime() - Date.now() : 0;
    return this.queue.add(QUEUES.notifications, 'sms', data, { jobId: key, ...(delay > 0 ? { delay } : {}) });
  }

  queueEmail(msg: EmailMessage, jobId?: string, opts?: EmailOpts) {
    const data: EmailJob = {
      ...msg,
      key: jobId ?? randomUUID(),
      tenantId: opts?.tenantId ?? null,
      messageClass: opts?.messageClass ?? 'other',
      ...(opts?.brand ? { brand: opts.brand } : {}),
      ...(opts?.urgent ? { urgent: true } : {}),
      ...(opts?.usefulUntil ? { usefulUntil: opts.usefulUntil.toISOString() } : {}),
    };
    return this.queue.add(QUEUES.notifications, 'email', { ...data }, jobId ? { jobId } : undefined);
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
        notBefore: n.notBefore,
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
      customerId: data.customerId,
      resendOfId: data.resendOfId,
    });
    if (!r.sent && r.reason === 'delivery_failed') throw new Error('SMS delivery failed on every route');
    return r;
  }

  async processEmailJob(data: EmailJob): Promise<void> {
    const { tenantId, messageClass, brand, urgent, usefulUntil, firstAt, ...msg } = data;
    const opts: EmailOpts = { tenantId, messageClass, brand, urgent };
    if (usefulUntil && Date.parse(usefulUntil) <= Date.now()) return this.logEmail(msg, opts, 'failed', 'Not sent: its link had already expired');
    const r = await this.dispatchEmail(msg, opts);
    if (r.sent || !r.later) return;

    const since = firstAt ?? new Date().toISOString();
    const tooLate = usefulUntil ? r.later.getTime() >= Date.parse(usefulUntil) : r.later.getTime() - Date.parse(since) > LONGEST_WAIT_MS;
    if (tooLate) return this.logEmail(msg, opts, 'failed', `Not sent: ${r.reason}, and it would be too late by then`);
    const wait = r.later.getTime() - Date.now() + Math.floor(Math.random() * SPREAD_MS);
    // The id is fixed per day, so a job that is run twice waits once.
    await this.queue.add(QUEUES.notifications, 'email', { ...data, firstAt: since }, { jobId: `${msg.key ?? randomUUID()}:wait:${r.later.toISOString().slice(0, 10)}`, delay: Math.max(0, wait) });
    if (!firstAt) await this.logEmail(msg, opts, 'waiting', r.reason);
  }

  private priority(o: EmailOpts): EmailPriority {
    const c = o.messageClass ?? 'other';
    return o.urgent || GOES_FIRST.has(c) ? 'first' : c === 'staff' ? 'staff' : 'later';
  }

  private logEmail(msg: EmailMessage, o: EmailOpts, status: DeliveryStatus, error?: string, providerMessageId?: string): Promise<void> {
    return this.credits.logDelivery({ tenantId: o.tenantId, channel: 'email', messageClass: o.messageClass ?? 'other', to: msg.to, segments: 0, status, provider: this.email.name, error, providerMessageId, messageKey: msg.key });
  }

  private async dispatchEmail(msg: EmailMessage, opts: EmailOpts = {}): Promise<EmailOutcome> {
    const { tenantId, messageClass } = opts;
    if (messageClass === 'marketing') {
      const agreed = !!tenantId && (await this.db.withTenant(tenantId, (tx) => agreedToMarketing(tx, tenantId, { email: msg.to })));
      if (!agreed) return { sent: false, reason: 'no consent to marketing' };
    }
    const block = await this.guard.blockedNow(tenantId, msg.to);
    if (block) {
      await this.logEmail(msg, opts, 'skipped_address', BLOCK_TEXT[block.reason]);
      return { sent: false, reason: 'the address does not work' };
    }
    const later = await this.guard.reserve(this.priority(opts));
    if (later) return { sent: false, reason: 'the email limit is nearly used up', later };

    try {
      const r = await this.email.send(await this.dress(msg, opts));
      await this.logEmail(msg, opts, 'sent', undefined, r?.providerMessageId);
      return { sent: true };
    } catch (err) {
      await this.guard.release();
      if (err instanceof EmailQuotaError) return { sent: false, reason: 'the email limit is used up', later: nextPeriod(err.period) };
      await this.logEmail(msg, opts, 'failed', err instanceof Error ? err.message : 'send failed');
      throw err;
    }
  }

  /** Puts the sender's name, look and contact on a plain text. */
  private async dress(msg: EmailMessage, opts: EmailOpts): Promise<EmailMessage> {
    const { tenantId } = opts;
    const isp =
      tenantId && opts.brand !== 'netport'
        ? await this.ispBrand(tenantId).catch((err: Error) => {
            this.logger.warn({ tenantId, err: err.message }, 'Email sent without the ISP look');
            return null;
          })
        : null;
    const brand = isp?.brand ?? netportBrand(env.EMAIL_REPLY_TO ?? null);
    const replyTo = (isp && brand.supportEmail) || env.EMAIL_REPLY_TO;
    const own = [env.PUBLIC_APP_URL, env.API_PUBLIC_URL, env.PORTAL_PUBLIC_URL].flatMap((u) => (u ? [new URL(u).hostname.toLowerCase()] : []));
    const base = env.TENANT_BASE_DOMAIN.toLowerCase();
    const trusted = (host: string) => own.includes(host) || host === base || host.endsWith(`.${base}`) || !!isp?.domains.includes(host);
    return {
      ...msg,
      tenantId: tenantId ?? null,
      text: renderEmailText(msg.text, brand),
      html: msg.html ?? renderEmailHtml(msg.text, msg.buttonLabel ?? (brand.netport ? 'Open NetPort' : 'Open'), { brand, trusted }),
      ...(isp ? { fromName: brand.name } : {}),
      ...(replyTo ? { replyTo } : {}),
    };
  }

  private async ispBrand(tenantId: string): Promise<{ brand: EmailBrand; domains: string[] }> {
    return this.db.withTenant(tenantId, async (tx) => {
      const name = await ispName(tx, tenantId);
      const [b] = await tx.select().from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
      const domains = await tx.select({ host: customDomains.hostname }).from(customDomains).where(and(eq(customDomains.tenantId, tenantId), eq(customDomains.status, 'active')));
      const logo = b?.logoKey ? publicFileUrl(b.logoKey) : b?.logoUrl;
      return {
        brand: {
          name,
          color: b?.primaryColor ?? '',
          // Mail apps load pictures over https only. An address with a query could be used to follow people.
          logoUrl: logo && /^https:\/\/[^?#\s]+$/.test(logo) ? logo : null,
          netport: false,
          supportEmail: b?.supportEmail && PLAIN_ADDRESS.test(b.supportEmail) ? b.supportEmail : null,
          supportPhone: b?.supportPhone || null,
        },
        domains: domains.map((d) => d.host.toLowerCase()),
      };
    });
  }
}
