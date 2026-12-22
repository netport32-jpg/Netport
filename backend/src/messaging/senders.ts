import { Logger } from '@nestjs/common';
import axios from 'axios';
import nodemailer, { type Transporter } from 'nodemailer';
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
  /** Label of the button made from the first link on its own line (HTML part only). */
  /** Label for the first button, or one per button in order. */
  buttonLabel?: string | string[];
}

export abstract class SmsSender {
  abstract readonly name: string;
  abstract send(msg: SmsMessage): Promise<{ providerMessageId?: string }>;
}
export abstract class EmailSender {
  abstract readonly name: string;
  abstract send(msg: EmailMessage): Promise<void>;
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
  async send(msg: EmailMessage): Promise<void> {
    const html = msg.html ?? renderEmailHtml(msg.text, msg.buttonLabel);
    await this.transport.sendMail({ from: env.EMAIL_FROM, to: msg.to, subject: msg.subject, text: msg.text, html });
  }
}

export class ConsoleEmail extends EmailSender {
  readonly name = 'console';
  private readonly logger = new Logger('DevEmail');
  send(msg: EmailMessage): Promise<void> {
    this.logger.warn(`[DEV EMAIL] to=${msg.to} subject="${msg.subject}"\n${msg.text}`);
    return Promise.resolve();
  }
}

export function smsSenderFromEnv(): SmsSender {
  return env.SMS_PROVIDER === 'africastalking' ? new AfricasTalkingSms() : new ConsoleSms();
}
export function emailSenderFromEnv(): EmailSender {
  return env.EMAIL_PROVIDER === 'smtp' ? new SmtpEmail() : new ConsoleEmail();
}
