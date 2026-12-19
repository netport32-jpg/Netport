import { canMoveTo, defaultPublicMessage, isSessionDrop, resolvedMessage, severityFor } from './incident-rules';

describe('incident rules (§8.2)', () => {
  it('spots a session drop only when many lines fell and few came back', () => {
    expect(isSessionDrop({ baseline: 100, activeNow: 40, drops: 45 })).toBe(true);
    // A normal evening churn: few drops.
    expect(isSessionDrop({ baseline: 100, activeNow: 92, drops: 8 })).toBe(false);
    // Many dropped but most already reconnected (a router reboot that recovered).
    expect(isSessionDrop({ baseline: 100, activeNow: 85, drops: 40 })).toBe(false);
    // Tiny routers never trip it on a handful of users.
    expect(isSessionDrop({ baseline: 12, activeNow: 2, drops: 9 })).toBe(false);
    expect(isSessionDrop({ baseline: 0, activeNow: 0, drops: 0 })).toBe(false);
  });

  it('grades severity by who is cut off', () => {
    expect(severityFor(500, false, 'uplink')).toBe('minor');
    expect(severityFor(5, true, 'nas')).toBe('minor');
    expect(severityFor(25, true, 'nas')).toBe('major');
    expect(severityFor(5, true, 'site')).toBe('major');
    expect(severityFor(60, true, 'site')).toBe('critical');
    expect(severityFor(250, true, 'node')).toBe('critical');
  });

  it('allows only forward moves, and nothing after resolved', () => {
    expect(canMoveTo('suspected', 'confirmed')).toBe(true);
    expect(canMoveTo('mitigating', 'confirmed')).toBe(true);
    expect(canMoveTo('confirmed', 'suspected')).toBe(false);
    expect(canMoveTo('resolved', 'confirmed')).toBe(false);
  });

  it('writes plain messages for subscribers', () => {
    const started = new Date('2026-12-17T11:10:00Z');
    expect(defaultPublicMessage({ place: 'Kasarani', startedAt: started, eta: new Date('2026-12-17T12:30:00Z') })).toBe(
      "We know about a problem affecting internet in Kasarani since 14:10. Our technicians are working on it. We expect it fixed by 15:30. We'll message you when it's fixed.",
    );
    expect(resolvedMessage({ startedAt: started, resolvedAt: new Date('2026-12-17T11:55:00Z') })).toMatch(/about 45 minutes/);
    expect(resolvedMessage({ startedAt: started, resolvedAt: new Date('2026-12-17T16:10:00Z') })).toMatch(/about 5 hours/);
  });
});
