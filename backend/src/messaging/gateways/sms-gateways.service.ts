import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { and, asc, eq, isNotNull, ne } from 'drizzle-orm';
import { env } from '../../config/env';
import { decryptSecret, encryptSecret, hashToken, randomToken } from '../../common/crypto';
import { badRequest, conflict, notFound } from '../../common/errors';
import { assertSafeUrl, OutboundBlockedError } from '../../common/outbound';
import type { StaffPrincipal } from '../../common/principal';
import { DatabaseService, type Tx } from '../../database/database.service';
import {
  tenantSettings,
  tenantSmsGateways,
  type GatewayHealth,
  type SenderIdStatus,
  type SmsRouteClass,
} from '../../database/schema';
import { MessagingCreditsService } from '../messaging-credits.service';
import { SmsGatewayClient } from './gateway.client';
import { httpSmsSpecSchema, missingValues, renderString, type HttpSmsSpec } from './gateway-spec';
import { presetByKey, SMS_PRESETS, specFor } from './presets';
import { SmsRouter } from './sms-router.service';

export type GatewayRow = typeof tenantSmsGateways.$inferSelect;

export interface GatewayInput {
  name: string;
  provider: string;
  spec?: HttpSmsSpec | null;
  config?: Record<string, string>;
  /** Only the secrets being set; omitted ones keep their stored value, '' clears. */
  secrets?: Record<string, string>;
  senderId?: string | null;
  senderIdStatus?: SenderIdStatus;
  classes?: SmsRouteClass[];
  priority?: number;
  isActive?: boolean;
}

const MAX_GATEWAYS = 8;
const SECRET_KEY = /^[A-Za-z0-9_]{1,40}$/;

export function webhookUrlsFor(token: string) {
  const base = `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/sms/${token}`;
  return { inbound: `${base}/inbound`, deliveryReports: `${base}/dlr` };
}

/** Public description of a preset (fields and docs, never a value). */
export function presetDto(p: (typeof SMS_PRESETS)[number]) {
  return {
    key: p.key,
    name: p.name,
    docsUrl: p.docsUrl,
    checkedOn: p.checkedOn,
    fields: p.fields,
    senderRequired: p.senderRequired,
    webhookHelp: p.webhookHelp ?? null,
    supportsInbound: !!p.spec.inbound,
    supportsDeliveryReports: !!p.spec.dlr,
  };
}

/** Values in provider replies we show on the test screen must never echo a secret back. */
export function scrub(text: string | null, secrets: Record<string, string>): string | null {
  if (!text) return text;
  let out = text;
  for (const v of Object.values(secrets)) if (v && v.length >= 4) out = out.split(v).join('••••');
  return out;
}

/**
 * The ISP's own SMS gateways (§18). A gateway is created switched off; a successful test SMS
 * verifies and switches it on. Changing how it sends (provider, URL, fields, keys, sender)
 * clears the verification and switches it off until tested again.
 */
