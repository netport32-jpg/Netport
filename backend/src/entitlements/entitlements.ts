import type { TenantPlanTier, TenantStatus } from '../database/schema';

/**
 * What a NetPort plan lets an ISP do (MASTER_PLAN §11.1). Pure rules; EntitlementsService
 * supplies the numbers. Two promises hold everywhere:
 *  - a limit only ever stops *adding*: payments, renewals and reconnects are never blocked;
 *  - losing a feature never deletes or disables what customers already use.
 */
export const FEATURES = {
  hotspot: 'Wi-Fi hotspot routers',
  resellers: 'Resellers',
  outage_credits: 'Automatic outage credits',
  whatsapp: 'WhatsApp',
  ai_agent: 'Support assistant',
  android_app: 'Branded Android app',
  custom_domain: 'Custom domain',
  white_label: 'Hide “Powered by NetPort”',
} as const;
export type FeatureKey = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

export const LIMITS = {
  customers: 'active subscribers',
  routers: 'routers',
  staff: 'staff seats',
  sites: 'sites',
} as const;
export type LimitKey = keyof typeof LIMITS;
export const LIMIT_KEYS = Object.keys(LIMITS) as LimitKey[];

export interface EntitlementOverrides {
  /** null = no limit for this ISP; absent = follow the plan. */
  limits?: Partial<Record<LimitKey, number | null>>;
  features?: Partial<Record<FeatureKey, boolean>>;
  note?: string;
}

export interface PlanEntitlements {
  id: TenantPlanTier;
  name: string;
  limits: Record<LimitKey, number | null>;
  features: readonly FeatureKey[];
}

export interface Resolved {
  trial: boolean;
  limits: Record<LimitKey, number | null>;
  features: Record<FeatureKey, boolean>;
}

/** Trial: every feature, up to `trialCap` active subscribers (null = no limit). Afterwards the plan decides; overrides win over both. */
export function resolveEntitlements(
  tenant: { status: TenantStatus; trialEndsAt: Date | null; entitlementOverrides: EntitlementOverrides | null },
  plan: PlanEntitlements | null,
  trialCap: number | null,
  now = new Date(),
): Resolved {
  const trial = tenant.status === 'trial' && (!tenant.trialEndsAt || tenant.trialEndsAt > now);
  const o = tenant.entitlementOverrides;
  const base = plan?.limits ?? { customers: null, routers: null, staff: null, sites: null };
  const limits = trial ? { customers: trialCap, routers: null, staff: null, sites: null } : { ...base };
  for (const k of LIMIT_KEYS) {
    const v = o?.limits?.[k];
    if (v !== undefined) limits[k] = v;
  }
  // No plan row (should not happen): fail open. A catalogue mistake must not lock an ISP out.
  const has = new Set<FeatureKey>(trial || !plan ? FEATURE_KEYS : plan.features);
  const features = Object.fromEntries(FEATURE_KEYS.map((k) => [k, o?.features?.[k] ?? has.has(k)])) as Record<FeatureKey, boolean>;
  return { trial, limits, features };
}

/** Small limits are exact (1 router means 1); from 10 upwards there is 10% of slack. */
export const hardStop = (limit: number) => Math.floor(limit * 1.1 + 1e-9);

export type LimitState = 'ok' | 'near' | 'over' | 'blocked';
export function limitState(used: number, limit: number | null): LimitState {
  if (limit === null) return 'ok';
  if (used >= hardStop(limit)) return 'blocked';
  if (used >= limit) return 'over';
  return used >= limit * 0.9 ? 'near' : 'ok';
}

/** How many more can be added before the hard stop. */
export const roomLeft = (used: number, limit: number | null) => (limit === null ? Infinity : Math.max(0, hardStop(limit) - used));
