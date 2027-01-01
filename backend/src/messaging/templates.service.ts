import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  messageTemplates,
  type MessageChannel,
  type MessageEventKey,
} from '../database/schema';
import { badRequest, notFound } from '../common/errors';
import { listOf } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import {
  DEFAULT_MESSAGE_TEMPLATES,
  MESSAGE_EVENT_KEYS,
  MESSAGE_TEMPLATE_VARS,
  SYSTEM_MESSAGE_EVENT_KEYS,
  eventTitle,
  notificationTypeFor,
  renderMessage,
  renderTemplate,
  sanitizePlainText,
  type MessageTemplateVar,
} from './default-message-templates';

export type TemplateVars = Partial<Record<MessageTemplateVar, string>>;

export function toTemplateDto(r: typeof messageTemplates.$inferSelect) {
  return {
    id: r.id,
    eventKey: r.eventKey,
    channel: r.channel,
    name: r.name,
    body: r.body,
    active: r.active,
    isCustom: r.eventKey === 'broadcast',
    updatedAt: r.updatedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}

@Injectable()
export class TemplatesService {
  constructor(private readonly db: DatabaseService) {}

  /** Seed defaults for a new tenant (idempotent via unique index). */
  async seedForTenant(tx: Tx, tenantId: string): Promise<void> {
    await tx
      .insert(messageTemplates)
      .values(DEFAULT_MESSAGE_TEMPLATES.map((t) => ({ tenantId, eventKey: t.eventKey, channel: t.channel, body: t.body })))
      .onConflictDoNothing();
  }

  list(s: StaffPrincipal) {
    return this.db.tx(async (tx) => {
      const rows = await tx
        .select()
        .from(messageTemplates)
        .where(eq(messageTemplates.tenantId, s.tenantId))
        .orderBy(asc(messageTemplates.eventKey), asc(messageTemplates.channel));
      // Also when a release added a message: an ISP that started before it gets the standard text to edit.
      if (SYSTEM_MESSAGE_EVENT_KEYS.some((k) => !rows.some((r) => r.eventKey === k))) {
        await this.seedForTenant(tx, s.tenantId);
        const seeded = await tx
          .select()
          .from(messageTemplates)
          .where(eq(messageTemplates.tenantId, s.tenantId))
          .orderBy(asc(messageTemplates.eventKey), asc(messageTemplates.channel));
        return listOf(seeded.map(toTemplateDto));
      }
      return listOf(rows.map(toTemplateDto));
    });
  }

  async create(
    s: StaffPrincipal,
    input: { name: string; body: string; channel?: MessageChannel; eventKey?: MessageEventKey },
  ) {
    const name = sanitizePlainText(input.name, 80);
    if (name.length < 2) throw badRequest('TEMPLATE_INVALID', 'Name must be at least 2 characters');
    const body = input.body.trim();
    if (body.length < 3 || body.length > 500) throw badRequest('TEMPLATE_INVALID', 'Body must be 3–500 characters');
    const channel: MessageChannel = input.channel ?? 'in_app';
    const eventKey: MessageEventKey = input.eventKey ?? 'broadcast';
    if (eventKey !== 'broadcast') {
      throw badRequest('TEMPLATE_INVALID', 'Only custom broadcast templates can be created; edit system events in place');
    }
    if (channel !== 'sms' && channel !== 'in_app') {
      throw badRequest('TEMPLATE_INVALID', 'Channel must be sms or in_app');
    }
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .insert(messageTemplates)
        .values({ tenantId: s.tenantId, eventKey, channel, name, body, active: true })
        .returning();
      return toTemplateDto(row);
    });
  }

  async update(s: StaffPrincipal, id: string, patch: { body?: string; active?: boolean; name?: string }) {
    if (patch.body !== undefined) {
      const trimmed = patch.body.trim();
      if (trimmed.length < 3 || trimmed.length > 500) throw badRequest('TEMPLATE_INVALID', 'Body must be 3–500 characters');
      patch = { ...patch, body: trimmed };
    }
    if (patch.name !== undefined) {
      const name = sanitizePlainText(patch.name, 80);
      if (name.length < 2) throw badRequest('TEMPLATE_INVALID', 'Name must be at least 2 characters');
      patch = { ...patch, name };
    }
    return this.db.tx(async (tx) => {
      const [existing] = await tx
        .select()
        .from(messageTemplates)
        .where(and(eq(messageTemplates.id, id), eq(messageTemplates.tenantId, s.tenantId)));
      if (!existing) throw notFound('Message template', 'TEMPLATE_NOT_FOUND');
      if (patch.name !== undefined && existing.eventKey !== 'broadcast') {
        throw badRequest('TEMPLATE_INVALID', 'System event templates do not use a custom name');
      }
      const [row] = await tx
        .update(messageTemplates)
        .set({
          ...(patch.body !== undefined ? { body: patch.body } : {}),
          ...(patch.active !== undefined ? { active: patch.active } : {}),
          ...(patch.name !== undefined ? { name: patch.name } : {}),
        })
        .where(and(eq(messageTemplates.id, id), eq(messageTemplates.tenantId, s.tenantId)))
        .returning();
      if (!row) throw notFound('Message template', 'TEMPLATE_NOT_FOUND');
      return toTemplateDto(row);
    });
  }

  async remove(s: StaffPrincipal, id: string) {
    return this.db.tx(async (tx) => {
      const [existing] = await tx
        .select()
        .from(messageTemplates)
        .where(and(eq(messageTemplates.id, id), eq(messageTemplates.tenantId, s.tenantId)));
      if (!existing) throw notFound('Message template', 'TEMPLATE_NOT_FOUND');
      if (existing.eventKey !== 'broadcast') {
        throw badRequest('TEMPLATE_LOCKED', 'System event templates cannot be deleted — deactivate them instead');
      }
      await tx.delete(messageTemplates).where(eq(messageTemplates.id, id));
      return { success: true as const };
    });
  }

  preview(body: string, vars: TemplateVars) {
    const sample: TemplateVars = {
      name: 'Jane',
      plan: 'Home 10Mbps',
      amount: '2,500',
      account: 'ABC1001',
      paybill: '123456',
      due_date: '25 Nov',
      ...vars,
    };
    return {
      preview: renderTemplate(body, sample),
      vars: MESSAGE_TEMPLATE_VARS,
      eventKeys: MESSAGE_EVENT_KEYS,
      systemEventKeys: SYSTEM_MESSAGE_EVENT_KEYS,
    };
  }

  async getActive(tx: Tx, tenantId: string, eventKey: MessageEventKey, channel: MessageChannel) {
    const [row] = await tx
      .select()
      .from(messageTemplates)
      .where(
        and(
          eq(messageTemplates.tenantId, tenantId),
          eq(messageTemplates.eventKey, eventKey),
          eq(messageTemplates.channel, channel),
          eq(messageTemplates.active, true),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Render in-app + SMS bodies for an event (falls back to defaults if not seeded). */
  resolveBodies(eventKey: MessageEventKey, vars: TemplateVars, templates: { channel: MessageChannel; body: string }[]) {
    const defIn = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.eventKey === eventKey && t.channel === 'in_app');
    const defSms = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.eventKey === eventKey && t.channel === 'sms');
    const inApp = templates.find((t) => t.channel === 'in_app')?.body ?? defIn?.body ?? '';
    const sms = templates.find((t) => t.channel === 'sms')?.body ?? defSms?.body ?? inApp;
    const title = eventTitle(eventKey);
    // An ISP's text that needs a value we don't have falls back to the standard one, then to the title.
    const text = (own: string, standard?: string) => renderMessage(own, vars) || renderMessage(standard ?? '', vars) || `${title}.`;
    return {
      title,
      type: notificationTypeFor(eventKey),
      inAppBody: text(inApp, defIn?.body),
      smsBody: text(sms, defSms?.body),
    };
  }
}
