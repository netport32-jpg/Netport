import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, ne } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { customers, plans, serviceAccounts, subscriberDevices, subscriptions } from '../database/schema';
import { notFound } from '../common/errors';

export type BindResult = 'bound' | 'already' | 'moved' | 'limit';

export interface DeviceDto {
  id: string;
  mac: string;
  label: string | null;
  lastSeenAt: string;
  boundAt: string;
}

/** "AA:BB:CC:DD:EE:FF" → "AA:BB:…:EE:FF" (enough to recognise your own phone, not to clone it). */
export const maskMac = (mac: string) => `${mac.slice(0, 5)}:…:${mac.slice(-5)}`;

export function toDeviceDto(d: typeof subscriberDevices.$inferSelect, masked = false): DeviceDto {
  return { id: d.id, mac: masked ? maskMac(d.mac) : d.mac, label: d.label, lastSeenAt: d.lastSeenAt.toISOString(), boundAt: d.boundAt.toISOString() };
}

/**
 * Hotspot device binding (MASTER_PLAN §5.3–5.4): devices are children of an account, capped at
 * the package's device limit. Callers pass their transaction so tenant scoping (RLS) applies.
 */
@Injectable()
export class DevicesService {
  /** Device limit of the account's current package (1 when it has none). */
  async limitFor(tx: Tx, customerId: string): Promise<number> {
    const [row] = await tx
      .select({ limit: plans.deviceLimit })
      .from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(eq(subscriptions.customerId, customerId));
    return Math.max(1, row?.limit ?? 1);
  }

  /**
   * Binds `mac` to the account within its limit. A MAC already bound elsewhere in this ISP moves
   * (whoever proves ownership of an account on that device owns the device).
   */
  async bind(
    tx: Tx,
    input: { tenantId: string; serviceAccountId: string; customerId: string; mac: string; nasId?: string | null; ip?: string | null; limit: number },
  ): Promise<BindResult> {
    const now = new Date();
    const [existing] = await tx.select().from(subscriberDevices).where(eq(subscriberDevices.mac, input.mac));
    if (existing?.serviceAccountId === input.serviceAccountId) {
      await tx
        .update(subscriberDevices)
        .set({ lastSeenAt: now, lastIp: input.ip ?? existing.lastIp, lastNasId: input.nasId ?? existing.lastNasId })
        .where(eq(subscriberDevices.id, existing.id));
      return 'already';
    }
    // One device at a time per account, or devices joining together would pass the limit.
    await tx.select({ id: serviceAccounts.id }).from(serviceAccounts).where(eq(serviceAccounts.id, input.serviceAccountId)).for('update');
    const [{ n }] = await tx
      .select({ n: count() })
      .from(subscriberDevices)
      .where(and(eq(subscriberDevices.serviceAccountId, input.serviceAccountId), ne(subscriberDevices.mac, input.mac)));
    if (Number(n) >= input.limit) return 'limit';
    await tx
      .insert(subscriberDevices)
      .values({ tenantId: input.tenantId, customerId: input.customerId, serviceAccountId: input.serviceAccountId, mac: input.mac, lastIp: input.ip ?? null, lastNasId: input.nasId ?? null })
      .onConflictDoUpdate({
        target: [subscriberDevices.tenantId, subscriberDevices.mac],
        set: { customerId: input.customerId, serviceAccountId: input.serviceAccountId, boundAt: now, lastSeenAt: now, lastIp: input.ip ?? null, lastNasId: input.nasId ?? null, label: null },
      });
    return existing ? 'moved' : 'bound';
  }

  /** The bound device for a MAC with its account (RADIUS MAC login). */
  async findByMac(tx: Tx, mac: string) {
    const [row] = await tx
      .select({ device: subscriberDevices, username: serviceAccounts.username, type: serviceAccounts.type })
      .from(subscriberDevices)
      .innerJoin(serviceAccounts, eq(serviceAccounts.id, subscriberDevices.serviceAccountId))
      .innerJoin(customers, eq(customers.id, subscriberDevices.customerId))
      .where(eq(subscriberDevices.mac, mac));
    return row ?? null;
  }

  async touch(tx: Tx, id: string, seen: { ip?: string | null; nasId?: string | null }) {
    await tx
      .update(subscriberDevices)
      .set({ lastSeenAt: new Date(), ...(seen.ip ? { lastIp: seen.ip } : {}), ...(seen.nasId ? { lastNasId: seen.nasId } : {}) })
      .where(eq(subscriberDevices.id, id));
  }

  list(tx: Tx, customerId: string) {
    return tx.select().from(subscriberDevices).where(eq(subscriberDevices.customerId, customerId)).orderBy(asc(subscriberDevices.boundAt));
  }

  async remove(tx: Tx, customerId: string, deviceId: string) {
    const [gone] = await tx
      .delete(subscriberDevices)
      .where(and(eq(subscriberDevices.id, deviceId), eq(subscriberDevices.customerId, customerId)))
      .returning({ id: subscriberDevices.id, mac: subscriberDevices.mac, serviceAccountId: subscriberDevices.serviceAccountId });
    if (!gone) throw notFound('Device', 'DEVICE_NOT_FOUND');
    return gone;
  }

  async rename(tx: Tx, customerId: string, deviceId: string, label: string | null) {
    const [d] = await tx
      .update(subscriberDevices)
      .set({ label })
      .where(and(eq(subscriberDevices.id, deviceId), eq(subscriberDevices.customerId, customerId)))
      .returning();
    if (!d) throw notFound('Device', 'DEVICE_NOT_FOUND');
    return d;
  }
}
