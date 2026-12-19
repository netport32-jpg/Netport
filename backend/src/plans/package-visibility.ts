/**
 * Who may see / buy a package (MASTER_PLAN §21). Pure; the single source of truth used by the
 * portal, app, agent and reseller paths through PackageCatalogService.
 */
import type { PackageChannel, PlanRowLike } from './package-types';

export type Availability = 'buy' | 'renew';

export interface CatalogFacts {
  /** null = anonymous (portal visitor not yet recognised). */
  customer: { status: string; tags: string[]; createdAt: Date } | null;
  /** Current and booked-next packages: always renewable even when hidden from others. */
  currentPlanIds: Set<string>;
  allowlistedPlanIds: Set<string>;
  hidePlanIds: Set<string>;
  onlyPlanIds: Set<string>;
  /** Sites/routers the customer is served from, or the router whose portal is showing. */
  siteIds: Set<string>;
  nasIds: Set<string>;
  serviceTypes: Set<string>;
  boughtPlanIds: Set<string>;
  now: Date;
}

const DAY = 86_400_000;
const meets = (wanted: string[] | undefined, have: Set<string>) => !wanted?.length || wanted.some((w) => have.has(w));

function inSegment(plan: PlanRowLike, f: CatalogFacts): boolean {
  const r = plan.visibilityRules;
  const c = f.customer;
  if (!r || !c) return false;
  return (
    meets(r.tags, new Set(c.tags.map((t) => t.toLowerCase()))) &&
    meets(r.siteIds, f.siteIds) &&
    meets(r.nasIds, f.nasIds) &&
    meets(r.serviceTypes, f.serviceTypes) &&
    (!r.statuses?.length || r.statuses.includes(c.status)) &&
    (r.minTenureDays === undefined || f.now.getTime() - c.createdAt.getTime() >= r.minTenureDays * DAY) &&
    meets(r.boughtPlanIds, f.boughtPlanIds)
  );
}

/** null = not shown. */
export function availabilityFor(plan: PlanRowLike, channel: PackageChannel, f: CatalogFacts): Availability | null {
  const current = f.currentPlanIds.has(plan.id);
  if (!plan.isActive || plan.deletedAt) return null;
  const renewOnly = current ? 'renew' : null;

  // Staff-curated per-customer list wins over every rule.
  if (f.onlyPlanIds.size) return f.onlyPlanIds.has(plan.id) ? (current ? 'renew' : 'buy') : renewOnly;
  if (f.hidePlanIds.has(plan.id)) return renewOnly;
  if (!plan.visibleOn.includes(channel)) return renewOnly;
  if (plan.siteIds?.length && !plan.siteIds.some((s) => f.siteIds.has(s))) return renewOnly;

  let open: boolean;
  switch (plan.visibility) {
    case 'public':
      open = true;
      break;
    case 'segment':
      open = inSegment(plan, f);
      break;
    case 'allowlist':
      open = !!f.customer && f.allowlistedPlanIds.has(plan.id);
      break;
    default: // hidden, grandfathered: holders only
      open = false;
  }
  if (current) return 'renew';
  return open ? 'buy' : null;
}
