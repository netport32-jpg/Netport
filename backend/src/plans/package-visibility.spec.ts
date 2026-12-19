import { availabilityFor, type CatalogFacts } from './package-visibility';
import type { PlanRowLike } from './package-types';

const now = new Date('2026-12-16T12:00:00Z');
const plan = (over: Partial<PlanRowLike> = {}): PlanRowLike => ({
  id: 'p1', isActive: true, deletedAt: null, visibleOn: ['portal', 'app', 'reseller'], siteIds: null, visibility: 'public', visibilityRules: null, ...over,
});
const facts = (over: Partial<CatalogFacts> = {}): CatalogFacts => ({
  customer: { status: 'active', tags: ['Student'], createdAt: new Date(now.getTime() - 100 * 86_400_000) },
  currentPlanIds: new Set(), allowlistedPlanIds: new Set(), hidePlanIds: new Set(), onlyPlanIds: new Set(),
  siteIds: new Set(['s1']), nasIds: new Set(['n1']), serviceTypes: new Set(['pppoe']), boughtPlanIds: new Set(), now, ...over,
});

describe('package visibility', () => {
  it('public packages show on their channels only', () => {
    expect(availabilityFor(plan(), 'app', facts())).toBe('buy');
    expect(availabilityFor(plan({ visibleOn: ['portal'] }), 'app', facts())).toBeNull();
    expect(availabilityFor(plan({ isActive: false }), 'app', facts())).toBeNull();
  });

  it('per-site packages need a matching site', () => {
    expect(availabilityFor(plan({ siteIds: ['s1'] }), 'app', facts())).toBe('buy');
    expect(availabilityFor(plan({ siteIds: ['s2'] }), 'app', facts())).toBeNull();
    expect(availabilityFor(plan({ siteIds: ['s1'] }), 'portal', facts({ customer: null, siteIds: new Set() }))).toBeNull();
  });

  it('hidden is staff-only; grandfathered stays renewable for holders', () => {
    expect(availabilityFor(plan({ visibility: 'hidden' }), 'app', facts())).toBeNull();
    expect(availabilityFor(plan({ visibility: 'grandfathered' }), 'app', facts())).toBeNull();
    expect(availabilityFor(plan({ visibility: 'grandfathered' }), 'app', facts({ currentPlanIds: new Set(['p1']) }))).toBe('renew');
    expect(availabilityFor(plan({ visibility: 'hidden' }), 'app', facts({ currentPlanIds: new Set(['p1']) }))).toBe('renew');
  });

  it('segments AND across rule kinds, OR within one (tags are case-insensitive)', () => {
    const seg = (r: PlanRowLike['visibilityRules']) => plan({ visibility: 'segment', visibilityRules: r });
    expect(availabilityFor(seg({ tags: ['student', 'corporate'] }), 'app', facts())).toBe('buy');
    expect(availabilityFor(seg({ tags: ['student'], siteIds: ['s9'] }), 'app', facts())).toBeNull();
    expect(availabilityFor(seg({ minTenureDays: 90, statuses: ['active'] }), 'app', facts())).toBe('buy');
    expect(availabilityFor(seg({ minTenureDays: 365 }), 'app', facts())).toBeNull();
    expect(availabilityFor(seg({ boughtPlanIds: ['old'] }), 'app', facts({ boughtPlanIds: new Set(['old']) }))).toBe('buy');
    expect(availabilityFor(seg({ serviceTypes: ['hotspot'] }), 'app', facts())).toBeNull();
    expect(availabilityFor(seg({ tags: ['student'] }), 'portal', facts({ customer: null }))).toBeNull();
  });

  it('allowlist: listed customers only', () => {
    expect(availabilityFor(plan({ visibility: 'allowlist' }), 'app', facts())).toBeNull();
    expect(availabilityFor(plan({ visibility: 'allowlist' }), 'app', facts({ allowlistedPlanIds: new Set(['p1']) }))).toBe('buy');
  });

  it('customer overrides: "only these" wins over rules; "hide" removes', () => {
    expect(availabilityFor(plan({ visibility: 'hidden' }), 'app', facts({ onlyPlanIds: new Set(['p1']) }))).toBe('buy');
    expect(availabilityFor(plan({ id: 'p2' }), 'app', facts({ onlyPlanIds: new Set(['p1']) }))).toBeNull();
    expect(availabilityFor(plan(), 'app', facts({ hidePlanIds: new Set(['p1']) }))).toBeNull();
    expect(availabilityFor(plan(), 'app', facts({ hidePlanIds: new Set(['p1']), currentPlanIds: new Set(['p1']) }))).toBe('renew');
  });
});
