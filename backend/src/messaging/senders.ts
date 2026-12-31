import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import axios from 'axios';
import nodemailer, { type Transporter } from 'nodemailer';
import { scrubText } from '../common/scrub';
import { env } from '../config/env';
import { renderEmailHtml } from './email-html';

export interface SmsMessage {
  to: string;
  message: string;
  senderId?: string | null;
  /** Optional BYO Africa's Talking credentials (tenant advanced setting). */
  atUsername?: string | null;
  atApiKey?: string | null;
}
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** HTML part only: label of the button made from the first link on its own line, or one label per such link. */
  buttonLabel?: string | string[];
  /** Name shown as the sender. The address is always the platform's own. Unset = EMAIL_FROM as it is. */
  fromName?: string;
  replyTo?: string;
  /** The same key for every try of one message, so a provider that supports it never delivers it twice. */
  key?: string;
  /** Comes back in the provider's bounce reports, so they reach the right ISP's list. */
  tenantId?: string | null;
}

/** The provider's daily or monthly number of emails is used up: try again after it starts afresh. */
export class EmailQuotaError extends Error {
  constructor(readonly period: 'day' | 'month') {
    super(`The email provider's ${period === 'day' ? 'daily' : 'monthly'} limit is used up`);
    this.name = 'EmailQuotaError';
  }
}

export abstract class SmsSender {
  abstract readonly name: string;
  abstract send(msg: SmsMessage): Promise<{ providerMessageId?: string }>;
}
export abstract class EmailSender {
  abstract readonly name: string;
  abstract send(msg: EmailMessage): Promise<{ providerMessageId?: string } | undefined>;
}

const maskPhone = (p: string) => (p.length > 6 ? `${p.slice(0, 5)}***${p.slice(-3)}` : '***');

/** Africa's Talking bulk SMS API. https://developers.africastalking.com/docs/sms/sending */
export class AfricasTalkingSms extends SmsSender {
  readonly name = 'africastalking';
  private readonly logger = new Logger(AfricasTalkingSms.name);

  async send(msg: SmsMessage): Promise<{ providerMessageId?: string }> {
    const username = msg.atUsername?.trim() || env.AT_USERNAME;
    const apiKey = msg.atApiKey?.trim() || env.AT_API_KEY;
    if (!username || !apiKey) throw new Error('Africa\'s Talking credentials are not configured');
    const base = env.AT_SANDBOX ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
    const body = new URLSearchParams({ username, to: `+${msg.to.replace(/^\+/, '')}`, message: msg.message });
    const from = msg.senderId ?? env.AT_SENDER_ID;
    if (from) body.set('from', from);
    const res = await axios.post(`${base}/version1/messaging`, body.toString(), {
      headers: { apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 15_000,
    });
    const recipients = (res.data as { SMSMessageData?: { Recipients?: { status: string; messageId: string }[] } })
      ?.SMSMessageData?.Recipients;
    const first = recipients?.[0];
    if (!first || !/success/i.test(first.status)) {
      this.logger.warn({ to: maskPhone(msg.to), status: first?.status }, 'SMS not accepted by provider');
      throw new Error(`SMS rejected: ${first?.status ?? 'no recipients'}`);
    }
    return { providerMessageId: first.messageId };
  }
}

/** Development only (config validation forbids it in production). Prints the message to the server log. */
export class ConsoleSms extends SmsSender {
  readonly name = 'console';
  private readonly logger = new Logger('DevSMS');
  send(msg: SmsMessage): Promise<{ providerMessageId?: string }> {
    this.logger.warn(`[DEV SMS] to=${msg.to} :: ${msg.message}`);
    return Promise.resolve({});
  }
}

export class SmtpEmail extends EmailSender {
  readonly name = 'smtp';
  private readonly transport: Transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    // Nodemailer's defaults wait minutes for a dead mail server.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  async send(msg: EmailMessage): Promise<undefined> {
    const { name, address } = platformFrom();
    await this.transport.sendMail({
      // As parts, so the mail library quotes and encodes the name itself.
      from: { name: cleanName(msg.fromName) || name, address },
      ...(msg.replyTo ? { replyTo: { name: '', address: msg.replyTo } } : {}),
      to: msg.to,
      subject: oneLine(msg.subject),
      text: msg.text,
      html: msg.html ?? renderEmailHtml(msg.text, msg.buttonLabel),
      ...(msg.key && /(^|\.)resend\.com$/i.test(env.SMTP_HOST ?? '') ? { headers: { 'Resend-Idempotency-Key': providerKey(msg.key) } } : {}),
    });
    return undefined;
  }
}

