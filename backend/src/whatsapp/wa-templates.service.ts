import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { DEFAULT_NOTIFICATION_PREFS, tenantSettings, whatsappConnections, whatsappTemplates, type MessageEventKey, type WhatsappTemplateLanguage, type WhatsappTemplateStatus } from '../database/schema';
import { decryptSecret } from '../common/crypto';
import { badRequest, notFound, unprocessable } from '../common/errors';
import type { TemplateVars } from '../messaging/templates.service';
import { GraphClient, GraphError } from './graph.client';
import { dialog360, twilioWa } from './providers';
import { WA_PRESETS, WA_SAMPLE, checkWaBody, renderWa, waTemplateName, waValues } from './wa-templates';

type Row = typeof whatsappTemplates.$inferSelect;
const PARAMS = new Set<string>(Object.keys(WA_SAMPLE));
const META_STATUS: Record<string, WhatsappTemplateStatus> = { APPROVED: 'approved', PENDING: 'pending', IN_APPEAL: 'pending', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'rejected', submitted: 'pending', approved: 'approved', rejected: 'rejected', paused: 'paused' };

const dto = (r: Row) => ({
  id: r.id,
  eventKey: r.eventKey,
  name: r.name,
  language: r.language,
  category: r.category,
  body: r.body,
  params: r.params,
  status: r.status,
  providerRef: r.providerRef,
  rejectionReason: r.rejectionReason,
  submittedAt: r.submittedAt?.toISOString() ?? null,
  preview: renderWa(r.body, waValues(r.params, WA_SAMPLE)),
});

/**
 * WhatsApp message templates: the pre-approved notices WhatsApp requires for messages a business
 * starts (receipts, reminders) outside a 24-hour chat. Meta reviews each one; once approved,
 * notices can go on WhatsApp first, with SMS as the fallback.
 */
@Injectable()
export class WaTemplatesService {
  private readonly logger = new Logger(WaTemplatesService.name);
  private graphClient: GraphClient | null = null;

  constructor(private readonly db: DatabaseService) {}

  private graph() {
    return (this.graphClient ??= new GraphClient());
  }

