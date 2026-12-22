import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '../common/crypto';
import { conflict, notFound, unprocessable } from '../common/errors';
import { assertSafeUrl, OutboundBlockedError } from '../common/outbound';
import type { StaffPrincipal } from '../common/principal';
import { DatabaseService } from '../database/database.service';
import { apiKeys, webhookDeliveries, webhookEndpoints } from '../database/schema';
import { ApiKeyGuard } from './api-key.guard';
import { newApiKey, newWebhookSecret, type ApiScope, type WebhookEvent } from './api-keys';
import { WebhookSender } from './webhook-sender.service';

const MAX_KEYS = 25;
const MAX_ENDPOINTS = 10;

type KeyRow = typeof apiKeys.$inferSelect;
type EndpointRow = typeof webhookEndpoints.$inferSelect;

const keyDto = (k: KeyRow) => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  scopes: k.scopes,
  lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
  lastUsedIp: k.lastUsedIp,
  expiresAt: k.expiresAt?.toISOString() ?? null,
  revokedAt: k.revokedAt?.toISOString() ?? null,
  createdAt: k.createdAt.toISOString(),
});

const endpointDto = (e: EndpointRow) => ({
  id: e.id,
  url: e.url,
  description: e.description,
  events: e.events,
  active: e.active,
  consecutiveFailures: e.consecutiveFailures,
  disabledReason: e.disabledReason,
  lastSuccessAt: e.lastSuccessAt?.toISOString() ?? null,
  lastFailureAt: e.lastFailureAt?.toISOString() ?? null,
  createdAt: e.createdAt.toISOString(),
});

function checkUrl(url: string) {
  try {
    assertSafeUrl(url);
  } catch (err) {
    if (err instanceof OutboundBlockedError) throw unprocessable('WEBHOOK_URL_INVALID', err.message);
    throw err;
  }
}

/** Settings → Developers: API keys and webhook endpoints for one ISP. */
@Injectable()
export class DeveloperService {
  constructor(
    private readonly db: DatabaseService,
    private readonly sender: WebhookSender,
  ) {}

  listKeys() {
    return this.db.tx(async (tx) => (await tx.select().from(apiKeys).orderBy(desc(apiKeys.createdAt)).limit(100)).map(keyDto));
  }

