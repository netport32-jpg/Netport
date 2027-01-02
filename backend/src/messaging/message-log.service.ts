import { Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { decryptSecret } from '../common/crypto';
import { csvRow } from '../common/csv';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { normalizeKePhone } from '../common/zod.pipe';
import { DatabaseService, type Tx } from '../database/database.service';
import { customers, messageDeliveryLogs, tenantSettings, type DeliveryChannel, type DeliveryMessageClass, type DeliveryStatus } from '../database/schema';
import { likePattern } from '../marketing/segments';
import { SmsRouter } from './gateways/sms-router.service';
import { agreedToMarketing } from './marketing-consent';
import { maskDestination, MessagingCreditsService } from './messaging-credits.service';
import { MessagingService } from './messaging.service';
import { countSmsSegments } from './sms-segments';
import { kes } from './wallet-rules';

const log = messageDeliveryLogs;

export const MESSAGE_RESULTS = ['waiting', 'sent', 'delivered', 'not_delivered', 'no_balance', 'demo', 'unsure'] as const;
export type MessageResult = (typeof MESSAGE_RESULTS)[number];

/** What the Messages page calls each kind, and the classes behind it. */
export const MESSAGE_TYPES = { code: ['otp', 'password_reset'], notice: ['lifecycle'], broadcast: ['broadcast'], offer: ['marketing'], team: ['staff'], other: ['platform', 'other'] } as const satisfies Record<string, readonly DeliveryMessageClass[]>;
export type MessageType = keyof typeof MESSAGE_TYPES;

/** One result per message. Words from a provider that we do not know mean no more than "sent". */
const resultOf = sql<MessageResult>`case
  when ${log.status} in ('queued', 'waiting') then 'waiting'
  when ${log.status} = 'skipped_unpaid' then 'no_balance'
  when ${log.status} = 'skipped_demo' then 'demo'
  when ${log.status} = 'unknown' then 'unsure'
  when ${log.status} <> 'sent' or ${log.dlrStatus} = 'failed' then 'not_delivered'
  when ${log.dlrStatus} = 'delivered' then 'delivered'
  else 'sent' end`;

/** A message tried several ways has several rows: only the last one tells how it ended. */
const lastTry = sql`(${log.messageKey} is null or not exists (select 1 from message_delivery_logs n where n.tenant_id = ${log.tenantId} and n.message_key = ${log.messageKey} and (n.created_at, n.attempt) > (${log.createdAt}, ${log.attempt})))`;

const MAX_EXPORT = 10_000;
/** Enough for an evening's broadcast without holding the request open. */
export const MAX_RESEND = 200;

export interface MessageQuery {
  search?: string;
  type?: MessageType;
  channel?: DeliveryChannel;
  /** `problem`: not delivered, not sent or not sure, and nobody sent it again yet. */
  result?: MessageResult | 'problem';
  status?: DeliveryStatus;
  /** Days in Nairobi, both included: YYYY-MM-DD. */
  from?: string;
  to?: string;
}

const typeOf = (c: DeliveryMessageClass): MessageType =>
  (Object.keys(MESSAGE_TYPES) as MessageType[]).find((t) => (MESSAGE_TYPES[t] as readonly string[]).includes(c)) ?? 'other';

/** Why it did not arrive, for somebody who has never seen a provider's error. */
export function plainReason(result: MessageResult, error: string | null, channel: DeliveryChannel): string | null {
  if (result === 'no_balance') return 'The message balance was too low. Top up, then send it again.';
  if (result === 'demo') return 'This is a demo ISP: SMS only go to the numbers NetPort approved.';
  if (result === 'unsure') return 'The SMS company did not answer, so it may have arrived. Sending it again can deliver it twice.';
  if (result !== 'not_delivered') return null;
  const e = (error ?? '').toLowerCase();
  if (channel === 'email') return error ?? 'The email could not be delivered.';
  if (!e) return 'The phone network could not deliver it: the phone is off, out of reach, or the number is wrong.';
  if (/blacklist|opt(ed)?[ -]?out|dnd/.test(e)) return 'This number blocks these messages.';
  if (/invalid.*(phone|number|recipient|mobile)|unsupported.*number/.test(e)) return 'The phone number is not valid. Correct it on the customer page, then send it again.';
  if (/insufficient|balance|credit/.test(e)) return 'The SMS company account ran out of credit.';
  if (/sender/.test(e)) return 'The sender name was not accepted.';
  if (/timed out|could not reach|hostname|refused the connection|http 5\d\d|blocked/.test(e)) return 'The SMS company could not be reached.';
  if (/http 40[13]|auth|api ?key|credential|unauthori/.test(e)) return 'The SMS company did not accept the account keys.';
  return 'The SMS company did not accept it.';
}

const REFUSED = {
  not_found: 'This message was not found.',
  email: 'Emails cannot be sent again from here.',
  hidden: 'Codes, passwords and private links are never sent again. Ask the customer to request a new one.',
  no_text: 'The text is no longer kept, so it cannot be sent again.',
  delivered: 'It already arrived.',
  sent: 'The SMS company took it and has not reported a problem.',
  again: 'It was already sent again.',
  no_customer: 'It is not linked to a customer.',
  customer_gone: 'This customer was deleted.',
  no_consent: 'This customer does not want offers.',
} as const;
type Refusal = keyof typeof REFUSED;

/** Every message the ISP sent, how it ended, and sending one again. */
@Injectable()
export class MessageLogService {
  private readonly logger = new Logger(MessageLogService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
    private readonly credits: MessagingCreditsService,
    private readonly router: SmsRouter,
  ) {}

  private where(tenantId: string, q: MessageQuery): SQL | undefined {
    const day = (d: string) => sql`(${d}::date::timestamp at time zone 'Africa/Nairobi')`;
    const phone = q.search ? normalizeKePhone(q.search) : null;
    return and(
      eq(log.tenantId, tenantId),
      lastTry,
      q.channel ? eq(log.channel, q.channel) : undefined,
      q.status ? eq(log.status, q.status) : undefined,
      q.type ? inArray(log.messageClass, [...MESSAGE_TYPES[q.type]]) : undefined,
      q.result === 'problem' ? and(sql`${resultOf} in ('not_delivered', 'no_balance', 'unsure')`, isNull(log.resentAt)) : q.result ? sql`${resultOf} = ${q.result}` : undefined,
      q.from ? gte(log.createdAt, day(q.from)) : undefined,
      q.to ? lt(log.createdAt, sql`${day(q.to)} + interval '1 day'`) : undefined,
      q.search
        ? or(
            sql`${customers.fullName} ilike ${likePattern(q.search)}`,
            sql`${customers.accountNumber} ilike ${likePattern(q.search)}`,
            /^[\d+ ]{4,}$/.test(q.search) ? sql`${customers.phone} like ${likePattern(phone ?? q.search.replace(/\D/g, '').replace(/^0/, ''))}` : undefined,
            // A whole number also finds messages to people who are not customers: only the masked number is kept.
            phone ? and(isNull(log.customerId), eq(log.toMasked, maskDestination(phone))) : undefined,
          )
        : undefined,
    );
  }

  private select(tx: Tx, where: SQL | undefined) {
    return tx
      .select({ l: log, result: resultOf, customerName: customers.fullName, accountNumber: customers.accountNumber })
      .from(log)
      .leftJoin(customers, eq(customers.id, log.customerId))
      .where(where)
      .orderBy(desc(log.createdAt), desc(log.id));
  }

  list(tenantId: string, q: MessageQuery & PageQuery) {
    return this.db.withTenant(tenantId, async (tx) => {
      const where = this.where(tenantId, q);
      const [{ total }] = await tx.select({ total: count() }).from(log).leftJoin(customers, eq(customers.id, log.customerId)).where(where);
      const rows = await this.select(tx, where).limit(q.limit).offset(offsetOf(q));
      return paged(
        rows.map(({ l, result, customerName, accountNumber }) => {
          const hidden = l.bodyHidden || (MESSAGE_TYPES.code as readonly string[]).includes(l.messageClass);
          return {
            id: l.id,
            channel: l.channel,
            type: typeOf(l.messageClass),
            messageClass: l.messageClass,
            toMasked: l.toMasked,
            customer: l.customerId ? { id: l.customerId, name: customerName, accountNumber } : null,
            text: hidden || !l.bodyEnc ? null : this.open(l.bodyEnc, tenantId),
            /** A code, a password or a private link: its text is never kept. */
            hidden,
            result,
            status: l.status,
            reason: plainReason(result, l.error, l.channel),
            error: l.error,
            parts: l.segments,
            costKes: l.chargedCents === null ? null : kes(l.chargedCents),
            /** The ISP's own gateway carried it: nothing to pay NetPort. */
            ownGateway: !!l.gatewayId,
            deliveredAt: l.dlrStatus === 'delivered' ? (l.dlrAt?.toISOString() ?? null) : null,
            resendOfId: l.resendOfId,
            resentAt: l.resentAt?.toISOString() ?? null,
            canResend: !this.refusal(l, result),
            createdAt: l.createdAt.toISOString(),
          };
        }),
        total,
        q,
      );
    });
  }

  private open(enc: string, tenantId: string): string | null {
    try {
      return decryptSecret(enc, tenantId);
    } catch {
      return null;
    }
  }

  async exportCsv(tenantId: string, q: MessageQuery): Promise<string> {
    const rows = await this.db.withTenant(tenantId, (tx) => this.select(tx, this.where(tenantId, q)).limit(MAX_EXPORT));
    const date = (d: Date) => d.toLocaleString('sv-SE', { timeZone: 'Africa/Nairobi' });
    return [
      csvRow(['Date', 'Customer', 'Account', 'Sent to', 'Type', 'Channel', 'Result', 'Reason', 'SMS parts', 'Cost KES']),
      ...rows.map(({ l, result, customerName, accountNumber }) =>
        csvRow([date(l.createdAt), customerName, accountNumber, l.toMasked, typeOf(l.messageClass), l.channel, result, plainReason(result, l.error, l.channel), l.segments, l.chargedCents === null ? null : kes(l.chargedCents).toFixed(2)]),
      ),
    ].join('\r\n');
  }

  // ---------------------------------------------------------------- sending again

  /** What the row alone says. Whether the customer may still get it is checked when it is sent. */
  private refusal(l: typeof log.$inferSelect, result: MessageResult): Refusal | null {
    if (l.channel !== 'sms') return 'email';
    if (l.resentAt) return 'again';
    if (result === 'delivered') return 'delivered';
    if (result === 'sent' || result === 'waiting') return 'sent';
    if (l.bodyHidden || (MESSAGE_TYPES.code as readonly string[]).includes(l.messageClass)) return 'hidden';
    if (!l.bodyEnc) return 'no_text';
    return l.customerId ? null : 'no_customer';
  }

  /** Who can get what, to the customer's phone as it is now. */
  private async plan(tx: Tx, tenantId: string, ids: string[]) {
    const rows = await tx
      .select({ l: log, result: resultOf, phone: customers.phone, name: customers.fullName, deletedAt: customers.deletedAt })
      .from(log)
      .leftJoin(customers, eq(customers.id, log.customerId))
      .where(and(eq(log.tenantId, tenantId), inArray(log.id, ids), lastTry));
    const byId = new Map(rows.map((r) => [r.l.id, r]));
    const refused: { id: string; reason: string; code: Refusal }[] = [];
    const ready: { id: string; to: string; text: string; parts: number; row: typeof log.$inferSelect }[] = [];
    for (const id of new Set(ids)) {
      const r = byId.get(id);
      let code: Refusal | null = r ? this.refusal(r.l, r.result) : 'not_found';
      if (!code && (r!.deletedAt || !r!.phone || !normalizeKePhone(r!.phone))) code = 'customer_gone';
      if (!code && r!.l.messageClass === 'marketing' && !(await agreedToMarketing(tx, tenantId, { customerId: r!.l.customerId! }))) code = 'no_consent';
      const text = code ? null : this.open(r!.l.bodyEnc!, tenantId);
      if (!code && !text) code = 'no_text';
      if (code) refused.push({ id, code, reason: REFUSED[code] });
      else ready.push({ id, to: r!.phone!, text: text!, parts: countSmsSegments(text!), row: r!.l });
    }
    return { ready, refused };
  }

  /** What only NetPort's own line costs: messages the ISP's gateway carries are free here. */
  private async costOf(tenantId: string, ready: { parts: number; row: { messageClass: DeliveryMessageClass } }[]) {
    const bal = await this.credits.getBalance(tenantId);
    const { balanceCents, priceCents } = bal;
    const paid = new Map<DeliveryMessageClass, boolean>();
    let cents = 0;
    for (const r of ready) {
      const c = r.row.messageClass;
      if (!paid.has(c)) paid.set(c, this.credits.isBillableClass(c) && (await this.router.platformCarries(tenantId, c)));
      if (paid.get(c)) cents += r.parts * priceCents;
    }
    return { cents, balanceCents, warning: this.credits.afterSpending(bal, cents) };
  }

  /** Shown and confirmed before anything is sent. */
  async previewResend(s: StaffPrincipal, ids: string[]) {
    const { ready, refused } = await this.db.withTenant(s.tenantId, (tx) => this.plan(tx, s.tenantId, ids));
    const { cents, balanceCents, warning } = await this.costOf(s.tenantId, ready);
    return {
      messages: ready.length,
      parts: ready.reduce((n, r) => n + r.parts, 0),
      costKes: kes(cents),
      enough: cents <= balanceCents,
      balanceWarning: warning,
      /** Some may have arrived the first time. */
      mayArriveTwice: ready.filter((r) => r.row.status === 'unknown').length,
      refused,
    };
  }

  /** Each message is claimed first and its key comes from it, so a double click or a retry sends one SMS. */
  async resend(s: StaffPrincipal, ids: string[]) {
    const { ready, refused } = await this.db.withTenant(s.tenantId, (tx) => this.plan(tx, s.tenantId, ids));
    const { cents, balanceCents } = await this.costOf(s.tenantId, ready);
    if (cents > balanceCents) throw this.credits.notEnough(cents, balanceCents);
    let queued = 0;
    for (const r of ready) {
      const mine = await this.db.withTenant(s.tenantId, (tx) => tx.update(log).set({ resentAt: new Date() }).where(and(eq(log.id, r.id), isNull(log.resentAt))).returning({ id: log.id }));
      if (!mine.length) {
        refused.push({ id: r.id, code: 'again', reason: REFUSED.again });
        continue;
      }
      try {
        await this.messaging.queueSms(r.to, r.text, {
          jobId: `resend:${r.id}`,
          tenantId: s.tenantId,
          messageClass: r.row.messageClass,
          relatedType: r.row.relatedType,
          relatedId: r.row.relatedId,
          customerId: r.row.customerId,
          resendOfId: r.id,
        });
        queued++;
      } catch (err) {
        // Not in the queue: free it, so it can be tried again. If it did get there, the key stops a second SMS.
        this.logger.error({ err: (err as Error).message, messageId: r.id }, 'Could not queue a message to send again');
        await this.db.withTenant(s.tenantId, (tx) => tx.update(log).set({ resentAt: null }).where(eq(log.id, r.id)));
        refused.push({ id: r.id, code: 'not_found', reason: 'It could not be sent just now. Try again in a minute.' });
      }
    }
    return { queued, refused };
  }

  // ---------------------------------------------------------------- settings

  async settings(tenantId: string) {
    const [row] = await this.db.withTenant(tenantId, (tx) => tx.select({ senderId: tenantSettings.smsSenderId, platformFallback: tenantSettings.smsPlatformFallback }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)));
    return { senderId: row?.senderId ?? null, platformFallback: row?.platformFallback ?? true };
  }

  async updateSettings(tenantId: string, patch: { senderId?: string | null; platformFallback?: boolean }) {
    await this.db.withTenant(tenantId, async (tx) => {
      const set = {
        ...(patch.senderId !== undefined ? { smsSenderId: patch.senderId?.trim() || null } : {}),
        ...(patch.platformFallback !== undefined ? { smsPlatformFallback: patch.platformFallback } : {}),
      };
      if (Object.keys(set).length) await tx.update(tenantSettings).set(set).where(eq(tenantSettings.tenantId, tenantId));
    });
    this.router.invalidate(tenantId);
    return this.settings(tenantId);
  }
}
