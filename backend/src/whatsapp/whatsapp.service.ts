import { EntitlementsService } from '../entitlements/entitlements.service';
import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import { conflict, unprocessable } from '../common/errors';
import { decryptSecret, encryptSecret, randomAlnum } from '../common/crypto';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { whatsappConnections } from '../database/schema';
import { GraphClient, GraphError } from './graph.client';
import { dialog360, twilioWa } from './providers';
import { choicesAsText, interactivePayload, type InteractiveChoice } from './interactive';
import type { WhatsappProvider } from '../database/schema';

export interface ConnectInput {
  code: string;
  wabaId: string;
  phoneNumberId: string;
  businessId?: string;
}

export type ProviderConnectInput =
  | { provider: 'dialog360'; apiKey: string; displayPhone: string }
  | { provider: 'twilio'; accountSid: string; authToken: string; fromNumber: string };

/** Where each provider's webhook comes in (per connection: 360dialog and Twilio don't sign like Meta). */
export const providerWebhookUrl = (provider: 'dialog360' | 'twilio', token: string) =>
  `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/whatsapp/${provider === 'dialog360' ? 'd360' : 'twilio'}/${token}`;

/** The ISP's own WhatsApp Business number on Cloud API (§19.1). We hold only the token. */
@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** Built per call so configuration changes (and test fakes) apply without a restart. */
  private graph() {
    return new GraphClient();
  }

  /** What the browser needs to launch Embedded Signup; nothing secret. */
  config() {
    const available = !!(env.META_APP_ID && env.META_APP_SECRET && env.META_ES_CONFIG_ID);
    return { available, appId: available ? env.META_APP_ID! : null, configId: available ? env.META_ES_CONFIG_ID! : null, graphVersion: env.META_GRAPH_VERSION };
  }

  async status(tenantId: string) {
    const [c] = await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappConnections).where(eq(whatsappConnections.tenantId, tenantId)));
    if (!c) return { connected: false as const, ...this.config() };
    return {
      ...this.config(),
      connected: true as const,
      provider: c.provider,
      webhookUrl: c.provider !== 'meta' && c.webhookToken ? providerWebhookUrl(c.provider, c.webhookToken) : null,
      status: c.status,
      displayPhone: c.displayPhone,
      verifiedName: c.verifiedName,
      wabaId: c.wabaId,
      phoneNumberId: c.phoneNumberId,
      lastError: c.lastError,
      connectedAt: c.connectedAt.toISOString(),
      lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
    };
  }

  /**
   * Finishes Embedded Signup server-side: code → business token, subscribe our app to the
   * WABA's webhooks, register the number for Cloud API, then store everything encrypted.
   */
  async connect(tenantId: string, staffId: string, input: ConnectInput) {
    if (!this.config().available) throw unprocessable('WHATSAPP_NOT_CONFIGURED', 'WhatsApp connection is not set up on this platform yet');
    await this.entitlements.assertFeature(tenantId, 'whatsapp');
    const taken = await this.db.asSystem((tx) =>
      tx
        .select({ tenantId: whatsappConnections.tenantId })
        .from(whatsappConnections)
        .where(and(eq(whatsappConnections.phoneNumberId, input.phoneNumberId), ne(whatsappConnections.tenantId, tenantId))),
    );
    if (taken.length) throw conflict('WHATSAPP_NUMBER_IN_USE', 'This WhatsApp number is already connected to another workspace');

    const graph = this.graph();
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    let info: { displayPhone: string | null; verifiedName: string | null };
    let token: string;
    try {
      token = await graph.exchangeCode(input.code);
      await graph.subscribeApp(input.wabaId, token);
      await graph.register(input.phoneNumberId, token, pin);
      info = await graph.phoneNumber(input.phoneNumberId, token);
    } catch (err) {
      const msg = err instanceof GraphError ? err.message : 'Meta did not accept the connection';
      this.logger.warn({ tenantId, err: msg }, 'WhatsApp connect failed');
      throw unprocessable('WHATSAPP_CONNECT_FAILED', `WhatsApp said: ${msg}. Please run "Connect WhatsApp" again.`);
    }
    const values = {
      tenantId,
      provider: 'meta' as const,
      webhookToken: null,
      config: {},
      wabaId: input.wabaId,
      phoneNumberId: input.phoneNumberId,
      businessId: input.businessId ?? null,
      displayPhone: info.displayPhone,
      verifiedName: info.verifiedName,
      tokenEnc: encryptSecret(token, tenantId),
      pinEnc: encryptSecret(pin, tenantId),
      status: 'connected' as const,
      lastError: null,
      connectedById: staffId,
      connectedAt: new Date(),
    };
    await this.db.withTenant(tenantId, (tx) =>
      tx.insert(whatsappConnections).values(values).onConflictDoUpdate({ target: whatsappConnections.tenantId, set: values }),
    );
    return this.status(tenantId);
  }

  /**
   * Connects a number the ISP already has at 360dialog or Twilio. The credentials are checked with
   * the provider before anything is saved; 360dialog is pointed at our webhook automatically,
   * Twilio needs the URL pasted into the sender's "A message comes in" setting.
   */
  async connectProvider(tenantId: string, staffId: string, input: ProviderConnectInput) {
    await this.entitlements.assertFeature(tenantId, 'whatsapp');
    const token = randomAlnum(32);
    const digits = (input.provider === 'dialog360' ? input.displayPhone : input.fromNumber).replace(/\D/g, '');
    const routeId = `${input.provider}:${digits}`;
    const taken = await this.db.asSystem((tx) =>
      tx.select({ tenantId: whatsappConnections.tenantId }).from(whatsappConnections).where(and(eq(whatsappConnections.phoneNumberId, routeId), ne(whatsappConnections.tenantId, tenantId))),
    );
    if (taken.length) throw conflict('WHATSAPP_NUMBER_IN_USE', 'This WhatsApp number is already connected to another workspace');
    let secret: string;
    let config: Record<string, string>;
    let verifiedName: string | null = null;
    try {
      if (input.provider === 'dialog360') {
        secret = input.apiKey.trim();
        await dialog360.setWebhook(secret, providerWebhookUrl('dialog360', token));
        config = {};
      } else {
        secret = input.authToken.trim();
        verifiedName = (await twilioWa.check(input.accountSid.trim(), secret)).friendlyName;
        config = { accountSid: input.accountSid.trim(), fromNumber: `+${digits}` };
      }
    } catch (err) {
      const msg = err instanceof GraphError ? err.message : 'the provider did not accept these details';
      throw unprocessable('WHATSAPP_CONNECT_FAILED', `Could not connect: ${msg}`);
    }
    const values = {
      tenantId,
      provider: input.provider as WhatsappProvider,
      wabaId: null,
      phoneNumberId: routeId,
      businessId: null,
      displayPhone: `+${digits}`,
      verifiedName,
      tokenEnc: encryptSecret(secret, tenantId),
      pinEnc: null,
      webhookToken: token,
      config,
      status: 'connected' as const,
      lastError: null,
      connectedById: staffId,
      connectedAt: new Date(),
    };
    await this.db.withTenant(tenantId, (tx) => tx.insert(whatsappConnections).values(values).onConflictDoUpdate({ target: whatsappConnections.tenantId, set: values }));
    return this.status(tenantId);
  }

  /** A 360dialog or Twilio webhook: the random token in the URL names exactly one connection. */
  async byWebhookToken(provider: 'dialog360' | 'twilio', token: string) {
    if (!/^[A-Za-z0-9]{32}$/.test(token)) return null;
    const [c] = await this.db.asSystem((tx) => tx.select().from(whatsappConnections).where(eq(whatsappConnections.webhookToken, token)));
    if (!c || c.provider !== provider) return null;
    return { tenantId: c.tenantId, secret: decryptSecret(c.tokenEnc, c.tenantId), config: c.config, url: providerWebhookUrl(provider, token) };
  }

  async disconnect(tenantId: string) {
    await this.db.withTenant(tenantId, (tx) => tx.delete(whatsappConnections).where(eq(whatsappConnections.tenantId, tenantId)));
    return { connected: false };
  }

  /** Routes an inbound webhook: the phone-number-ID maps to exactly one tenant (§19.3). */
  async tenantForPhoneNumberId(phoneNumberId: string): Promise<string | null> {
    const [row] = await this.db.asSystem((tx) =>
      tx.select({ tenantId: whatsappConnections.tenantId }).from(whatsappConnections).where(eq(whatsappConnections.phoneNumberId, phoneNumberId)),
    );
    return row?.tenantId ?? null;
  }

  async touchInbound(tenantId: string) {
    await this.db.withTenant(tenantId, (tx) => tx.update(whatsappConnections).set({ lastInboundAt: new Date() }).where(eq(whatsappConnections.tenantId, tenantId)));
  }

  /** Sends a text reply from the ISP's number; returns the WhatsApp message id. */
  async sendText(tenantId: string, to: string, body: string): Promise<string | null> {
    return this.send(tenantId, to, body, null);
  }

  /**
   * Reply buttons or a list (Meta and 360dialog). Twilio needs pre-approved Content templates for
   * buttons, so there the same choices go as a numbered text list.
   */
  async sendChoices(tenantId: string, to: string, body: string, choices: InteractiveChoice[]): Promise<string | null> {
    return this.send(tenantId, to, choicesAsText(body, choices), interactivePayload(body, choices));
  }

  private async send(tenantId: string, to: string, body: string, interactive: Record<string, unknown> | null): Promise<string | null> {
    const [c] = await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappConnections).where(eq(whatsappConnections.tenantId, tenantId)));
    if (!c) throw unprocessable('WHATSAPP_NOT_CONNECTED', 'WhatsApp is not connected');
    try {
      const secret = decryptSecret(c.tokenEnc, tenantId);
      const id =
        c.provider === 'dialog360'
          ? interactive
            ? await dialog360.sendInteractive(secret, to, interactive)
            : await dialog360.sendText(secret, to, body)
          : c.provider === 'twilio'
            ? await twilioWa.sendText(c.config.accountSid, secret, c.config.fromNumber, to, body)
            : interactive
              ? await this.graph().sendInteractive(c.phoneNumberId, secret, to, interactive)
              : await this.graph().sendText(c.phoneNumberId, secret, to, body);
      if (c.status !== 'connected') {
        await this.db.withTenant(tenantId, (tx) => tx.update(whatsappConnections).set({ status: 'connected', lastError: null }).where(eq(whatsappConnections.tenantId, tenantId)));
      }
      return id;
    } catch (err) {
      const msg = err instanceof GraphError ? err.message : 'send failed';
      // 190 = token expired/revoked: the ISP must reconnect.
      const status = err instanceof GraphError && err.code === 190 ? 'error' : c.status;
      await this.db.withTenant(tenantId, (tx) => tx.update(whatsappConnections).set({ status, lastError: msg.slice(0, 300) }).where(eq(whatsappConnections.tenantId, tenantId)));
      throw err;
    }
  }
}
