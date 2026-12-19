import { validityOf, type PlanRow } from '../billing/billing.service';

export function toPlanDto(p: PlanRow) {
  return {
    id: p.id,
    ispId: p.tenantId,
    name: p.name,
    kind: p.kind,
    speedMbps: p.speedMbps,
    uploadMbps: p.uploadMbps ?? p.speedMbps,
    burst: p.burst,
    price: p.price,
    validity: validityOf(p),
    billingCycleDays: p.billingCycleDays,
    validityMode: p.validityMode,
    dataCapMb: p.dataCapMb,
    fupMbps: p.fupMbps,
    timeWindow: p.timeWindow,
    deviceLimit: p.deviceLimit,
    antiTethering: p.antiTethering,
    description: p.description,
    features: p.features,
    isActive: p.isActive,
    isPopular: p.isPopular,
    badge: p.badge,
    sortOrder: p.sortOrder,
    serviceProfile: p.serviceProfile,
    visibleOn: p.visibleOn,
    siteIds: p.siteIds,
    visibility: p.visibility,
    visibilityRules: p.visibilityRules,
  };
}

/** Subscriber/public view: no internal router profile or targeting rules. */
export function toPublicPlanDto(p: PlanRow) {
  const { serviceProfile: _sp, visibility: _v, visibilityRules: _r, siteIds: _s, visibleOn: _o, ...rest } = toPlanDto(p);
  return rest;
}
