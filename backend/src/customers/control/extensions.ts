import type { RoleLimits } from '../../common/permissions';

/** A role with customers.extend but no limit set may give this much on its own. */
export const DEFAULT_EXTEND_DAYS = 1;
/** Hard ceiling for any single extension (a typo shouldn't give a year away). */
export const MAX_EXTEND_DAYS = 366;
const DAY_MS = 86_400_000;

export type ExtendInput = { amount: number; unit: 'hours' | 'days' } | { until: Date };

export interface ExtensionPlan {
  /** New expiry. */
  to: Date;
  /** Time actually given, counted from the later of now and the current expiry. */
  seconds: number;
}

/**
 * "+N hours/days" adds to the current expiry, or to now if the service already lapsed (a lapsed
 * customer isn't owed the days they were offline). "Until" sets an exact date, later than both.
 */
export function planExtension(input: ExtendInput, currentExpiry: Date | null, now = new Date()): ExtensionPlan {
  const base = currentExpiry && currentExpiry > now ? currentExpiry : now;
  const to = 'until' in input ? input.until : new Date(base.getTime() + input.amount * (input.unit === 'hours' ? 3_600_000 : DAY_MS));
  const seconds = Math.round((to.getTime() - base.getTime()) / 1000);
  if (seconds <= 0) throw new RangeError('The new expiry must be later than the current one');
  if (seconds > MAX_EXTEND_DAYS * 86_400) throw new RangeError(`At most ${MAX_EXTEND_DAYS} days at a time`);
  return { to, seconds };
}

/** Seconds this person may give without approval: the most generous of their roles. null = no limit. */
export function extendLimitSeconds(roleLimits: RoleLimits[], isOwner: boolean): number | null {
  if (isOwner) return null;
  const set = roleLimits.filter((l) => l.extendDays !== undefined);
  if (set.some((l) => l.extendDays === null)) return null;
  const days = set.length ? Math.max(...set.map((l) => l.extendDays as number)) : DEFAULT_EXTEND_DAYS;
  return days * 86_400;
}

export function describeDuration(seconds: number): string {
  const hours = Math.round(seconds / 3600);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.round(seconds / 86_400);
  return `${days} day${days === 1 ? '' : 's'}`;
}
