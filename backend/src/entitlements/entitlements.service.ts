import { HttpStatus, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { AppError } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import { platformPlans, tenants } from '../database/schema';
import { FEATURES, LIMITS, LIMIT_KEYS, limitState, resolveEntitlements, roomLeft, type FeatureKey, type LimitKey, type PlanEntitlements, type Resolved } from './entitlements';

type PlanRow = typeof platformPlans.$inferSelect;

/** A plan's cap at or above this means "no limit" (the column can't be null). */
export const UNCAPPED = 1_000_000;

export function planEntitlements(p: PlanRow): PlanEntitlements {
  return { id: p.id, name: p.name, limits: { customers: p.customerCap >= UNCAPPED ? null : p.customerCap, routers: p.routerLimit, staff: p.staffLimit, sites: p.siteLimit }, features: p.featureKeys };
}

/**
 * The one place that answers "may this ISP use / add this?". Called where something new is
 * created or switched on; never on payments, renewals, reconnects or portal purchases.
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly db: DatabaseService) {}

  private async load(tx: Tx, tenantId: string): Promise<Resolved & { planName: string }> {
    const [row] = await tx.select({ t: tenants, p: platformPlans }).from(tenants).leftJoin(platformPlans, eq(platformPlans.id, tenants.planTier)).where(eq(tenants.id, tenantId));
    if (!row) throw new AppError(HttpStatus.NOT_FOUND, 'TENANT_NOT_FOUND', 'Workspace not found');
    return { ...resolveEntitlements(row.t, row.p ? planEntitlements(row.p) : null, env.TRIAL_SUBSCRIBER_CAP ?? null), planName: row.p?.name ?? row.t.planTier };
  }

  /** Current counts. Active subscribers = customers with a paid, unexpired package (the billing unit). */
  async usage(tx: Tx, tenantId: string): Promise<Record<LimitKey, number>> {
    const res = await tx.execute<Record<LimitKey, number>>(sql`
      select
        (select count(distinct customer_id)::int from subscriptions where tenant_id = ${tenantId} and status = 'active' and expires_at > now()) as customers,
        (select count(*)::int from nas_devices where tenant_id = ${tenantId}) as routers,
        (select count(*)::int from staff_users where tenant_id = ${tenantId} and status <> 'suspended' and email is not null) as staff,
        (select count(*)::int from sites where tenant_id = ${tenantId}) as sites`);
    return res.rows[0];
  }

  /** Throws when adding `n` more would pass the hard stop (110% of the plan). Runs in the caller's transaction. */
  async assertCanAdd(tx: Tx, tenantId: string, what: LimitKey, n = 1): Promise<void> {
    const e = await this.load(tx, tenantId);
    const limit = e.limits[what];
    if (limit === null || n <= 0) return;
    const used = (await this.usage(tx, tenantId))[what];
    if (n <= roomLeft(used, limit)) return;
    const plan = e.trial ? 'The free trial' : `The ${e.planName} plan`;
    const next = e.trial ? 'Contact NetPort support to go live or raise the limit.' : 'Choose a bigger plan under Billing to add more.';
    const adding = n > 1 ? ` This would add ${n} more.` : '';
    throw new AppError(
      HttpStatus.FORBIDDEN,
      'PLAN_LIMIT_REACHED',
      `${plan} covers ${limit.toLocaleString('en-KE')} ${LIMITS[what]}; you have ${used.toLocaleString('en-KE')}.${adding} ${next} Payments and reconnects are not affected.`,
      { limit, used, what },
    );
  }

  async has(tenantId: string, feature: FeatureKey): Promise<boolean> {
    return this.db.withTenant(tenantId, async (tx) => (await this.load(tx, tenantId)).features[feature]);
  }

  async assertFeature(tenantId: string, feature: FeatureKey): Promise<void> {
    if (await this.has(tenantId, feature)) return;
    throw new AppError(HttpStatus.FORBIDDEN, 'FEATURE_NOT_IN_PLAN', `${FEATURES[feature]} is not part of your NetPort plan. Choose a plan that includes it under Billing.`, { feature });
  }

  /** Everything the console needs: plan, features, and each limit with how close it is. */
  async summary(tenantId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const e = await this.load(tx, tenantId);
      const used = await this.usage(tx, tenantId);
      return {
        plan: e.planName,
        trial: e.trial,
        features: e.features,
        limits: LIMIT_KEYS.map((k) => ({ key: k, label: LIMITS[k], used: used[k], limit: e.limits[k], state: limitState(used[k], e.limits[k]) })),
      };
    });
  }
}
