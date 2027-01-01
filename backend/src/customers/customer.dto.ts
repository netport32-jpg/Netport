import type { customers, plans, subscriptions } from '../database/schema';
import type { LeftToPay } from '../billing/billing.service';
import { toPlanDto } from '../plans/plan.dto';

type CustomerRow = typeof customers.$inferSelect;
type SubscriptionRow = typeof subscriptions.$inferSelect;
type PlanRow = typeof plans.$inferSelect;

/** Matches frontend `Customer`. */
export function toCustomerDto(c: CustomerRow) {
  return {
    id: c.id,
    ispId: c.tenantId,
    fullName: c.fullName,
    email: c.email ?? '',
    phone: c.phone,
    accountNumber: c.accountNumber,
    avatarUrl: c.avatarUrl ?? undefined,
    status: c.status,
    /** Only while suspended; a null reason means it was never recorded. */
    suspension: c.status === 'suspended' ? { reason: c.suspensionReason, note: c.suspensionNote, at: c.suspendedAt?.toISOString() ?? null } : null,
    address: c.address,
    area: c.area,
    notes: c.notes,
    tags: c.tags,
    customFields: c.customFields,
    externalRef: c.externalRef,
    sourceSystem: c.sourceSystem,
    marketingConsent: c.marketingConsent,
    marketingConsentAt: c.marketingConsentAt?.toISOString() ?? null,
    marketingConsentSource: c.marketingConsentSource,
    lastLoginAt: c.lastLoginAt?.toISOString() ?? null,
    location:
      c.latitude == null || c.longitude == null
        ? null
        : {
            latitude: c.latitude,
            longitude: c.longitude,
            accuracyM: c.locationAccuracyM,
            source: c.locationSource,
            at: c.locatedAt?.toISOString() ?? null,
            area: c.geohash?.slice(0, 6) ?? null,
          },
    mapNodeId: c.mapNodeId,
    /** Staff asked the customer to share their home location (the app shows the request). */
    locationRequestedAt: c.locationRequestedAt?.toISOString() ?? null,
    /** Identity document: the type and last 4 characters only; the full number is encrypted. */
    kyc: c.idType ? { idType: c.idType, idNumberLast4: c.idNumberLast4, verifiedAt: c.kycVerifiedAt?.toISOString() ?? null } : null,
    createdAt: c.createdAt.toISOString(),
  };
}

/**
 * What subscribers see of themselves (/me): no staff notes, tags, custom fields or old-system
 * references, which are the ISP's internal records.
 */
export function toSelfDto(c: CustomerRow) {
  const { notes: _notes, tags: _tags, customFields: _custom, externalRef: _ref, sourceSystem: _source, mapNodeId: _node, suspension: _suspension, ...self } = toCustomerDto(c);
  return self;
}

/** Matches frontend `Subscription`. */
export function toSubscriptionDto(
  s: SubscriptionRow,
  plan: PlanRow,
  money: { due: number; credit: number },
  scheduled: { plan: PlanRow; effectiveAt: Date } | null = null,
  left: LeftToPay | null = null,
) {
  return {
    id: s.id,
    ispId: s.tenantId,
    customerId: s.customerId,
    plan: toPlanDto(plan),
    status: s.status,
    startedAt: s.startedAt?.toISOString() ?? null,
    expiresAt: s.expiresAt?.toISOString() ?? null,
    autoRenew: s.autoRenew,
    lastRenewedAt: s.lastRenewedAt?.toISOString(),
    /** While paused, the days left are frozen until pausedUntil (or an earlier resume). */
    pausedAt: s.pausedAt?.toISOString() ?? null,
    pausedUntil: s.pausedUntil?.toISOString() ?? null,
    /** Amount still owed on open invoices after applying credit. */
    outstandingBalance: money.due,
    creditBalance: Math.max(0, money.credit),
    /** What is left to pay for the package, after credit. Screens show this figure and never work out their own. */
    leftToPay: left,
    /** Paid plan change that starts when the current period ends. */
    scheduledChange: scheduled ? { plan: toPlanDto(scheduled.plan), effectiveAt: scheduled.effectiveAt.toISOString() } : null,
  };
}
