import { checkedLimits, SESSION_LIMITS, timeLeft, whyOver, type SessionClock } from './session-limits';

const now = new Date('2026-12-31T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const s = (over: Partial<SessionClock>): SessionClock => ({ principalType: 'staff', signedInAt: ago(40), lastActivityAt: ago(0), supportGrantId: null, ...over });

describe('session limits', () => {
  it('are the agreed ones', () => {
    expect(SESSION_LIMITS.platform_owner).toEqual({ idleMinutes: 15, maxMinutes: 720 });
    expect(SESSION_LIMITS.staff).toEqual({ idleMinutes: 30, maxMinutes: 1440 });
    expect(SESSION_LIMITS.subscriber).toEqual({ idleMinutes: null, maxMinutes: 129_600 });
  });

  it.each([
    [{ idleMinutes: 0, maxMinutes: 720 }],
    [{ idleMinutes: 720, maxMinutes: 720 }],
    [{ idleMinutes: 15, maxMinutes: 0 }],
    [{ idleMinutes: NaN, maxMinutes: 720 }],
    [{ idleMinutes: 15, maxMinutes: 200_000 }],
  ])('refuses %j', (l) => expect(() => checkedLimits({ staff: l })).toThrow(/Session limit/));

  it('ends at the limit, not before', () => {
    expect(whyOver(s({ lastActivityAt: ago(29.9) }), now)).toBeNull();
    expect(whyOver(s({ lastActivityAt: ago(30) }), now)).toBe('idle');
    expect(whyOver(s({ principalType: 'platform_owner', lastActivityAt: ago(15) }), now)).toBe('idle');
    expect(whyOver(s({ signedInAt: ago(1440) }), now)).toBe('max');
  });

  it('never calls a customer, a reseller, support or a sign-in from before the release away', () => {
    const long = { signedInAt: ago(600), lastActivityAt: ago(600) };
    expect(whyOver(s({ ...long, principalType: 'subscriber' }), now)).toBeNull();
    expect(whyOver(s({ ...long, principalType: 'reseller' }), now)).toBeNull();
    expect(whyOver(s({ ...long, supportGrantId: 'g' }), now)).toBeNull();
    expect(timeLeft(s({ ...long, lastActivityAt: null }), now)).toEqual({ idle: null, max: 840 * 60 });
  });
});
