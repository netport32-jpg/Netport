import { DEFAULT_OUTAGE_CREDIT_POLICY } from '../database/schema';
import { creditBlocker, defaultCompensationMessage, describeSeconds, grantSeconds, outageSeconds, roundUp, timeValue } from './compensation-rules';

const at = (h: number) => new Date(Date.UTC(2026, 11, 1, h));

describe('compensation rules', () => {
  it('rounds outages up to the unit, never below one unit', () => {
    expect(roundUp(4 * 3600 + 60, 'hour')).toBe(5 * 3600);
    expect(roundUp(5 * 3600, 'day')).toBe(86_400);
    expect(roundUp(25 * 3600, 'day')).toBe(2 * 86_400);
    expect(roundUp(0, 'hour')).toBe(3600);
  });

  it('qualifies only ISP-side, long enough, customer-affecting outages', () => {
    const p = DEFAULT_OUTAGE_CREDIT_POLICY;
    const base = { startedAt: at(0), resolvedAt: at(5), forceMajeure: false, customerImpact: true, affectedCount: 3 };
    expect(creditBlocker(p, base)).toBeNull();
    expect(creditBlocker(p, { ...base, resolvedAt: at(3) })).toMatch(/Shorter than 4/);
    expect(creditBlocker(p, { ...base, forceMajeure: true })).toMatch(/force majeure/);
    expect(creditBlocker(p, { ...base, affectedCount: 0 })).toMatch(/No customers/);
    expect(creditBlocker(p, { ...base, resolvedAt: null })).toMatch(/open/);
    expect(creditBlocker({ ...p, enabled: false }, base)).toMatch(/off/);
  });

  it('computes grant seconds for fixed and outage-length grants', () => {
    expect(grantSeconds({ kind: 'time', mode: 'fixed', seconds: 7200 }, null)).toBe(7200);
    expect(grantSeconds({ kind: 'time', mode: 'outage', unit: 'hour' }, { startedAt: at(0), resolvedAt: at(5) })).toBe(5 * 3600);
    expect(grantSeconds({ kind: 'credit', amount: 100 }, null)).toBe(0);
    expect(() => grantSeconds({ kind: 'time', mode: 'outage', unit: 'day' }, null)).toThrow(/needs an outage/);
    expect(outageSeconds(at(5), at(0))).toBe(0);
  });

  it('values time at the package rate, rounded up to the shilling', () => {
    expect(timeValue(86_400, { price: 3000, validity: { unit: 'days', value: 30 } })).toBe(100);
    expect(timeValue(3600, { price: 3000, validity: { unit: 'days', value: 30 } })).toBe(5); // 4.17 → 5
    expect(timeValue(3600, { price: 0, validity: { unit: 'days', value: 30 } })).toBe(0);
    expect(timeValue(3600, { price: 50, validity: { unit: 'hours', value: 1 } })).toBe(50);
  });

  it('describes durations and writes a plain message', () => {
    expect(describeSeconds(86_400)).toBe('1 day');
    expect(describeSeconds(2 * 86_400 + 3 * 3600)).toBe('2 days 3 hours');
    expect(describeSeconds(5400)).toBe('1 hour 30 minutes');
    expect(defaultCompensationMessage({ isp: 'Kasa Net', grant: { kind: 'time', mode: 'outage', unit: 'day' }, seconds: 86_400, incident: true })).toBe(
      'Kasa Net: sorry for the recent outage. We added 1 day to your package.',
    );
    expect(defaultCompensationMessage({ isp: 'Kasa Net', grant: { kind: 'credit', amount: 200 }, seconds: 0, incident: false })).toMatch(/KES 200 to your account/);
  });
});