  /** Returns the full key once; it can't be shown again. */
  createKey(s: StaffPrincipal, b: { name: string; scopes: ApiScope[]; expiresAt?: string | null }) {
    return this.db.tx(async (tx) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(apiKeys).where(isNull(apiKeys.revokedAt));
      if (n >= MAX_KEYS) throw conflict('API_KEY_LIMIT', `You can have up to ${MAX_KEYS} active keys. Revoke one you no longer use.`);
      const k = newApiKey();
      const [row] = await tx
        .insert(apiKeys)
        .values({ tenantId: s.tenantId, name: b.name, prefix: k.prefix, keyHash: k.hash, scopes: [...new Set(b.scopes)], createdById: s.id, expiresAt: b.expiresAt ? new Date(b.expiresAt) : null })
        .returning();
      return { ...keyDto(row), key: k.key };
    });
  }

  revokeKey(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt))).returning();
      if (!row) throw notFound('API key', 'API_KEY_NOT_FOUND');
      ApiKeyGuard.forget(row.prefix);
      return keyDto(row);
    });
  }

  listEndpoints() {
    return this.db.tx(async (tx) => (await tx.select().from(webhookEndpoints).orderBy(desc(webhookEndpoints.createdAt))).map(endpointDto));
  }

  createEndpoint(s: StaffPrincipal, b: { url: string; description?: string | null; events: WebhookEvent[] }) {
    checkUrl(b.url);
    return this.db.tx(async (tx) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(webhookEndpoints);
      if (n >= MAX_ENDPOINTS) throw conflict('WEBHOOK_LIMIT', `You can have up to ${MAX_ENDPOINTS} webhook endpoints.`);
      const secret = newWebhookSecret();
      const [row] = await tx
        .insert(webhookEndpoints)
        .values({ tenantId: s.tenantId, url: b.url, description: b.description ?? null, events: [...new Set(b.events)], secretEnc: encryptSecret(secret, s.tenantId), createdById: s.id })
        .returning();
      return { ...endpointDto(row), secret };
    });
  }

  updateEndpoint(id: string, b: { url?: string; description?: string | null; events?: WebhookEvent[]; active?: boolean }) {
    if (b.url) checkUrl(b.url);
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .update(webhookEndpoints)
        .set({
          ...(b.url ? { url: b.url } : {}),
          ...(b.description !== undefined ? { description: b.description } : {}),
          ...(b.events ? { events: [...new Set(b.events)] } : {}),
          // Turning it back on starts the failure count again.
          ...(b.active !== undefined ? { active: b.active, ...(b.active ? { consecutiveFailures: 0, disabledReason: null } : {}) } : {}),
        })
        .where(eq(webhookEndpoints.id, id))
        .returning();
      if (!row) throw notFound('Webhook endpoint', 'WEBHOOK_NOT_FOUND');
      return endpointDto(row);
    });
  }

  rotateSecret(id: string, tenantId: string) {
    return this.db.tx(async (tx) => {
      const secret = newWebhookSecret();
      const [row] = await tx.update(webhookEndpoints).set({ secretEnc: encryptSecret(secret, tenantId) }).where(eq(webhookEndpoints.id, id)).returning();
      if (!row) throw notFound('Webhook endpoint', 'WEBHOOK_NOT_FOUND');
      return { ...endpointDto(row), secret };
    });
  }

  deleteEndpoint(id: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id)).returning({ id: webhookEndpoints.id });
      if (!row) throw notFound('Webhook endpoint', 'WEBHOOK_NOT_FOUND');
      return { ok: true };
    });
  }

  deliveries(endpointId: string) {
    return this.db.tx(async (tx) =>
      (
        await tx
          .select()
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.endpointId, endpointId))
          .orderBy(desc(webhookDeliveries.createdAt))
          .limit(50)
      ).map((d) => ({
        id: d.id,
        eventId: d.eventId,
        event: d.event,
        status: d.status,
        attempts: d.attempts,
        lastStatusCode: d.lastStatusCode,
        lastError: d.lastError,
        nextAttemptAt: d.status === 'pending' ? d.nextAttemptAt.toISOString() : null,
        deliveredAt: d.deliveredAt?.toISOString() ?? null,
        createdAt: d.createdAt.toISOString(),
        payload: d.payload,
      })),
    );
  }

  /** Sends again now (a failed or delivered event), keeping the same event id. */
  redeliver(deliveryId: string) {
    return this.db.tx(async (tx) => {
      const [row] = await tx
        .update(webhookDeliveries)
        .set({ status: 'pending', nextAttemptAt: new Date(), attempts: 0 })
        .where(eq(webhookDeliveries.id, deliveryId))
        .returning({ id: webhookDeliveries.id });
      if (!row) throw notFound('Delivery', 'DELIVERY_NOT_FOUND');
      return { ok: true };
    });
  }

  /** A `ping` sent straight away, so the person setting it up sees the result at once. */
  async test(id: string, tenantId: string) {
    const e = await this.db.tx(async (tx) => (await tx.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id)))[0]);
    if (!e) throw notFound('Webhook endpoint', 'WEBHOOK_NOT_FOUND');
    const eventId = randomUUID();
    const body = JSON.stringify({ id: eventId, type: 'ping', created_at: new Date().toISOString(), data: { message: 'Test event from NetPort' } });
    const r = await this.sender.post(e.url, decryptSecret(e.secretEnc, tenantId), body, { 'netport-event': 'ping', 'netport-event-id': eventId });
    return { ok: r.ok, statusCode: r.status, error: r.error, ms: r.ms };
  }
}
