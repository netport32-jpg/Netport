import { hardStop, limitState, resolveEntitlements, type PlanEntitlements } from './entitlements';

const plan: PlanEntitlements = { id: 'starter', name: 'Starter', limits: { customers: 100, routers: 1, staff: 3, sites: 1 }, features: ['hotspot'] };
const tenant = (over: object = {}) => ({ status: 'active' as const, trialEndsAt: null, entitlementOverrides: null, ...over });

describe('plan limits', () => {
  it('small limits are exact, larger ones have 10% of slack', () => {
    expect([1, 3, 9, 10, 100].map(hardStop)).toEqual([1, 3, 9, 11, 110]);
    expect([89, 90, 100, 109, 110].map((n) => limitState(n, 100))).toEqual(['ok', 'near', 'over', 'over', 'blocked']);
    expect(limitState(1e6, null)).toBe('ok');
  });

  it('a running trial has every feature and the trial cap; an ended one follows the plan', () => {
    const now = new Date('2026-12-17T00:00:00Z');
    const running = resolveEntitlements(tenant({ status: 'trial', trialEndsAt: new Date('2026-12-20T00:00:00Z') }), plan, 50, now);
    expect(running).toMatchObject({ trial: true, limits: { customers: 50, routers: null }, features: { ai_agent: true } });
    const ended = resolveEntitlements(tenant({ status: 'trial', trialEndsAt: new Date('2026-12-10T00:00:00Z') }), plan, 50, now);
    expect(ended).toMatchObject({ trial: false, limits: { customers: 100, routers: 1 }, features: { hotspot: true, ai_agent: false } });
  });

  it('a trial with no cap has no customer limit', () => {
    const now = new Date('2026-12-17T00:00:00Z');
    const r = resolveEntitlements(tenant({ status: 'trial', trialEndsAt: new Date('2026-12-20T00:00:00Z') }), plan, null, now);
    expect(r.limits.customers).toBeNull();
  });

  it('exceptions for one ISP win, including "no limit" and taking a feature away', () => {
    const r = resolveEntitlements(tenant({ entitlementOverrides: { limits: { routers: null, staff: 10 }, features: { whatsapp: true, hotspot: false } } }), plan, 50);
    expect(r.limits).toEqual({ customers: 100, routers: null, staff: 10, sites: 1 });
    expect(r.features).toMatchObject({ whatsapp: true, hotspot: false });
  });
});
