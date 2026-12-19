/**
 * Plan-change pricing (MASTER_PLAN §27). Pure, integer KES: charges round up, credits round down,
 * nothing is ever negative.
 *
 * Not live (new, expired, suspended): the chosen plan starts now at full price.
 * Same plan (or the plan already booked next) while live: a renewal appended after the expiry.
 * Otherwise the tenant's policy decides:
 *   upgrade   prorate_now (default): switch now, keep the expiry, pay the rate difference for the time left
 *             restart_now: switch now, new full period, unused value of the old plan credited
 *             next_renewal: booked for when the current period ends, paid in full
 *   downgrade next_renewal (default) | restart_now (owner opt-in: switch now with credit)
 * A same-rate switch counts as a downgrade (no windfall either way).
 */
import { addValidity, periodMs, type Validity } from './period';

export type PlanChangeMode = 'start_now' | 'renewal' | 'upgrade_now' | 'scheduled' | 'restart_now';
export type UpgradePolicy = 'prorate_now' | 'restart_now' | 'next_renewal';
export type DowngradePolicy = 'next_renewal' | 'restart_now';
export interface PlanChangePolicy {
  upgrade: UpgradePolicy;
  downgrade: DowngradePolicy;
}
export const DEFAULT_PLAN_CHANGE_POLICY: PlanChangePolicy = { upgrade: 'prorate_now', downgrade: 'next_renewal' };

export interface PricedPlan {
  id: string;
  price: number;
  validity: Validity;
}

export interface PlanChangeInput {
  current: PricedPlan | null;
  target: PricedPlan;
  /** Current subscription expiry; null when never activated. */
  expiresAt: Date | null;
  live: boolean;
  /** Plan already booked to start at the next period, if any. */
  scheduledPlanId?: string | null;
  policy?: PlanChangePolicy;
  now?: Date;
}

export interface PlanChangeQuote {
  mode: PlanChangeMode;
  /** Full price of what is bought (before credit, vouchers, offers). */
  subtotal: number;
  /** Unused value of the current plan returned against this purchase (restart_now). */
  credit: number;
  /** To pay: subtotal − credit, never negative. */
  amount: number;
  /** Period the invoice adds; null for an upgrade that keeps the expiry. */
  period: Validity | null;
  /** When the target plan takes effect. */
  effectiveAt: Date;
  /** Expiry after settlement. */
  expiresAt: Date;
}

/** Below this, a remaining period is treated as over (no micro-proration charges). */
export const MIN_PRORATION_MS = 60 * 60_000;

/** KES per millisecond of a plan's period starting at `from`. */
const ratePerMs = (p: PricedPlan, from: Date) => p.price / periodMs(from, p.validity);

export function quotePlanChange(input: PlanChangeInput): PlanChangeQuote {
  const now = input.now ?? new Date();
  const policy = input.policy ?? DEFAULT_PLAN_CHANGE_POLICY;
  const { current, target } = input;
  const remainingMs = input.live && input.expiresAt ? input.expiresAt.getTime() - now.getTime() : 0;
  const full = (mode: PlanChangeMode, from: Date, credit = 0): PlanChangeQuote => {
    const c = Math.max(0, Math.min(credit, target.price));
    return { mode, subtotal: target.price, credit: c, amount: target.price - c, period: target.validity, effectiveAt: from, expiresAt: addValidity(from, target.validity) };
  };

  if (!current || remainingMs < MIN_PRORATION_MS) return full('start_now', now);

  const expiry = input.expiresAt!;
  if (target.id === (input.scheduledPlanId ?? current.id)) return full('renewal', expiry);

  const diff = ratePerMs(target, now) - ratePerMs(current, now);
  const choice = diff > 0 ? policy.upgrade : policy.downgrade;
  if (choice === 'restart_now') return full('restart_now', now, Math.floor(ratePerMs(current, now) * remainingMs));
  if (choice === 'prorate_now') {
    const amount = Math.max(1, Math.ceil(diff * remainingMs));
    return { mode: 'upgrade_now', subtotal: amount, credit: 0, amount, period: null, effectiveAt: now, expiresAt: expiry };
  }
  return full('scheduled', expiry);
}
