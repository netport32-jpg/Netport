import { describeDuration, extendLimitSeconds, planExtension } from './extensions';

const now = new Date('2026-12-16T10:00:00Z');

describe('planExtension', () => {
  it('adds to a live expiry, and to now for a lapsed one', () => {
    const live = new Date('2026-12-20T10:00:00Z');
    expect(planExtension({ amount: 2, unit: 'days' }, live, now)).toEqual({ to: new Date('2026-12-22T10:00:00Z'), seconds: 2 * 86_400 });
    const lapsed = new Date('2026-12-01T10:00:00Z');
    expect(planExtension({ amount: 6, unit: 'hours' }, lapsed, now)).toEqual({ to: new Date('2026-12-16T16:00:00Z'), seconds: 6 * 3600 });
    expect(planExtension({ amount: 1, unit: 'days' }, null, now).seconds).toBe(86_400);
  });

  it('sets an exact date, which must be later than the current expiry', () => {
    const live = new Date('2026-12-20T10:00:00Z');
    expect(planExtension({ until: new Date('2026-12-25T10:00:00Z') }, live, now).seconds).toBe(5 * 86_400);
    expect(() => planExtension({ until: new Date('2026-12-19T10:00:00Z') }, live, now)).toThrow(RangeError);
    expect(() => planExtension({ amount: 400, unit: 'days' }, live, now)).toThrow(/366/);
  });
});

describe('extendLimitSeconds', () => {
  it('takes the most generous role; owners and unlimited roles have no limit', () => {
    expect(extendLimitSeconds([{ extendDays: 3 }, { extendDays: 30 }], false)).toBe(30 * 86_400);
    expect(extendLimitSeconds([{ extendDays: 3 }, { extendDays: null }], false)).toBeNull();
    expect(extendLimitSeconds([{ extendDays: 3 }], true)).toBeNull();
    expect(extendLimitSeconds([{}], false)).toBe(86_400);
    expect(extendLimitSeconds([], false)).toBe(86_400);
  });
});

describe('describeDuration', () => {
  it('speaks in hours up to two days, then days', () => {
    expect(describeDuration(3600)).toBe('1 hour');
    expect(describeDuration(36 * 3600)).toBe('36 hours');
    expect(describeDuration(3 * 86_400)).toBe('3 days');
  });
});