/** Resend's HTTP API. https://resend.com/docs/api-reference/emails/send-email */
export class ResendEmail extends EmailSender {
  readonly name = 'resend';
  private readonly logger = new Logger(ResendEmail.name);

  async send(msg: EmailMessage): Promise<{ providerMessageId?: string }> {
    const { name, address } = platformFrom();
    const shown = asciiName(msg.fromName) || asciiName(name);
    const body = {
      from: shown ? `"${shown}" <${address}>` : address,
      to: [msg.to],
      subject: oneLine(msg.subject),
      text: msg.text,
      html: msg.html ?? renderEmailHtml(msg.text, msg.buttonLabel),
      ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      ...(msg.tenantId ? { tags: [{ name: 'tenant', value: msg.tenantId }] } : {}),
    };
    for (let attempt = 1; ; attempt++) {
      const res = await axios
        .post<{ id?: string; name?: string; message?: string }>('https://api.resend.com/emails', body, {
          headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', ...(msg.key ? { 'Idempotency-Key': providerKey(msg.key) } : {}) },
          timeout: 15_000,
          maxRedirects: 0,
          validateStatus: () => true,
        })
        // Never the original error: it holds the request, with the key and the mail in it.
        .catch((err: Error & { code?: string }) => {
          throw new Error(`Resend could not be reached (${err.code ?? scrubText(err.message)})`);
        });
      if (res.status >= 200 && res.status < 300) return { providerMessageId: res.data?.id };
      const code = res.data?.name ?? `http_${res.status}`;
      if (code === 'daily_quota_exceeded') throw new EmailQuotaError('day');
      if (code === 'monthly_quota_exceeded') throw new EmailQuotaError('month');
      // An earlier try of this message was taken; only its wording changed since (a new logo, say).
      if (code === 'invalid_idempotent_request') {
        this.logger.warn('Resend already has this email from an earlier try');
        return {};
      }
      // More than ten in one second. The queue tries again by itself, but a sign-in code has only this chance.
      if (code === 'rate_limit_exceeded' && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1_100));
        continue;
      }
      throw new Error(`Resend refused the email: ${code} ${scrubText(String(res.data?.message ?? '')).slice(0, 200)}`.trim());
    }
  }
}

export class ConsoleEmail extends EmailSender {
  readonly name = 'console';
  private readonly logger = new Logger('DevEmail');
  send(msg: EmailMessage): Promise<undefined> {
    this.logger.warn(`[DEV EMAIL] to=${msg.to} subject="${msg.subject}"\n${msg.text}`);
    return Promise.resolve(undefined);
  }
}

/** A line break in a header would start a new header. */
// eslint-disable-next-line no-control-regex
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

/** Also without the signs that make up an address, so a name cannot pose as another sender. */
export const cleanName = (s: string | undefined) => oneLine(s ?? '').replace(/["<>@\\,;:]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 78);

/** For Resend's API: its documentation does not say how other letters are handled in a sender name. */
export const asciiName = (s: string | undefined) => cleanName((s ?? '').normalize('NFKD').replace(/[^\x20-\x7e]+/g, ''));

/** EMAIL_FROM in its two parts: `NetPort <no-reply@mail.example>` or only the address. */
export function platformFrom(): { name: string; address: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/.exec(env.EMAIL_FROM);
  return m ? { name: m[1], address: m[2] } : { name: '', address: env.EMAIL_FROM.trim() };
}

/** Our keys can hold an address and be too long; the provider only needs them to be the same each time. */
const providerKey = (key: string) => `netport-${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

export function smsSenderFromEnv(): SmsSender {
  return env.SMS_PROVIDER === 'africastalking' ? new AfricasTalkingSms() : new ConsoleSms();
}
export function emailSenderFromEnv(): EmailSender {
  if (env.EMAIL_PROVIDER === 'resend') return new ResendEmail();
  return env.EMAIL_PROVIDER === 'smtp' ? new SmtpEmail() : new ConsoleEmail();
}
