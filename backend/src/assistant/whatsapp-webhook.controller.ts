import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, HttpCode, Logger, NotFoundException, Param, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { Public } from '../common/decorators';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { assistantMessages } from '../database/schema';
import { verifyMetaSignature } from '../whatsapp/graph.client';
import { verifyTwilioSignature } from '../whatsapp/providers';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { AssistantService } from './assistant.service';

interface WaMessage {
  id: string;
  from: string;
  type: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
}
interface WaChangeValue {
  metadata?: { phone_number_id?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: WaMessage[];
  statuses?: { id: string; status: string }[];
}
interface WaPayload {
  object?: string;
  entry?: { changes?: { field?: string; value?: WaChangeValue }[] }[];
}

const NON_TEXT: Record<string, string> = {
  image: 'a photo',
  video: 'a video',
  audio: 'a voice note',
  document: 'a document',
  sticker: 'a sticker',
  location: 'a location',
  contacts: 'a contact card',
};

function textOf(m: WaMessage): string {
  if (m.type === 'text') return m.text?.body ?? '';
  if (m.type === 'button') return m.button?.text ?? '';
  if (m.type === 'interactive') return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '';
  // A thumbs-up or a "number changed" notice is not something to answer.
  if (m.type === 'reaction' || m.type === 'system') return '';
  return `[The customer sent ${NON_TEXT[m.type] ?? 'a message type'} that can't be read here; ask them to type it.]`;
}

const safeEqual = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * WhatsApp Cloud API webhook (one URL for every ISP). The phone-number-ID in each change maps
 * to exactly one tenant before anything is read (§19.3). Signed with the app secret.
 */
@SkipThrottle()
@Public()
@Controller('webhooks/whatsapp')
export class WhatsappWebhookController {
  private readonly logger = new Logger(WhatsappWebhookController.name);

  constructor(
    private readonly assistant: AssistantService,
    private readonly whatsapp: WhatsappService,
    private readonly db: DatabaseService,
  ) {}

  /** Meta's subscription handshake. */
  @Get()
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string, @Res() res: Response) {
    if (mode === 'subscribe' && env.META_WEBHOOK_VERIFY_TOKEN && typeof token === 'string' && safeEqual(token, env.META_WEBHOOK_VERIFY_TOKEN) && /^[\w-]{1,128}$/.test(challenge ?? '')) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).type('text/plain').send('Forbidden');
  }

  @Post()
  @HttpCode(200)
  async receive(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-hub-signature-256') signature?: string) {
    if (!verifyMetaSignature(req.rawBody, signature, env.META_APP_SECRET)) throw new UnauthorizedException();
    const payload = req.body as WaPayload;
    if (payload?.object !== 'whatsapp_business_account') return { received: true };
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== 'messages' || !change.value?.metadata?.phone_number_id) continue;
        const tenantId = await this.whatsapp.tenantForPhoneNumberId(change.value.metadata.phone_number_id);
        if (!tenantId) {
          this.logger.warn({ phoneNumberId: change.value.metadata.phone_number_id }, 'WhatsApp webhook for an unknown number');
          continue;
        }
        await this.handle(tenantId, change.value);
      }
    }
    return { received: true };
  }

  /** 360dialog: Meta's payload format, delivered to a per-connection secret URL (360dialog doesn't sign). */
  @Post('d360/:token')
  @HttpCode(200)
  async receive360(@Param('token') token: string, @Req() req: Request) {
    const conn = await this.whatsapp.byWebhookToken('dialog360', token);
    if (!conn) throw new NotFoundException();
    const payload = req.body as WaPayload;
    for (const entry of payload?.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field === 'messages' && change.value) await this.handle(conn.tenantId, change.value);
      }
    }
    return { received: true };
  }

  /** Twilio: form fields, signed with the ISP's auth token. Answers empty TwiML (the reply goes out separately). */
  @Post('twilio/:token')
  async receiveTwilio(@Param('token') token: string, @Req() req: Request, @Res() res: Response, @Headers('x-twilio-signature') signature?: string) {
    const conn = await this.whatsapp.byWebhookToken('twilio', token);
    if (!conn) throw new NotFoundException();
    const f = (req.body ?? {}) as Record<string, string>;
    if (!verifyTwilioSignature(conn.url, f, conn.secret, signature)) throw new UnauthorizedException();
    const from = (f.WaId || (f.From ?? '').replace(/^whatsapp:\+?/, '')).replace(/\D/g, '');
    if (f.MessageSid && /^\d{8,15}$/.test(from)) {
      const media = Number(f.NumMedia ?? 0) > 0;
      const text = f.Body?.trim() || (media ? "[The customer sent a photo or file that can't be read here; ask them to type it.]" : '');
      if (text) await this.assistant.intake({ tenantId: conn.tenantId, channel: 'whatsapp', waPhone: from, waName: f.ProfileName || null, text, externalId: f.MessageSid });
      await this.whatsapp.touchInbound(conn.tenantId);
    } else if (f.MessageSid && f.MessageStatus && ['sent', 'delivered', 'read', 'failed', 'undelivered'].includes(f.MessageStatus)) {
      const status = f.MessageStatus === 'undelivered' ? 'failed' : f.MessageStatus;
      await this.db.withTenant(conn.tenantId, (tx) => tx.update(assistantMessages).set({ deliveryStatus: status }).where(eq(assistantMessages.externalId, f.MessageSid)));
    }
    res.status(200).type('text/xml').send('<Response></Response>');
  }

  private async handle(tenantId: string, v: WaChangeValue) {
    const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]));
    for (const m of v.messages ?? []) {
      if (!/^\d{8,15}$/.test(m.from)) continue;
      await this.assistant.intake({ tenantId, channel: 'whatsapp', waPhone: m.from, waName: names.get(m.from) ?? null, text: textOf(m), externalId: m.id });
    }
    if (v.messages?.length) await this.whatsapp.touchInbound(tenantId);
    for (const s of v.statuses ?? []) {
      if (!['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
      await this.db.withTenant(tenantId, (tx) => tx.update(assistantMessages).set({ deliveryStatus: s.status }).where(eq(assistantMessages.externalId, s.id)));
    }
  }
}
