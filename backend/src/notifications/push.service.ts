import { Injectable, Logger } from '@nestjs/common';
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import webpush from 'web-push';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { notifications, pushSubscriptions } from '../database/schema';

const BATCH = 200;

/**
 * Phone notifications. Every in-app notification, from any source, is picked up here within
 * seconds and sent to the customer's subscribed browsers and installed apps.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  readonly enabled = !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);

  constructor(private readonly db: DatabaseService) {
    if (this.enabled) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);
  }

  publicKey() {
    return { publicKey: this.enabled ? env.VAPID_PUBLIC_KEY! : null };
  }

  async subscribe(tenantId: string, customerId: string, s: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent: string | null) {
    await this.db.withTenant(tenantId, (tx) =>
      tx
        .insert(pushSubscriptions)
        .values({ tenantId, customerId, endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, userAgent: userAgent?.slice(0, 300) ?? null })
        .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { tenantId, customerId, p256dh: s.keys.p256dh, auth: s.keys.auth } }),
    );
    // A device belongs to one customer at a time.
    await this.db.asSystem((tx) => tx.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, s.endpoint), sql`${pushSubscriptions.customerId} <> ${customerId}`)));
    return { success: true as const };
  }

  async unsubscribe(customerId: string, tenantId: string, endpoint: string) {
    await this.db.withTenant(tenantId, (tx) => tx.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.customerId, customerId))));
    return { success: true as const };
  }

  /** Worker, every few seconds: notifications from the last 10 minutes not yet pushed. */
  async sendDue(): Promise<number> {
    if (!this.enabled) return 0;
    const due = await this.db.asSystem(async (tx) => {
      const rows = (
        await tx.execute(sql`
          update notifications n set pushed_at = now()
          where n.id in (
            select id from notifications
            where pushed_at is null and in_app and created_at > now() - interval '10 minutes'
            order by created_at limit ${BATCH}
            for update skip locked
          )
          returning n.id, n.tenant_id, n.customer_id, n.title, n.body, n.href
        `)
      ).rows as { id: string; tenant_id: string; customer_id: string; title: string; body: string; href: string | null }[];
      if (!rows.length) return [];
      const customerIds = [...new Set(rows.map((r) => r.customer_id))];
      const subs = await tx.select().from(pushSubscriptions).where(inArray(pushSubscriptions.customerId, customerIds));
      const unread = await tx
        .select({ customerId: notifications.customerId, n: count() })
        .from(notifications)
        .where(and(inArray(notifications.customerId, customerIds), isNull(notifications.readAt), eq(notifications.inApp, true)))
        .groupBy(notifications.customerId);
      return rows.map((r) => ({ n: r, subs: subs.filter((s) => s.customerId === r.customer_id), unread: unread.find((u) => u.customerId === r.customer_id)?.n ?? 1 }));
    });
    let sent = 0;
    const gone: string[] = [];
    const ok: string[] = [];
    await Promise.all(
      due.flatMap(({ n, subs, unread }) =>
        subs.map(async (s) => {
          const payload = JSON.stringify({ title: n.title, body: n.body, href: n.href ?? '/app/notifications', tag: n.id, unread });
          try {
            await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86_400, urgency: 'normal', timeout: 10_000 });
            ok.push(s.id);
            sent++;
          } catch (err) {
            const code = (err as { statusCode?: number }).statusCode;
            if (code === 404 || code === 410) gone.push(s.id);
            else this.logger.warn({ code, err: (err as Error).message }, 'Push failed');
          }
        }),
      ),
    );
    if (gone.length || ok.length) {
      await this.db.asSystem(async (tx) => {
        if (gone.length) await tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, gone));
        if (ok.length) await tx.update(pushSubscriptions).set({ lastSuccessAt: new Date() }).where(inArray(pushSubscriptions.id, ok));
      });
    }
    return sent;
  }
}
