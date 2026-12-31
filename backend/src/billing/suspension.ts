import type { customers, SuspensionReason } from '../database/schema';

/** Set whenever a customer becomes active again: a reason must not outlive its suspension. */
export const ACTIVE_CUSTOMER = { status: 'active' as const, suspensionReason: null, suspensionNote: null, suspendedAt: null };

/**
 * Suspended for something money does not settle: payments are kept as credit and only staff
 * reconnect them. Suspensions without a recorded reason (made before reasons existed, or a
 * customer brought back from the recycle bin) are lifted by a payment, as they always were.
 */
export const staffMustLift = (c: Pick<typeof customers.$inferSelect, 'status' | 'suspensionReason'>): boolean =>
  c.status === 'suspended' && (['abuse', 'other'] as (SuspensionReason | null)[]).includes(c.suspensionReason);
