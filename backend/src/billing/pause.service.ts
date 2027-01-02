import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte, isNull, lte } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { customers, subscriptionPauses, subscriptions } from '../database/schema';
import { badRequest, notFound, unprocessable } from '../common/errors';
import { AccessQueueService } from '../network/access-queue.service';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';
import { pauseRefusal, resumedExpiry } from './pause.rules';

type Tx = Parameters<Parameters<DatabaseService['withTenant']>[1]>[0];
type Actor = { type: 'subscriber' | 'staff'; id: string | null };
type SubRow = typeof subscriptions.$inferSelect;

/**
 * Pause a home plan (holiday, travel): internet is cut, the days left are frozen, and they are
 * added back on resume. Subscribers can do it only when the ISP turns it on, within its limits.
 */
@Injectable()
export class PauseService {
  private readonly logger = new Logger(PauseService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessQueueService,
    private readonly settings: TenantSettingsService,
  ) {}

  private async current(tx: Tx, tenantId: string, customerId: string) {
    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.tenantId, tenantId), eq(subscriptions.customerId, customerId)))
      .orderBy(desc(subscriptions.createdAt))
      .limit(1)
      .for('update');
    if (!sub) throw notFound('Subscription', 'SUBSCRIPTION_NOT_FOUND');
    return sub;
  }

  async pause(tenantId: string, customerId: string, days: number, actor: Actor, now = new Date()) {
    const f = await this.settings.features(tenantId);
    if (actor.type === 'subscriber' && !f.selfServicePause) {
      throw unprocessable('PAUSE_DISABLED', 'Pausing from the app is not available. Contact support.');
    }
    return this.db.withTenant(tenantId, async (tx) => {
      const sub = await this.current(tx, tenantId, customerId);
      const yearAgo = new Date(now.getTime() - 365 * 86_400_000);
      const past = await tx
        .select({ id: subscriptionPauses.id })
        .from(subscriptionPauses)
        .where(and(eq(subscriptionPauses.subscriptionId, sub.id), gte(subscriptionPauses.startedAt, yearAgo)));
      const refusal = pauseRefusal(
        { status: sub.status, expiresAt: sub.expiresAt, days, pausesThisYear: past.length, bySubscriber: actor.type === 'subscriber' },
        { maxDays: f.pauseMaxDays, perYear: f.pausesPerYear },
        now,
      );
      if (refusal) throw badRequest(refusal.code, refusal.message);
      const until = new Date(now.getTime() + days * 86_400_000);
      await tx.update(subscriptions).set({ status: 'paused', pausedAt: now, pausedUntil: until, updatedAt: now }).where(eq(subscriptions.id, sub.id));
      await tx.insert(subscriptionPauses).values({ tenantId, subscriptionId: sub.id, customerId, startedAt: now, plannedUntil: until, requestedBy: actor.type, requestedById: actor.id });
      await this.access.queueCustomerAccess(tx, tenantId, customerId, 'suspend', `pause:${sub.id}:${now.getTime()}`, actor);
      return { status: 'paused' as const, pausedAt: now.toISOString(), pausedUntil: until.toISOString() };
    });
  }

  /** Unfreeze inside a caller's transaction (also used when a payment lands during a pause). */
  async unfreeze(tx: Tx, sub: SubRow, endedBy: 'subscriber' | 'staff' | 'auto' | 'payment', now = new Date()): Promise<SubRow> {
    if (sub.status !== 'paused' || !sub.pausedAt || !sub.expiresAt) return sub;
    const expiresAt = resumedExpiry(sub.expiresAt, sub.pausedAt, now);
    const [updated] = await tx
      .update(subscriptions)
      .set({ status: 'active', expiresAt, pausedAt: null, pausedUntil: null, updatedAt: now })
      .where(eq(subscriptions.id, sub.id))
      .returning();
    await tx
      .update(subscriptionPauses)
      .set({ endedAt: now, endedBy })
      .where(and(eq(subscriptionPauses.subscriptionId, sub.id), isNull(subscriptionPauses.endedAt)));
    return updated;
  }

  async resume(tenantId: string, customerId: string, actor: Actor | { type: 'system'; id: null }, now = new Date()) {
    return this.db.withTenant(tenantId, async (tx) => {
      const sub = await this.current(tx, tenantId, customerId);
      if (sub.status !== 'paused') throw badRequest('NOT_PAUSED', 'The plan is not paused');
      return this.wake(tx, sub, actor, now);
    });
  }

  /** The same inside a caller's transaction. Does nothing when the plan is not paused any more. */
  async resumeIn(tx: Tx, tenantId: string, customerId: string, actor: Actor | { type: 'system'; id: null }, now = new Date()) {
    const sub = await this.current(tx, tenantId, customerId);
    if (sub.status === 'paused') await this.wake(tx, sub, actor, now);
  }

  private async wake(tx: Tx, sub: SubRow, actor: Actor | { type: 'system'; id: null }, now: Date) {
    const updated = await this.unfreeze(tx, sub, actor.type === 'system' ? 'auto' : actor.type, now);
    // Suspended by staff during the pause: the days come back, the internet does not.
    const [c] = await tx.select({ status: customers.status }).from(customers).where(eq(customers.id, sub.customerId));
    if (c?.status === 'suspended') {
      await tx.update(subscriptions).set({ status: 'suspended' }).where(eq(subscriptions.id, sub.id));
      return { status: 'suspended' as const, expiresAt: updated.expiresAt?.toISOString() ?? null };
    }
    await this.access.queueCustomerAccess(tx, sub.tenantId, sub.customerId, 'restore', `resume:${sub.id}:${now.getTime()}`, actor);
    return { status: updated.status, expiresAt: updated.expiresAt?.toISOString() ?? null };
  }

  /** Pauses whose end date has come: resumed by the billing cycle. */
  async resumeDue(tenantId: string, now = new Date()) {
    const due = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ customerId: subscriptions.customerId })
        .from(subscriptions)
        .where(and(eq(subscriptions.tenantId, tenantId), eq(subscriptions.status, 'paused'), lte(subscriptions.pausedUntil, now)))
        .limit(500),
    );
    let resumed = 0;
    for (const d of due) {
      try {
        await this.resume(tenantId, d.customerId, { type: 'system', id: null }, now);
        resumed++;
      } catch (err) {
        this.logger.warn({ tenantId, customerId: d.customerId, err: (err as Error).message }, 'Auto-resume failed');
      }
    }
    return resumed;
  }
}
