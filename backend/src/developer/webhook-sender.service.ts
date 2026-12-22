import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { eq, sql } from 'drizzle-orm';
import { decryptSecret } from '../common/crypto';
import { assertSafeUrl, guardedHttpAgent, guardedHttpsAgent } from '../common/outbound';
import { DatabaseService } from '../database/database.service';
import { webhookDeliveries, webhookEndpoints } from '../database/schema';
import { DISABLE_AFTER_FAILURES, MAX_ATTEMPTS, RETRY_MINUTES, signWebhook } from './api-keys';

const BATCH = 50;
const TIMEOUT_MS = 10_000;

interface Due {
  id: string;
  tenant_id: string;
  endpoint_id: string;
  event_id: string;
  event: string;
  payload: Record<string, unknown>;
  attempts: number;
  url: string;
  secret_enc: string;
}

export interface SendResult {
  ok: boolean;
  status: number | null;
  error: string | null;
  ms: number;
}

/** Sends due webhook deliveries (runs every few seconds on the worker). */
@Injectable()
export class WebhookSender {
  private readonly logger = new Logger(WebhookSender.name);

  constructor(private readonly db: DatabaseService) {}

  /** One POST, signed. Any 2xx is success; redirects are not followed. */
  async post(url: string, secret: string, body: string, headers: Record<string, string>): Promise<SendResult> {
    const started = Date.now();
    try {
      assertSafeUrl(url);
      const res = await axios.post(url, body, {
        timeout: TIMEOUT_MS,
        maxRedirects: 0,
        httpsAgent: guardedHttpsAgent,
        httpAgent: guardedHttpAgent,
        validateStatus: () => true,
        maxContentLength: 64 * 1024,
        headers: { 'content-type': 'application/json', 'user-agent': 'NetPort-Webhooks/1', 'netport-signature': signWebhook(secret, body), ...headers },
        transformRequest: [(d: string) => d],
      });
      const ok = res.status >= 200 && res.status < 300;
      return { ok, status: res.status, error: ok ? null : `HTTP ${res.status}`, ms: Date.now() - started };
    } catch (err) {
      return { ok: false, status: null, error: (err as Error).message.slice(0, 300), ms: Date.now() - started };
    }
  }

  async deliverDue(): Promise<number> {
    // Claimed rows are pushed a little into the future so a crash mid-send retries them later.
    const due = await this.db.asSystem(async (tx) => {
      const r = await tx.execute(sql`
        with picked as (
          select d.id from webhook_deliveries d
          where d.status = 'pending' and d.next_attempt_at <= now()
          order by d.next_attempt_at
          limit ${BATCH}
          for update skip locked
        )
        update webhook_deliveries d set next_attempt_at = now() + interval '2 minutes'
        from picked, webhook_endpoints e
        where d.id = picked.id and e.id = d.endpoint_id
        returning d.id, d.tenant_id, d.endpoint_id, d.event_id, d.event, d.payload, d.attempts, e.url, e.secret_enc
      `);
      return r.rows as unknown as Due[];
    });
    await Promise.all(due.map((d) => this.deliverOne(d)));
    return due.length;
  }

  private async deliverOne(d: Due): Promise<void> {
    let secret: string;
    try {
      secret = decryptSecret(d.secret_enc, d.tenant_id);
    } catch {
      secret = '';
    }
    const body = JSON.stringify(d.payload);
    const r = secret
      ? await this.post(d.url, secret, body, { 'netport-event': d.event, 'netport-event-id': d.event_id, 'netport-delivery': d.id })
      : { ok: false, status: null, error: 'Signing secret unreadable: rotate it', ms: 0 };
    const attempts = d.attempts + 1;
    await this.db.asSystem(async (tx) => {
      if (r.ok) {
        await tx
          .update(webhookDeliveries)
          .set({ status: 'delivered', attempts, deliveredAt: new Date(), lastStatusCode: r.status, lastError: null })
          .where(eq(webhookDeliveries.id, d.id));
        await tx.update(webhookEndpoints).set({ consecutiveFailures: 0, lastSuccessAt: new Date() }).where(eq(webhookEndpoints.id, d.endpoint_id));
        return;
      }
      const giveUp = attempts >= MAX_ATTEMPTS;
      const wait = RETRY_MINUTES[Math.min(attempts - 1, RETRY_MINUTES.length - 1)];
      await tx
        .update(webhookDeliveries)
        .set({
          status: giveUp ? 'failed' : 'pending',
          attempts,
          lastStatusCode: r.status,
          lastError: r.error,
          nextAttemptAt: new Date(Date.now() + wait * 60_000),
        })
        .where(eq(webhookDeliveries.id, d.id));
      const [e] = await tx
        .update(webhookEndpoints)
        .set({ consecutiveFailures: sql`${webhookEndpoints.consecutiveFailures} + 1`, lastFailureAt: new Date() })
        .where(eq(webhookEndpoints.id, d.endpoint_id))
        .returning({ failures: webhookEndpoints.consecutiveFailures });
      if (e && e.failures >= DISABLE_AFTER_FAILURES) {
        await tx
          .update(webhookEndpoints)
          .set({ active: false, disabledReason: `Switched off after ${e.failures} failed deliveries in a row. Fix the URL and turn it back on.` })
          .where(eq(webhookEndpoints.id, d.endpoint_id));
        this.logger.warn({ endpointId: d.endpoint_id, tenantId: d.tenant_id }, 'Webhook endpoint disabled after repeated failures');
      }
    });
  }

  /** Old deliveries are kept 30 days for the delivery log. */
  async purgeOld(): Promise<void> {
    await this.db.asSystem((tx) => tx.execute(sql`delete from webhook_deliveries where created_at < now() - interval '30 days' and status <> 'pending'`));
  }
}
