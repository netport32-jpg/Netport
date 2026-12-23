import { pauseRefusal, resumedExpiry } from './pause.rules';

const now = new Date('2026-12-23T10:00:00Z');
const day = 86_400_000;
const rules = { maxDays: 30, perYear: 2 };

describe('pause rules', () => {
  it('adds the paused time back to the expiry', () => {
    const exp = new Date(now.getTime() + 10 * day);
    const pausedAt = new Date(now.getTime() - 5 * day);
    expect(resumedExpiry(exp, pausedAt, now).getTime()).toBe(exp.getTime() + 5 * day);
  });
  it('allows a normal pause and refuses the edge cases', () => {
    const base = { status: 'active', expiresAt: new Date(now.getTime() + 10 * day), days: 7, pausesThisYear: 0, bySubscriber: true };
    expect(pauseRefusal(base, rules, now)).toBeNull();
    expect(pauseRefusal({ ...base, status: 'paused' }, rules, now)?.code).toBe('ALREADY_PAUSED');
    expect(pauseRefusal({ ...base, expiresAt: new Date(now.getTime() + 3_600_000) }, rules, now)?.code).toBe('NOTHING_TO_PAUSE');
    expect(pauseRefusal({ ...base, status: 'expired' }, rules, now)?.code).toBe('NOTHING_TO_PAUSE');
    expect(pauseRefusal({ ...base, days: 31 }, rules, now)?.code).toBe('PAUSE_TOO_LONG');
    expect(pauseRefusal({ ...base, pausesThisYear: 2 }, rules, now)?.code).toBe('PAUSE_LIMIT');
  });
  it('lets staff pause longer and more often', () => {
    const base = { status: 'active', expiresAt: new Date(now.getTime() + 10 * day), days: 60, pausesThisYear: 5, bySubscriber: false };
    expect(pauseRefusal(base, rules, now)).toBeNull();
    expect(pauseRefusal({ ...base, days: 91 }, rules, now)?.code).toBe('PAUSE_TOO_LONG');
  });
});
