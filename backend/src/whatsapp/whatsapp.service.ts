import { EntitlementsService } from '../entitlements/entitlements.service';
import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import { conflict, unprocessable } from '../common/errors';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { whatsappConnections } from '../database/schema';
import { GraphClient, GraphError } from './graph.client';

export interface ConnectInput {
  code: string;
  wabaId: string;
  phoneNumberId: string;
  businessId?: string;
}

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
    const [c] = await this.db.withTenant(tenantId, (tx) => tx.select().from(whatsappConnections).where(eq(whatsappConnections.tenantId, tenantId)));
    if (!c) throw unprocessable('WHATSAPP_NOT_CONNECTED', 'WhatsApp is not connected');
    try {
      const id = await this.graph().sendText(c.phoneNumberId, decryptSecret(c.tokenEnc, tenantId), to, body);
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