  private async connection(tenantId: string) {
    const [c] = await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappConnections).where(eq(whatsappConnections.tenantId, tenantId)));
    return c ?? null;
  }

  async list(tenantId: string) {
    const rows = await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappTemplates).where(eq(whatsappTemplates.tenantId, tenantId)).orderBy(asc(whatsappTemplates.eventKey)));
    const c = await this.connection(tenantId);
    const [prefs] = await this.db.withTenant(tenantId, (tx) => tx.select({ p: tenantSettings.notificationPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)));
    return {
      whatsappFirst: !!prefs?.p.whatsappFirst,
      data: rows.map(dto),
      presets: WA_PRESETS.map((p) => ({ eventKey: p.eventKey, label: p.label, params: p.params, body: p.body })),
      provider: c?.provider ?? null,
      sample: WA_SAMPLE,
    };
  }

  async upsert(tenantId: string, input: { eventKey: MessageEventKey; language: WhatsappTemplateLanguage; body: string; params: string[] }) {
    if (!WA_PRESETS.some((p) => p.eventKey === input.eventKey)) throw badRequest('BAD_EVENT', 'WhatsApp notices are available for receipts, reminders and service changes');
    if (input.params.some((p) => !PARAMS.has(p))) throw badRequest('BAD_PARAM', `Values can be: ${[...PARAMS].join(', ')}`);
    const err = checkWaBody(input.body, input.params);
    if (err) throw badRequest('BAD_TEMPLATE', err);
    return this.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx
        .select()
        .from(whatsappTemplates)
        .where(and(eq(whatsappTemplates.tenantId, tenantId), eq(whatsappTemplates.eventKey, input.eventKey), eq(whatsappTemplates.language, input.language)));
      // An approved template can't be edited at Meta; a changed text has to be submitted again.
      const values = { body: input.body, params: input.params, status: 'draft' as const, providerRef: null, rejectionReason: null, submittedAt: null, updatedAt: new Date() };
      if (cur) {
        if (cur.body === input.body && cur.params.join() === input.params.join()) return dto(cur);
        const [row] = await tx.update(whatsappTemplates).set(values).where(eq(whatsappTemplates.id, cur.id)).returning();
        return dto(row);
      }
      const [row] = await tx
        .insert(whatsappTemplates)
        .values({ tenantId, eventKey: input.eventKey, name: waTemplateName(input.eventKey), language: input.language, ...values })
        .returning();
      return dto(row);
    });
  }

  /** Notices go on WhatsApp first (approved templates), SMS as the fallback. */
  async setWhatsappFirst(tenantId: string, enabled: boolean) {
    await this.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx.select({ p: tenantSettings.notificationPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
      await tx
        .update(tenantSettings)
        .set({ notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, ...(s?.p ?? {}), whatsappFirst: enabled } })
        .where(eq(tenantSettings.tenantId, tenantId));
    });
    return { whatsappFirst: enabled };
  }

  async remove(tenantId: string, id: string) {
    await this.db.withTenant(tenantId, (tx) => tx.delete(whatsappTemplates).where(and(eq(whatsappTemplates.id, id), eq(whatsappTemplates.tenantId, tenantId))));
    return { ok: true };
  }

  private async row(tenantId: string, id: string) {
    const [r] = await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappTemplates).where(and(eq(whatsappTemplates.id, id), eq(whatsappTemplates.tenantId, tenantId))));
    if (!r) throw notFound('Template', 'TEMPLATE_NOT_FOUND');
    return r;
  }

  private async save(tenantId: string, id: string, patch: Partial<Row>) {
    const [r] = await this.db.withTenant(tenantId, (tx) => tx.update(whatsappTemplates).set({ ...patch, updatedAt: new Date() }).where(eq(whatsappTemplates.id, id)).returning());
    return dto(r);
  }

  /** Sends the template to Meta (directly or through 360dialog) for review. */
  async submit(tenantId: string, id: string) {
    const r = await this.row(tenantId, id);
    const c = await this.connection(tenantId);
    if (!c) throw unprocessable('WHATSAPP_NOT_CONNECTED', 'Connect WhatsApp first');
    if (c.provider === 'twilio') throw unprocessable('TWILIO_MANUAL', 'With Twilio, create this template in the Twilio console (Content Template Builder), then paste its Content SID here');
    const payload = {
      name: r.name,
      language: r.language,
      category: r.category,
      components: [{ type: 'BODY', text: r.body, ...(r.params.length ? { example: { body_text: [waValues(r.params, WA_SAMPLE)] } } : {}) }],
    };
    const secret = decryptSecret(c.tokenEnc, tenantId);
    try {
      const res =
        c.provider === 'dialog360'
          ? await dialog360.createTemplate(secret, payload)
          : await (async () => {
              if (!c.wabaId) throw unprocessable('NO_WABA', 'Reconnect WhatsApp so NetPort knows your WhatsApp Business Account');
              return this.graph().createTemplate(c.wabaId, secret, payload);
            })();
      return this.save(tenantId, id, { status: META_STATUS[res.status] ?? 'pending', providerRef: res.id ?? null, rejectionReason: null, submittedAt: new Date() });
    } catch (err) {
      if (err instanceof GraphError) throw unprocessable('SUBMIT_FAILED', err.message);
      throw err;
    }
  }

  /** Twilio: the ISP made and got the template approved in Twilio; we store its Content SID. */
  async setTwilioSid(tenantId: string, id: string, sid: string) {
    await this.row(tenantId, id);
    return this.save(tenantId, id, { providerRef: sid, status: 'approved', submittedAt: new Date(), rejectionReason: null });
  }

  /** Asks Meta / 360dialog for the latest review result of every submitted template. */
  async refresh(tenantId: string) {
    const c = await this.connection(tenantId);
    if (!c || c.provider === 'twilio') return this.list(tenantId);
    const rows = (await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappTemplates).where(eq(whatsappTemplates.tenantId, tenantId)))).filter((r) => r.status !== 'draft');
    if (!rows.length) return this.list(tenantId);
    const secret = decryptSecret(c.tokenEnc, tenantId);
    try {
      const remote =
        c.provider === 'dialog360'
          ? await dialog360.listTemplates(secret)
          : c.wabaId
            ? (await Promise.all([...new Set(rows.map((r) => r.name))].map((n) => this.graph().listTemplates(c.wabaId!, secret, n)))).flat()
            : [];
      for (const r of rows) {
        const m = remote.find((x) => x.name === r.name && x.language.toLowerCase().startsWith(r.language));
        if (!m) continue;
        const status = META_STATUS[m.status] ?? r.status;
        if (status !== r.status || (m.rejected_reason ?? null) !== r.rejectionReason) {
          await this.save(tenantId, r.id, { status, rejectionReason: m.rejected_reason && m.rejected_reason !== 'NONE' ? m.rejected_reason : null, providerRef: r.providerRef ?? m.id ?? null });
        }
      }
    } catch (err) {
      if (err instanceof GraphError) throw unprocessable('REFRESH_FAILED', err.message);
      throw err;
    }
    return this.list(tenantId);
  }

  /**
   * Send a notice on WhatsApp using the approved template for its event, in the customer's
   * language when there is one (else English, else any). Returns the message id, or null when
   * there's no approved template or no connection (the caller then uses SMS).
   */
  async sendNotice(tenantId: string, eventKey: string, to: string, vars: TemplateVars, language: WhatsappTemplateLanguage = 'en'): Promise<string | null> {
    const approved = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(whatsappTemplates)
        .where(and(eq(whatsappTemplates.tenantId, tenantId), eq(whatsappTemplates.eventKey, eventKey), eq(whatsappTemplates.status, 'approved'))),
    );
    const t = approved.find((r) => r.language === language) ?? approved.find((r) => r.language === 'en') ?? approved[0];
    if (!t) return null;
    const c = await this.connection(tenantId);
    if (!c || c.status === 'error') return null;
    const digits = to.replace(/\D/g, '').replace(/^0/, '254');
    const values = waValues(t.params, vars);
    const secret = decryptSecret(c.tokenEnc, tenantId);
    const template = { name: t.name, language: { code: t.language }, components: values.length ? [{ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) }] : [] };
    if (c.provider === 'twilio') return t.providerRef ? twilioWa.sendContent(c.config.accountSid, secret, c.config.fromNumber, digits, t.providerRef, values) : null;
    if (c.provider === 'dialog360') return dialog360.sendTemplate(secret, digits, template);
    return this.graph().sendTemplate(c.phoneNumberId, secret, digits, template);
  }
}
