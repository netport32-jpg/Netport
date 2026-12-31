import { Body, Controller, Delete, Get, Headers, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService } from '../database/database.service';
import { notifications } from '../database/schema';
import { CurrentSubscriber, Principals, Public } from '../common/decorators';
import { PushService } from './push.service';
import type { SubscriberPrincipal } from '../common/principal';
import { offsetOf, paged, zPageQuery } from '../common/pagination';
import { notFound } from '../common/errors';
import { zBody } from '../common/zod.pipe';

export type NotificationRow = typeof notifications.$inferSelect;

/** Wire shape of an in-app notification (matches frontend `NotificationItem`). */
export function toNotificationDto(n: NotificationRow) {
  return {
    id: n.id,
    ispId: n.tenantId,
    userId: n.customerId,
    type: n.type,
    title: n.title,
    body: n.body,
    href: n.href,
    readAt: n.readAt ? n.readAt.toISOString() : null,
    createdAt: n.createdAt.toISOString(),
  };
}

const listSchema = zPageQuery
  .extend({
    unreadOnly: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();

const pushSchema = z
  .object({
    endpoint: z.string().url().max(1000).startsWith('https://'),
    keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
    expirationTime: z.number().nullable().optional(),
  })
  .strict();

@Controller('me/notifications')
export class NotificationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly push: PushService,
  ) {}

  /** The app needs this key to ask the browser for a push subscription (null: not set up). */
  @Public()
  @Get('push-key')
  pushKey() {
    return this.push.publicKey();
  }

  @Principals('subscriber')
  @Post('push')
  subscribe(@CurrentSubscriber() s: SubscriberPrincipal, @Body(zBody(pushSchema)) b: z.infer<typeof pushSchema>, @Headers('user-agent') ua?: string) {
    return this.push.subscribe(s.tenantId, s.id, b, ua ?? null);
  }

  @Principals('subscriber')
  @Delete('push')
  unsubscribe(@CurrentSubscriber() s: SubscriberPrincipal, @Body(zBody(z.object({ endpoint: z.string().max(1000) }).strict())) b: { endpoint: string }) {
    return this.push.unsubscribe(s.id, s.tenantId, b.endpoint);
  }

  /** Paged inbox; `unread` is the total unread count regardless of filters. */
  @Principals('subscriber')
  @Get()
  async list(@CurrentSubscriber() s: SubscriberPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    const mine = and(eq(notifications.customerId, s.id), eq(notifications.inApp, true));
    const where = and(mine, q.unreadOnly ? isNull(notifications.readAt) : undefined);
    return this.db.tx(async (tx) => {
      const [{ total }] = await tx.select({ total: count() }).from(notifications).where(where);
      const [{ unread }] = await tx
        .select({ unread: count() })
        .from(notifications)
        .where(and(mine, isNull(notifications.readAt)));
      const rows = await tx.select().from(notifications).where(where).orderBy(desc(notifications.createdAt)).limit(q.limit).offset(offsetOf(q));
      return { ...paged(rows.map(toNotificationDto), total, q), unread };
    });
  }

  @Principals('subscriber')
  @Post('read-all')
  async readAll(@CurrentSubscriber() s: SubscriberPrincipal) {
    const rows = await this.db.tx((tx) =>
      tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.customerId, s.id), isNull(notifications.readAt)))
        .returning({ id: notifications.id }),
    );
    return { success: true, count: rows.length };
  }

  @Principals('subscriber')
  @Post(':id/read')
  async read(@CurrentSubscriber() s: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tx(async (tx) => {
      const [n] = await tx
        .select({ id: notifications.id, readAt: notifications.readAt })
        .from(notifications)
        .where(and(eq(notifications.id, id), eq(notifications.customerId, s.id)));
      if (!n) throw notFound('Notification', 'NOTIFICATION_NOT_FOUND');
      if (!n.readAt) await tx.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, id));
    });
    return { success: true };
  }
}