@Injectable()
export class SmsGatewaysService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SmsGatewaysService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly client: SmsGatewayClient,
    private readonly router: SmsRouter,
    private readonly credits: MessagingCreditsService,
  ) {}

  presets() {
    return SMS_PRESETS.map(presetDto);
  }

  toDto(r: GatewayRow) {
    const preset = r.provider === 'http' ? null : presetByKey(r.provider);
    let token: string | null = null;
    try {
      token = decryptSecret(r.webhookTokenEnc, r.tenantId);
    } catch {
      token = null;
    }
    const spec = r.provider === 'http' ? r.spec : (preset?.spec ?? null);
    return {
      id: r.id,
      name: r.name,
      provider: r.provider,
      providerName: preset?.name ?? 'Custom HTTP',
      spec: r.provider === 'http' ? r.spec : null,
      config: r.config,
      secretKeys: r.secretKeys,
      senderId: r.senderId,
      senderIdStatus: r.senderIdStatus,
      classes: r.classes,
      priority: r.priority,
      isActive: r.isActive,
      verifiedAt: r.verifiedAt?.toISOString() ?? null,
      health: r.lastHealth,
      webhooks: token ? webhookUrlsFor(token) : null,
      supportsInbound: !!spec?.inbound,
      supportsDeliveryReports: !!spec?.dlr,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  list() {
    return this.db.tx(async (tx) => {
      const rows = await tx.select().from(tenantSmsGateways).orderBy(asc(tenantSmsGateways.priority), asc(tenantSmsGateways.createdAt));
      return rows.map((r) => this.toDto(r));
    });
  }

  private async load(tx: Tx, id: string): Promise<GatewayRow> {
    const [row] = await tx.select().from(tenantSmsGateways).where(eq(tenantSmsGateways.id, id));
    if (!row) throw notFound('SMS gateway', 'SMS_GATEWAY_NOT_FOUND');
    return row;
  }

  /** Checks the provider-specific parts and returns what to store. */
  private validate(input: { provider: string; spec?: HttpSmsSpec | null; config: Record<string, string>; secretKeys: string[]; senderId: string | null }) {
    if (input.provider === 'http') {
      const parsed = httpSmsSpecSchema.safeParse(input.spec);
      if (!parsed.success) throw badRequest('INVALID_CONNECTOR', parsed.error.issues[0]?.message ?? 'Invalid connector', { issues: parsed.error.issues.slice(0, 5) });
      const missing = missingValues(parsed.data, input.config, input.secretKeys);
      if (missing.length) throw badRequest('CONNECTOR_VALUE_MISSING', `The connector uses ${missing.map((m) => `{{${m}}}`).join(', ')} but no value is set`, { missing });
      try {
        // The host must be fixed (placeholders only in the path or query) so it can be checked now.
        const host = parsed.data.url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0];
        if (host.includes('{{')) throw new OutboundBlockedError('The host cannot contain placeholders');
        assertSafeUrl(parsed.data.url.replace(/\{\{[^}]+\}\}/g, 'x'));
      } catch (err) {
        throw badRequest('CONNECTOR_URL_BLOCKED', err instanceof Error ? err.message : 'URL not allowed');
      }
      return { spec: parsed.data };
    }
    const preset = presetByKey(input.provider);
    if (!preset) throw badRequest('UNKNOWN_PROVIDER', 'Choose a provider from the list or the custom HTTP connector');
    for (const f of preset.fields) {
      if (f.secret) {
        if (f.required && !input.secretKeys.includes(f.key)) throw badRequest('GATEWAY_FIELD_REQUIRED', `${f.label} is required`, { field: f.key });
      } else {
        const v = input.config[f.key];
        if (f.required && !v) throw badRequest('GATEWAY_FIELD_REQUIRED', `${f.label} is required`, { field: f.key });
        if (v && f.pattern && !new RegExp(f.pattern).test(v)) throw badRequest('GATEWAY_FIELD_INVALID', `${f.label}: ${f.patternHint ?? 'invalid value'}`, { field: f.key });
      }
    }
    const known = new Set(preset.fields.filter((f) => !f.secret).map((f) => f.key));
    for (const k of Object.keys(input.config)) if (!known.has(k)) throw badRequest('GATEWAY_FIELD_UNKNOWN', `Unknown field ${k}`);
    if (preset.senderRequired && !input.senderId) throw badRequest('SENDER_ID_REQUIRED', `${preset.name} needs a sender ID (or shortcode / number)`);
    return { spec: null };
  }

  private mergeSecrets(tenantId: string, current: string | null, patch: Record<string, string> | undefined): { enc: string | null; keys: string[] } {
    const existing: Record<string, string> = current ? (JSON.parse(decryptSecret(current, tenantId)) as Record<string, string>) : {};
    for (const [k, v] of Object.entries(patch ?? {})) {
      if (!SECRET_KEY.test(k)) throw badRequest('GATEWAY_FIELD_INVALID', `Invalid secret name ${k}`);
      if (v === '') delete existing[k];
      else existing[k] = v;
    }
    const keys = Object.keys(existing).sort();
    if (keys.length > 10) throw badRequest('GATEWAY_FIELD_INVALID', 'At most 10 secrets');
    return { enc: keys.length ? encryptSecret(JSON.stringify(existing), tenantId) : null, keys };
  }

  async create(s: StaffPrincipal, input: GatewayInput) {
    const config = input.config ?? {};
    const secrets = this.mergeSecrets(s.tenantId, null, input.secrets);
    const senderId = input.senderId?.trim() || null;
    const { spec } = this.validate({ provider: input.provider, spec: input.spec, config, secretKeys: secrets.keys, senderId });
    const token = randomToken(24);
    const row = await this.db.tx(async (tx) => {
      const existing = await tx.select({ id: tenantSmsGateways.id }).from(tenantSmsGateways);
      if (existing.length >= MAX_GATEWAYS) throw badRequest('TOO_MANY_GATEWAYS', `At most ${MAX_GATEWAYS} SMS gateways`);
      const [r] = await tx
        .insert(tenantSmsGateways)
        .values({
          tenantId: s.tenantId,
          name: input.name.trim(),
          provider: input.provider,
          spec,
          config,
          secretsEnc: secrets.enc,
          secretKeys: secrets.keys,
          senderId,
          senderIdStatus: input.senderIdStatus ?? 'unknown',
          classes: input.classes ?? ['otp', 'transactional', 'marketing'],
          priority: input.priority ?? (existing.length + 1) * 10,
          isActive: false,
          webhookTokenHash: hashToken(token),
          webhookTokenEnc: encryptSecret(token, s.tenantId),
          createdById: s.id,
        })
        .onConflictDoNothing()
        .returning();
      if (!r) throw conflict('SMS_GATEWAY_NAME_TAKEN', 'You already have a gateway with that name');
      return r;
    });
    return this.toDto(row);
  }

  async update(s: StaffPrincipal, id: string, patch: Partial<GatewayInput>) {
    const row = await this.db.tx(async (tx) => {
      const cur = await this.load(tx, id);
      const provider = patch.provider ?? cur.provider;
      const config = patch.config ?? cur.config;
      const secrets = patch.secrets !== undefined || patch.provider !== undefined ? this.mergeSecrets(s.tenantId, patch.provider && patch.provider !== cur.provider ? null : cur.secretsEnc, patch.secrets) : { enc: cur.secretsEnc, keys: cur.secretKeys };
      const senderId = patch.senderId !== undefined ? patch.senderId?.trim() || null : cur.senderId;
      const sendingChanged =
        patch.provider !== undefined ||
        patch.spec !== undefined ||
        patch.config !== undefined ||
        patch.secrets !== undefined ||
        (patch.senderId !== undefined && senderId !== cur.senderId);
      const { spec } = this.validate({ provider, spec: patch.spec !== undefined ? patch.spec : cur.spec, config, secretKeys: secrets.keys, senderId });
      const verifiedAt = sendingChanged ? null : cur.verifiedAt;
      if (patch.isActive && !verifiedAt) throw badRequest('GATEWAY_NOT_VERIFIED', 'Send a test SMS through this gateway before switching it on');
      const [r] = await tx
        .update(tenantSmsGateways)
        .set({
          name: patch.name?.trim() ?? cur.name,
          provider,
          spec,
          config,
          secretsEnc: secrets.enc,
          secretKeys: secrets.keys,
          senderId,
          senderIdStatus: patch.senderIdStatus ?? cur.senderIdStatus,
          classes: patch.classes ?? cur.classes,
          priority: patch.priority ?? cur.priority,
          verifiedAt,
          isActive: sendingChanged ? false : (patch.isActive ?? cur.isActive),
          ...(sendingChanged ? { lastHealth: null } : {}),
        })
        .where(eq(tenantSmsGateways.id, id))
        .returning()
        .catch((err: { code?: string }) => {
          if (err.code === '23505') throw conflict('SMS_GATEWAY_NAME_TAKEN', 'You already have a gateway with that name');
          throw err;
        });
      return r;
    });
    this.router.invalidate(s.tenantId);
    return this.toDto(row);
  }

  async remove(s: StaffPrincipal, id: string) {
    await this.db.tx(async (tx) => {
      await this.load(tx, id);
      await tx.delete(tenantSmsGateways).where(eq(tenantSmsGateways.id, id));
    });
    this.router.invalidate(s.tenantId);
    return { ok: true };
  }

  /**
   * Sends a real SMS through this gateway only (no failover). Success verifies it and, the first
   * time, switches it on. The provider's reply is shown (secrets masked) to help fix a connector.
   */
  async test(s: StaffPrincipal, id: string, to: string) {
    const gw = await this.db.tx((tx) => this.load(tx, id));
    const secrets = gw.secretsEnc ? (JSON.parse(decryptSecret(gw.secretsEnc, s.tenantId)) as Record<string, string>) : {};
    const [settings] = await this.db.tx((tx) => tx.select({ sender: tenantSettings.smsSenderId }).from(tenantSettings));
    const message = `NetPort test: SMS through "${gw.name}" works. Sent ${new Date().toLocaleTimeString('en-KE', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit' })}.`;
    const spec = specFor(gw);
    const attempt = await this.client.send(spec, {
      to,
      message,
      sender: gw.senderId ?? settings?.sender ?? null,
      ref: `test-${gw.id}-${Date.now()}`,
      config: gw.config,
      secrets,
    });
    await this.credits.logDelivery({
      tenantId: s.tenantId,
      channel: 'sms',
      messageClass: 'staff',
      to,
      segments: 1,
      status: attempt.ok ? 'sent' : 'failed',
      provider: gw.provider,
      providerMessageId: attempt.providerMessageId,
      error: attempt.ok ? null : attempt.reason,
      relatedType: 'sms_gateway_test',
      relatedId: gw.id,
      gatewayId: gw.id,
      text: message,
      canAsk: !!presetByKey(gw.provider)?.lookups?.status,
    });
    const health: GatewayHealth = {
      ok: attempt.ok,
      at: new Date().toISOString(),
      latencyMs: attempt.latencyMs,
      error: attempt.ok ? null : attempt.reason,
      consecutiveFailures: attempt.ok ? 0 : (gw.lastHealth?.consecutiveFailures ?? 0) + 1,
      cooldownUntil: null,
    };
    const firstVerification = attempt.ok && !gw.verifiedAt;
    const row = await this.db.tx(async (tx) => {
      const [r] = await tx
        .update(tenantSmsGateways)
        .set({ lastHealth: health, ...(attempt.ok ? { verifiedAt: new Date() } : {}), ...(firstVerification ? { isActive: true } : {}) })
        .where(eq(tenantSmsGateways.id, gw.id))
        .returning();
      return r;
    });
    this.router.invalidate(s.tenantId);
    return {
      ok: attempt.ok,
      reason: attempt.reason,
      httpStatus: attempt.httpStatus,
      latencyMs: attempt.latencyMs,
      providerMessageId: attempt.providerMessageId,
      response: scrub(attempt.snippet, secrets),
      activated: firstVerification,
      gateway: this.toDto(row),
    };
  }

  /** Request preview for the connector editor: the rendered URL with secrets masked. */
  preview(spec: HttpSmsSpec, config: Record<string, string>) {
    const masked = new Proxy({}, { get: () => '••••' });
    try {
      return { url: renderString(spec.url, { to: '254712345678', message: 'Test', sender: 'SENDER', ref: 'ref', config, secrets: masked }) };
    } catch (err) {
      return { url: null, error: err instanceof Error ? err.message : 'Invalid' };
    }
  }

  /** Gateway behind a webhook token (any tenant). Lookup by hash; the raw token is never stored in clear. */
  async byWebhookToken(token: string): Promise<GatewayRow | null> {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    const [row] = await this.db.asSystem((tx) => tx.select().from(tenantSmsGateways).where(eq(tenantSmsGateways.webhookTokenHash, hashToken(token))));
    return row ?? null;
  }

  /**
   * One-time move of the S6-era "own Africa's Talking key" (tenant_settings.at_*) into a gateway.
   * Idempotent and safe with several processes: the settings row is locked and cleared in the same transaction.
   */
  async onApplicationBootstrap() {
    try {
      const pending = await this.db.asSystem((tx) =>
        tx
          .select({ tenantId: tenantSettings.tenantId })
          .from(tenantSettings)
          .where(and(isNotNull(tenantSettings.atUsername), isNotNull(tenantSettings.atApiKeyEnc), ne(tenantSettings.atUsername, ''))),
      );
      for (const { tenantId } of pending) await this.migrateLegacy(tenantId);
    } catch (err) {
      this.logger.error({ err }, 'Legacy Africa’s Talking key migration failed; will retry on next start');
    }
  }

  private async migrateLegacy(tenantId: string) {
    await this.db.withTenant(tenantId, async (tx) => {
      const [s] = await tx
        .select({ username: tenantSettings.atUsername, keyEnc: tenantSettings.atApiKeyEnc, sender: tenantSettings.smsSenderId })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, tenantId))
        .for('update');
      if (!s?.username || !s.keyEnc) return;
      const apiKey = decryptSecret(s.keyEnc, tenantId);
      const token = randomToken(24);
      await tx
        .insert(tenantSmsGateways)
        .values({
          tenantId,
          name: "Africa's Talking (own account)",
          provider: 'africastalking',
          config: { username: s.username },
          secretsEnc: encryptSecret(JSON.stringify({ apiKey }), tenantId),
          secretKeys: ['apiKey'],
          senderId: s.sender,
          priority: 10,
          // It was already sending live traffic before the move.
          isActive: true,
          verifiedAt: new Date(),
          webhookTokenHash: hashToken(token),
          webhookTokenEnc: encryptSecret(token, tenantId),
        })
        .onConflictDoNothing();
      await tx.update(tenantSettings).set({ atUsername: null, atApiKeyEnc: null }).where(eq(tenantSettings.tenantId, tenantId));
    });
    this.router.invalidate(tenantId);
    this.logger.log({ tenantId }, 'Moved own Africa’s Talking key to an SMS gateway');
  }
}
