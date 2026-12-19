import { computePlatformFeeKes, previousNairobiMonth, resolveTenantBilling } from './saas-billing.rules';
import type { PlatformBillingModel } from '../database/schema';

describe('platform SaaS billing models', () => {
  it('computes flat monthly in whole KES', () => {
    expect(
      computePlatformFeeKes({
        model: 'flat_monthly',
        rateKes: 6500,
        percentBps: 0,
        activeSubscribers: 100,
        collectionsKes: 1_000_000,
      }),
    ).toBe(6500);
  });

  it('computes per active subscriber', () => {
    expect(
      computePlatformFeeKes({
        model: 'per_active_subscriber',
        rateKes: 6,
        percentBps: 0,
        activeSubscribers: 250,
        collectionsKes: 0,
      }),
    ).toBe(1500);
  });

  it('computes percent of collections in basis points without skimming semantics', () => {
    // 150 bps = 1.5% of 1_000_000 = 15_000 — invoiced separately to the ISP
    expect(
      computePlatformFeeKes({
        model: 'percent_of_collections',
        rateKes: 0,
        percentBps: 150,
        activeSubscribers: 0,
        collectionsKes: 1_000_000,
      }),
    ).toBe(15_000);
  });

  describe('active customers plus hotspot', () => {
    const growth = { model: 'active_plus_hotspot' as const, rateKes: 20, percentBps: 200, minimumKes: 5000, volume: { from: 1500, rateKes: 15 }, activeSubscribers: 0, collectionsKes: 0 };
    it.each([
      ['below the minimum', { homeSubscribers: 100, hotspotKes: 10_000 }, 5000],
      ['customers only', { homeSubscribers: 400 }, 8000],
      ['customers and hotspot sales', { homeSubscribers: 400, hotspotKes: 100_000 }, 10_000],
      ['only customers above 1,500 get the volume price', { homeSubscribers: 2000 }, 37_500],
      ['nothing used still pays the minimum', {}, 5000],
      ['half a month pays half the minimum', { share: 0.5 }, 2500],
    ])('%s', (_name, used, kes) => expect(computePlatformFeeKes({ ...growth, ...used })).toBe(kes));

    it('an agreed rate replaces the volume price but keeps the minimum', () => {
      const plan = { billingModel: 'active_plus_hotspot', priceKes: 20, percentBps: 200, minimumKes: 5000, volumeFrom: 1500, volumeRateKes: 15 };
      const none = { billingModelOverride: null, billingRateKesOverride: null, billingPercentBpsOverride: null };
      expect(resolveTenantBilling(none as never, plan as never)).toMatchObject({ volume: { from: 1500, rateKes: 15 }, minimumKes: 5000, overrideActive: false });
      expect(resolveTenantBilling({ ...none, billingRateKesOverride: 12 } as never, plan as never)).toMatchObject({ rateKes: 12, volume: null, minimumKes: 5000 });
      expect(resolveTenantBilling({ ...none, billingModelOverride: 'flat_monthly', billingRateKesOverride: 900 } as never, plan as never)).toMatchObject({ minimumKes: 0 });
    });
  });

  it('resolves tenant override over catalogue plan', () => {
    const tenant = {
      billingModelOverride: 'percent_of_collections' as PlatformBillingModel,
      billingRateKesOverride: null,
      billingPercentBpsOverride: 200,
    };
    const plan = { billingModel: 'flat_monthly' as PlatformBillingModel, priceKes: 2500, percentBps: 0 };
    const r = resolveTenantBilling(tenant as never, plan as never);
    expect(r.model).toBe('percent_of_collections');
    expect(r.percentBps).toBe(200);
    expect(r.overrideActive).toBe(true);
  });

  it('returns a previous Nairobi month window', () => {
    const { periodStart, periodEnd, label } = previousNairobiMonth(new Date('2026-11-23T12:00:00Z'));
    expect(label).toBe('2026-10');
    expect(periodEnd.getTime()).toBeGreaterThan(periodStart.getTime());
  });
});
