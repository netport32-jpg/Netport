import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import {
  customerPlanOverrides,
  customers,
  invoices,
  nasDevices,
  planAllowlist,
  plans,
  serviceAccounts,
  subscriptionChanges,
  subscriptions,
  type PackageChannel,
} from '../database/schema';
import { forbidden } from '../common/errors';
import { availabilityFor, type Availability, type CatalogFacts } from './package-visibility';

export type PlanRow = typeof plans.$inferSelect;
export interface CatalogEntry {
  plan: PlanRow;
  availability: Availability;
}
export interface CatalogContext {
  channel: PackageChannel;
  customerId?: string | null;
  /** Router whose captive portal is asking (adds its site to the facts). */
  nasId?: string | null;
}

/**
 * Evaluates package visibility (§21) for one viewer. Callers pass their transaction so tenant
 * scoping (RLS) applies; every self-service path uses this, staff assignment does not.
 */
@Injectable()
export class PackageCatalogService {
  private async facts(tx: Tx, ctx: CatalogContext): Promise<CatalogFacts> {
    const f: CatalogFacts = {
      customer: null,
      currentPlanIds: new Set(),
      allowlistedPlanIds: new Set(),
      hidePlanIds: new Set(),
      onlyPlanIds: new Set(),
      siteIds: new Set(),
      nasIds: new Set(),
      serviceTypes: new Set(),
      boughtPlanIds: new Set(),
      now: new Date(),
    };
    if (ctx.nasId) {
      const [nas] = await tx.select({ id: nasDevices.id, siteId: nasDevices.siteId }).from(nasDevices).where(eq(nasDevices.id, ctx.nasId));
      if (nas) {
        f.nasIds.add(nas.id);
        if (nas.siteId) f.siteIds.add(nas.siteId);
      }
    }
    if (!ctx.customerId) return f;

    const [c] = await tx
      .select({ status: customers.status, tags: customers.tags, createdAt: customers.createdAt })
      .from(customers)
      .where(and(eq(customers.id, ctx.customerId), isNull(customers.deletedAt)));
    if (!c) return f;
    f.customer = c;
    const id = ctx.customerId;
    const [sub] = await tx.select({ id: subscriptions.id, planId: subscriptions.planId }).from(subscriptions).where(eq(subscriptions.customerId, id));
    // The assigned package (also one staff set before the first payment) is always payable.
    if (sub) f.currentPlanIds.add(sub.planId);
    const booked = sub
      ? await tx.select({ planId: subscriptionChanges.toPlanId }).from(subscriptionChanges).where(and(eq(subscriptionChanges.subscriptionId, sub.id), eq(subscriptionChanges.status, 'scheduled')))
      : [];
    booked.forEach((b) => f.currentPlanIds.add(b.planId));
    for (const r of await tx.select({ planId: planAllowlist.planId }).from(planAllowlist).where(eq(planAllowlist.customerId, id))) f.allowlistedPlanIds.add(r.planId);
    for (const r of await tx.select().from(customerPlanOverrides).where(eq(customerPlanOverrides.customerId, id))) (r.kind === 'only' ? f.onlyPlanIds : f.hidePlanIds).add(r.planId);
    const accounts = await tx
      .select({ type: serviceAccounts.type, nasId: serviceAccounts.nasId, siteId: nasDevices.siteId })
      .from(serviceAccounts)
      .leftJoin(nasDevices, eq(nasDevices.id, serviceAccounts.nasId))
      .where(eq(serviceAccounts.customerId, id));
    for (const a of accounts) {
      f.serviceTypes.add(a.type);
      f.nasIds.add(a.nasId);
      if (a.siteId) f.siteIds.add(a.siteId);
    }
    const bought = await tx.selectDistinct({ planId: invoices.planId }).from(invoices).where(and(eq(invoices.customerId, id), eq(invoices.status, 'paid')));
    bought.forEach((b) => b.planId && f.boughtPlanIds.add(b.planId));
    return f;
  }

  async visibleFor(tx: Tx, ctx: CatalogContext): Promise<CatalogEntry[]> {
    const [f, rows] = [await this.facts(tx, ctx), await tx.select().from(plans).where(isNull(plans.deletedAt)).orderBy(asc(plans.sortOrder), asc(plans.price))];
    return rows.flatMap((plan) => {
      const availability = availabilityFor(plan, ctx.channel, f);
      return availability ? [{ plan, availability }] : [];
    });
  }

  /** Self-service purchase guard: a subscriber can only buy what their catalogue shows. */
  async assertPurchasable(tx: Tx, ctx: CatalogContext & { customerId: string }, planId: string): Promise<void> {
    const f = await this.facts(tx, ctx);
    const [plan] = await tx.select().from(plans).where(inArray(plans.id, [planId]));
    if (!plan || !availabilityFor(plan, ctx.channel, f)) throw forbidden('This package is not available on your account.', 'PACKAGE_NOT_AVAILABLE');
  }
}
