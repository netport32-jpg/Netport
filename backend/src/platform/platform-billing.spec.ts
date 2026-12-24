import { billingPeriods, computePlatformFeeKes, resolveTenantBilling } from './saas-billing.rules';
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

  describe('an ISP\'s own billing dates', () => {
    const at = (s: string) => new Date(`${s}:00+03:00`);
    const isp = { createdAt: at('2027-01-01T10:20'), trialEndsAt: at('2027-01-15T10:20') };

    it('joins 1 Jan, free until 15 Jan, first bill 15 Feb, then every month', () => {
      expect(billingPeriods(isp, at('2027-01-10T09:00'))).toMatchObject({ completed: null, current: { end: at('2027-02-15T00:00') } });
      expect(billingPeriods(isp, at('2027-02-14T23:59')).completed).toBeNull();
      expect(billingPeriods(isp, at('2027-02-15T00:00')).completed).toEqual({
        start: at('2027-01-15T00:00'),
        end: at('2027-02-15T00:00'),
        label: '2027-01-15 to 2027-02-14',
        name: '15 Jan to 14 Feb 2027',
      });
      expect(billingPeriods(isp, at('2027-12-31T12:00')).completed?.label).toBe('2027-11-15 to 2027-12-14');
      expect(billingPeriods(isp, at('2028-01-20T12:00')).completed?.name).toBe('15 Dec 2027 to 14 Jan 2028');
    });

    it('keeps to the end of short months without drifting or leaving gaps', () => {
      const late = { createdAt: at('2027-01-17T08:00'), trialEndsAt: at('2027-01-31T08:00') };
      const ends = ['2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'];
      let before = at('2027-01-31T00:00');
      for (const e of ends) {
        const p = billingPeriods(late, at(`${e}T00:00`)).completed!;
        expect(p.start).toEqual(before);
        expect(p.end).toEqual(at(`${e}T00:00`));
        before = p.end;
      }
    });

    it('charges 3% of hotspot and KES 25 per PPPoE customer in one bill, KES 500 at least', () => {
      const fee = (homeSubscribers: number, hotspotKes: number) =>
        computePlatformFeeKes({ model: 'active_plus_hotspot', rateKes: 25, percentBps: 300, minimumKes: 500, activeSubscribers: 0, collectionsKes: 0, homeSubscribers, hotspotKes });
      expect(fee(0, 100_000)).toBe(3000);
      expect(fee(200, 0)).toBe(5000);
      expect(fee(200, 100_000)).toBe(8000);
      expect(fee(3, 1000)).toBe(500);
    });
  });
});
