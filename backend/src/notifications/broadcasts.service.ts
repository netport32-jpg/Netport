import { Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import {
  broadcasts,
  messageTemplates,
  notifications,
  staffUsers,
  tenantSettings,
  type BroadcastSmsStatus,
  type NotificationType,
} from '../database/schema';
import type { StaffPrincipal } from '../common/principal';
import { badRequest } from '../common/errors';
import { offsetOf, paged, type PageQuery } from '../common/pagination';
import { MessagingCreditsService } from '../messaging/messaging-credits.service';
import { MessagingService } from '../messaging/messaging.service';
import { countSmsSegments } from '../messaging/sms-segments';
import { resolveSmsSender } from '../messaging/sms-resolve';
import { chunk, segmentRecipients } from '../marketing/segments';
import { ConsentService } from '../messaging/consent.service';
import { SmsRouter } from '../messaging/gateways/sms-router.service';

export { resolveSmsSender };

export type BroadcastRow = typeof broadcasts.$inferSelect;
type BroadcastSegment = BroadcastRow['segment'];
type BroadcastChannel = BroadcastRow['channels'][number];

export interface BroadcastInput {
  type: NotificationType;
  title: string;
  body: string;
  segment: BroadcastSegment;
  channels: BroadcastChannel[];
  /** Optional message template to use as body (title still from input). */
  templateId?: string | null;
}

const RECIPIENT_CAP = 20_000;
const INSERT_BATCH = 1000;
const SMS_CONCURRENCY = 100;

export function toBroadcastDto(b: BroadcastRow, createdByName: string | null) {
  return {
    id: b.id,
    ispId: b.tenantId,
    type: b.type,
    title: b.title,
    body: b.body,
    segment: b.segment,
    channels: b.channels,
    recipientCount: b.recipientCount,
    smsStatus: b.smsStatus,
    smsError: b.smsError,
    templateId: b.templateId,
    createdById: b.createdById,
    createdByName,
    createdAt: b.createdAt.toISOString(),
  };
}

@Injectable()
export class BroadcastsService {
  private readonly logger = new Logger(BroadcastsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly messaging: MessagingService,
    private readonly credits: MessagingCreditsService,
    private readonly router: SmsRouter,
    private readonly consent: ConsentService,
  ) {}

  list(q: PageQuery) {
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(broadcasts);
      const rows = await tx
        .select({ b: broadcasts, createdByName: staffUsers.fullName })
        .from(broadcasts)
        .leftJoin(staffUsers, eq(staffUsers.id, broadcasts.createdById))
        .orderBy(desc(broadcasts.createdAt))
        .limit(q.limit)
        .offset(offsetOf(q));
      return paged(
        rows.map((r) => toBroadcastDto(r.b, r.createdByName)),
        total,
        q,
      );
    });
  }

  /** Who a broadcast would reach, before sending: promotional ones only reach customers who opted in (§7.4). */
  async audience(s: StaffPrincipal, segment: BroadcastSegment, type: NotificationType, message?: string) {
    const promo = type === 'promo';
    return this.db.tx(async (tx) => {
      const all = await segmentRecipients(tx, segment, RECIPIENT_CAP);
      const reach = promo ? await segmentRecipients(tx, segment, RECIPIENT_CAP, { consentedOnly: true }) : all;
      const messageClass = promo ? 'marketing' : 'broadcast';
      const footer = promo ? await this.consent.optOutFooter(tx, s.tenantId) : null;
      const sms = message ? [message, footer].filter(Boolean).join('\n') : null;
      const viaCredits = await this.router.platformCarries(s.tenantId, messageClass);
      const segmentsPer = sms ? countSmsSegments(sms) : null;
      return {
        segment,
        total: all.length,
        recipients: reach.length,
        excludedNoConsent: all.length - reach.length,
        optOutFooter: footer,
        segmentsPerMessage: segmentsPer,
        totalSegments: segmentsPer === null ? null : segmentsPer * reach.length,
        paidWithCredits: viaCredits,
        balanceSegments: viaCredits ? (await this.credits.getBalance(s.tenantId)).balanceSegments : null,
      };
    });
  }

  /**
   * In-app rows are written atomically with the broadcast. SMS goes through the tenant's route (§18):
   * credits are checked up front only when NetPort's provider carries this class.
   * Promotional broadcasts reach consenting customers only and carry an opt-out line.
   */
  async send(s: StaffPrincipal, input: BroadcastInput) {
    const wantsSms = input.channels.includes('sms');
    const promo = input.type === 'promo';
    const messageClass = promo ? ('marketing' as const) : ('broadcast' as const);
    const { broadcast, recipients, smsStatus, smsMessage } = await this.db.tx(async (tx) => {
      const recipients = await segmentRecipients(tx, input.segment, RECIPIENT_CAP, { consentedOnly: promo });
      let body = input.body;
      const templateId: string | null = input.templateId ?? null;
      if (templateId) {
        const [tpl] = await tx
          .select()
          .from(messageTemplates)
          .where(and(eq(messageTemplates.id, templateId), eq(messageTemplates.tenantId, s.tenantId)));
        if (!tpl) throw badRequest('TEMPLATE_NOT_FOUND', 'Message template not found');
        body = tpl.body;
      }
      // Everyone gets the same text, so a value such as {{name}} would arrive as it is written.
      if (/\{\{.*?\}\}/.test(`${input.title} ${body}`)) {
        throw badRequest('BROADCAST_HAS_PLACEHOLDERS', 'This message goes to many people at once, so it cannot use {{name}} or other {{values}}. Remove them and send again.');
      }
      let smsStatus: BroadcastSmsStatus = 'not_requested';
      let smsError: string | null = null;
      let smsMessage = `${input.title}: ${body}`;
      if (wantsSms) {
        if (promo) smsMessage = `${smsMessage}\n${await this.consent.optOutFooter(tx, s.tenantId)}`;
        const viaCredits = await this.router.platformCarries(s.tenantId, messageClass);
        const [settings] = await tx.select({ senderId: tenantSettings.smsSenderId }).from(tenantSettings).where(eq(tenantSettings.tenantId, s.tenantId));
        if (viaCredits && !resolveSmsSender(settings?.senderId)) {
          smsStatus = 'failed';
          smsError = 'SMS sender ID is not configured for this workspace. Set a branded sender or add your own SMS gateway.';
        } else {
          if (viaCredits) {
            // Fail closed: estimate total segments vs prepaid balance before fan-out.
            const perMsg = countSmsSegments(smsMessage);
            const needed = perMsg * recipients.length;
            const bal = await this.credits.getBalance(s.tenantId);
            if (needed > bal.balanceSegments) {
              throw badRequest(
                'INSUFFICIENT_SMS_CREDITS',
                `Not enough SMS credits for this broadcast (need ~${needed} segments, have ${bal.balanceSegments}). Recharge under Settings → Messaging.`,
                { needed, balance: bal.balanceSegments, segmentsPerMessage: perMsg, recipients: recipients.length },
              );
            }
          }
          smsStatus = 'queued';
        }
      }
      const [b] = await tx
        .insert(broadcasts)
        .values({
          tenantId: s.tenantId,
          type: input.type,
          title: input.title,
          body,
          segment: input.segment,
          channels: input.channels,
          recipientCount: recipients.length,
          smsStatus,
          smsError,
          templateId,
          createdById: s.id,
        })
        .returning();
      if (input.channels.includes('in_app')) {
        for (const part of chunk(recipients, INSERT_BATCH)) {
          await tx
            .insert(notifications)
            .values(
              part.map((c) => ({
                tenantId: s.tenantId,
                customerId: c.id,
                type: input.type,
                title: input.title,
                body,
                broadcastId: b.id,
                dedupeKey: `bc:${b.id}:${c.id}`,
              })),
            )
            .onConflictDoNothing();
        }
      }
      return { broadcast: b, recipients, smsStatus, smsMessage };
    });

    if (smsStatus === 'queued' && recipients.length) {
      void this.queueSms(broadcast, recipients, smsMessage, messageClass, s.tenantId);
    }
    return toBroadcastDto(broadcast, s.name);
  }

  /** Deterministic job ids make a retried fan-out a no-op per recipient. */
  private async queueSms(b: BroadcastRow, recipients: { id: string; phone: string }[], message: string, messageClass: 'marketing' | 'broadcast', tenantId: string) {
    let failed = 0;
    for (const part of chunk(recipients, SMS_CONCURRENCY)) {
      await Promise.all(
        part.map((r) =>
          this.messaging
            .queueSms(r.phone, message, {
              jobId: `bcsms:${b.id}:${r.id}`,
              tenantId,
              messageClass,
              relatedType: 'broadcast',
              relatedId: b.id,
            })
            .catch(() => {
              failed++;
            }),
        ),
      );
    }
    if (failed) this.logger.error({ broadcastId: b.id, failed, total: recipients.length }, 'Some broadcast SMS could not be queued');
  }
}
