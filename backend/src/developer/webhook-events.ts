import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { webhookDeliveries, webhookEndpoints } from '../database/schema';
import type { WebhookEvent } from './api-keys';

/**
 * Records an event for every endpoint of the ISP that subscribed to it, inside the caller's
 * transaction (transactional outbox): if the change rolls back, no webhook goes out.
 * Costs one indexed query for ISPs without endpoints.
 */
@Injectable()
export class WebhookEvents {
  async emit(tx: Tx, tenantId: string, event: WebhookEvent, data: Record<string, unknown>): Promise<void> {
    const targets = await tx
      .select({ id: webhookEndpoints.id })
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.active, true), sql`${event} = any(${webhookEndpoints.events})`));
    if (!targets.length) return;
    const eventId = randomUUID();
    const payload = { id: eventId, type: event, created_at: new Date().toISOString(), data };
    await tx.insert(webhookDeliveries).values(targets.map((t) => ({ tenantId, endpointId: t.id, eventId, event, payload })));
  }
}
