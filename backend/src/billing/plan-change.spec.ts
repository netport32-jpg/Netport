import { addValidity, approxDays, periodMs, validityLabel } from './period';
import { MIN_PRORATION_MS, quotePlanChange, type PricedPlan } from './plan-change';

const DAY = 86_400_000;
const now = new Date('2026-12-01T10:00:00Z');
const days = (value: number) => ({ unit: 'days' as const, value });
const basic: PricedPlan = { id: 'basic', price: 1500, validity: days(30) }; // 50/day
const pro: PricedPlan = { id: 'pro', price: 3000, validity: days(30) }; // 100/day
const weekly: PricedPlan = { id: 'weekly', price: 350, validity: days(7) }; // 50/day
const expires = new Date(now.getTime() + 10 * DAY);

describe('validity', () => {
  it('adds minutes, hours, days and clamped calendar months', () => {
    expect(addValidity(now, { unit: 'minutes', value: 90 }).getTime()).toBe(now.getTime() + 90 * 60_000);
    expect(addValidity(now, { unit: 'hours', value: 3 }).getTime()).toBe(now.getTime() + 3 * 3_600_000);
    expect(addValidity(new Date('2026-01-31T09:00:00Z'), { unit: 'months', value: 1 }).toISOString()).toBe('2026-02-28T09:00:00.000Z');
    expect(addValidity(new Date('2028-01-31T09:00:00Z'), { unit: 'months', value: 1 }).toISOString()).toBe('2028-02-29T09:00:00.000Z');
    expect(addValidity(new Date('2026-11-15T09:00:00Z'), { unit: 'months', value: 3 }).toISOString()).toBe('2027-02-15T09:00:00.000Z');
    expect(periodMs(new Date('2026-02-01T00:00:00Z'), { unit: 'months', value: 1 })).toBe(28 * DAY);
  });
  it('labels and approximates', () => {
    expect(validityLabel({ unit: 'months', value: 1 })).toBe('1 month');
    expect(validityLabel(days(30))).toBe('30 days');
    expect(approxDays({ unit: 'hours', value: 25 })).toBe(2);
    expect(approxDays({ unit: 'months', value: 2 })).toBe(60);
  });
});

describe('quotePlanChange', () => {
  it('starts now at full price when there is no live service', () => {
    const q = quotePlanChange({ current: basic, target: pro, expiresAt: new Date(now.getTime() - DAY), live: false, now });
    expect(q).toMatchObject({ mode: 'start_now', amount: 3000, subtotal: 3000, credit: 0, period: days(30), effectiveAt: now });
    expect(q.expiresAt.getTime()).toBe(now.getTime() + 30 * DAY);
  });

  it('starts now for a brand-new subscriber', () => {
    expect(quotePlanChange({ current: null, target: basic, expiresAt: null, live: false, now }).mode).toBe('start_now');
  });

  it('renews the current plan after the current expiry', () => {
    const q = quotePlanChange({ current: basic, target: basic, expiresAt: expires, live: true, now });
    expect(q).toMatchObject({ mode: 'renewal', amount: 1500, effectiveAt: expires });
    expect(q.expiresAt.getTime()).toBe(expires.getTime() + 30 * DAY);
  });

  it('upgrades now and charges only the rate difference for the time left, keeping the expiry', () => {
    const q = quotePlanChange({ current: basic, target: pro, expiresAt: expires, live: true, now });
    expect(q).toMatchObject({ mode: 'upgrade_now', amount: 500, period: null, effectiveAt: now, expiresAt: expires });
  });

  it('upgrade on day 1 vs day 29 of a 30-day period', () => {
    const day1 = quotePlanChange({ current: basic, target: pro, expiresAt: new Date(now.getTime() + 29 * DAY), live: true, now });
    const day29 = quotePlanChange({ current: basic, target: pro, expiresAt: new Date(now.getTime() + DAY), live: true, now });
    expect(day1.amount).toBe(1450);
    expect(day29.amount).toBe(50);
  });

  it('rounds proration up to a whole shilling and never charges zero', () => {
    const almost = new Date(now.getTime() + MIN_PRORATION_MS + 1000);
    const q = quotePlanChange({ current: basic, target: pro, expiresAt: almost, live: true, now });
    expect(q.mode).toBe('upgrade_now');
    expect(q.amount).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(q.amount)).toBe(true);
  });

  it('schedules a downgrade for when the current period ends, at full price', () => {
    const q = quotePlanChange({ current: pro, target: basic, expiresAt: expires, live: true, now });
    expect(q).toMatchObject({ mode: 'scheduled', amount: 1500, effectiveAt: expires });
  });

  it('schedules a same-rate switch (no proration windfall either way)', () => {
    expect(quotePlanChange({ current: basic, target: weekly, expiresAt: expires, live: true, now }).mode).toBe('scheduled');
  });

  it('treats a period about to end as over', () => {
    const q = quotePlanChange({ current: basic, target: pro, expiresAt: new Date(now.getTime() + 5 * 60_000), live: true, now });
    expect(q.mode).toBe('start_now');
  });

  it('renewing the already-scheduled plan appends a period instead of rescheduling', () => {
    const q = quotePlanChange({ current: pro, target: basic, expiresAt: expires, live: true, scheduledPlanId: 'basic', now });
    expect(q.mode).toBe('renewal');
  });

  describe('tenant policy', () => {
    it('restart_now upgrade: new full period now, unused value credited (rounded down)', () => {
      const q = quotePlanChange({ current: basic, target: pro, expiresAt: expires, live: true, policy: { upgrade: 'restart_now', downgrade: 'next_renewal' }, now });
      expect(q).toMatchObject({ mode: 'restart_now', subtotal: 3000, credit: 500, amount: 2500, effectiveAt: now });
      expect(q.expiresAt.getTime()).toBe(now.getTime() + 30 * DAY);
    });

    it('next_renewal upgrade is booked like a downgrade', () => {
      const q = quotePlanChange({ current: basic, target: pro, expiresAt: expires, live: true, policy: { upgrade: 'next_renewal', downgrade: 'next_renewal' }, now });
      expect(q).toMatchObject({ mode: 'scheduled', amount: 3000, effectiveAt: expires });
    });

    it('downgrade now with credit never goes negative', () => {
      const q = quotePlanChange({
        current: pro, target: weekly, expiresAt: new Date(now.getTime() + 20 * DAY), live: true, policy: { upgrade: 'prorate_now', downgrade: 'restart_now' }, now,
      });
      expect(q).toMatchObject({ mode: 'restart_now', subtotal: 350, credit: 350, amount: 0 });
    });

    it('monthly plans prorate on the real month length', () => {
      const m = (id: string, price: number): PricedPlan => ({ id, price, validity: { unit: 'months', value: 1 } });
      const feb = new Date('2026-02-01T00:00:00Z');
      const q = quotePlanChange({ current: m('a', 2800), target: m('b', 5600), expiresAt: new Date(feb.getTime() + 14 * DAY), live: true, now: feb });
      expect(q.amount).toBe(1400); // half of February at 100/day difference
    });
  });
});
