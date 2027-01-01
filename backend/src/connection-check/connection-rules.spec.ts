import { explainConnection, type ConnectionFacts } from './connection-rules';

const NOW = new Date('2027-01-05T09:00:00Z'); // 12:00 in Nairobi
const min = (n: number) => new Date(NOW.getTime() + n * 60_000);
const day = (n: number) => min(n * 1440);

/** Paid, switched on, the router checks in and others are online: only the home is silent. */
const base: ConnectionFacts = {
  customerStatus: 'active',
  suspensionReason: null,
  subscription: { status: 'active', expiresAt: day(10), pausedUntil: null },
  canResume: true,
  waitingPayment: null,
  accounts: [{ type: 'pppoe', status: 'active' }],
  restore: null,
  renewedAt: day(-20),
  plan: { timeWindow: null, capBytes: null },
  usedBytes: 0,
  timezone: 'Africa/Nairobi',
  outage: null,
  router: { lastHeartbeatAt: min(-1) },
  session: { startedAt: day(-2), updatedAt: min(-40), stoppedAt: min(-40), cause: 'Lost-Carrier' },
  othersOnline: 12,
  serverUpSeconds: 86_400,
};
const live = { startedAt: day(-2), updatedAt: min(-3), stoppedAt: null, cause: null };
const outage = { ref: 'INC-4', message: 'Fibre cut at Kasarani.', eta: min(90) };
const ask = (o: Partial<ConnectionFacts>, now = NOW) => explainConnection({ ...base, ...o }, 180, now);
const expired = { status: 'expired' as const, expiresAt: day(-1), pausedUntil: null };

describe('why am I offline', () => {
  it('suspended comes first, and only a debt is settled by paying', () => {
    expect(ask({ customerStatus: 'suspended', suspensionReason: 'non_payment', outage, session: live })).toMatchObject({ cause: 'suspended', step: 'pay' });
    expect(ask({ customerStatus: 'suspended', suspensionReason: 'abuse' })).toMatchObject({ cause: 'suspended', step: 'support' });
    // No reason on record: no guess about money.
    expect(ask({ customerStatus: 'suspended' })).toMatchObject({ cause: 'suspended', step: 'support' });
    expect(ask({ customerStatus: 'suspended', suspensionReason: 'non_payment', waitingPayment: { kind: 'approval', at: min(-30) } })).toMatchObject({ cause: 'payment_checking' });
    expect(ask({ subscription: { status: 'suspended', expiresAt: day(5), pausedUntil: null } })).toMatchObject({ cause: 'suspended', step: 'support' });
  });

  it('paused offers to resume only when the app can do it', () => {
    const subscription = { status: 'paused' as const, expiresAt: day(5), pausedUntil: day(3) };
    expect(ask({ subscription, outage })).toMatchObject({ cause: 'paused', step: 'resume', until: day(3).toISOString() });
    expect(ask({ subscription, canResume: false })).toMatchObject({ cause: 'paused', step: 'support' });
    expect(ask({ subscription: { ...subscription, pausedUntil: day(-1) } }).until).toBeNull();
  });

  it('expired asks for money, unless money is already on its way', () => {
    expect(ask({ subscription: expired })).toMatchObject({ cause: 'payment_needed', step: 'pay', text: expect.stringContaining('4 Jan') });
    // The clock decides, even before the nightly job marks it.
    expect(ask({ subscription: { status: 'active', expiresAt: NOW, pausedUntil: null }, session: live }).cause).toBe('payment_needed');
    expect(ask({ subscription: { status: 'pending', expiresAt: null, pausedUntil: null } })).toMatchObject({ cause: 'payment_needed', title: 'Your package has not started' });
    expect(ask({ subscription: expired, waitingPayment: { kind: 'approval', at: day(-2) } })).toMatchObject({ cause: 'payment_checking', step: 'support', text: expect.stringContaining('do not pay again') });
    expect(ask({ subscription: expired, waitingPayment: { kind: 'provider', at: min(-3) } })).toMatchObject({ cause: 'payment_checking', step: 'wait', until: min(7).toISOString() });
    // An unanswered prompt from an hour ago, or a code from last month, no longer holds them back.
    expect(ask({ subscription: expired, waitingPayment: { kind: 'provider', at: min(-60) } }).cause).toBe('payment_needed');
    expect(ask({ subscription: expired, waitingPayment: { kind: 'approval', at: day(-8) } }).cause).toBe('payment_needed');
  });

  it('paid but still switched off: wait first, then call the provider', () => {
    const off = [{ type: 'pppoe' as const, status: 'suspended' as const }];
    expect(ask({ accounts: off, renewedAt: min(-2) })).toMatchObject({ cause: 'connecting', step: 'wait', until: min(8).toISOString() });
    expect(ask({ accounts: off, renewedAt: min(-30) })).toMatchObject({ cause: 'connecting', step: 'support' });
    expect(ask({ restore: { status: 'queued', at: min(-1) } })).toMatchObject({ cause: 'connecting', step: 'wait' });
    expect(ask({ restore: { status: 'failed', at: min(-1) } })).toMatchObject({ cause: 'connecting', step: 'support' });
    // Connected since the order was given: it worked.
    expect(ask({ restore: { status: 'failed', at: min(-20) }, session: { ...live, startedAt: min(-10) } }).cause).toBe('online');
    // Connected from before the order: that may be the page that asks for money.
    expect(ask({ restore: { status: 'queued', at: min(-1) }, session: live }).cause).toBe('connecting');
  });

  it('knows packages with hours and data limits', () => {
    const night = { timeWindow: { start: '22:00', end: '06:00' }, capBytes: null };
    expect(ask({ plan: night })).toMatchObject({ cause: 'outside_hours', text: expect.stringContaining('22:00') });
    // 22:30 in Nairobi is 19:30 in UTC.
    expect(ask({ plan: night, router: { lastHeartbeatAt: new Date('2027-01-05T19:29:30Z') } }, new Date('2027-01-05T19:30:00Z')).cause).not.toBe('outside_hours');
    const capped = { timeWindow: null, capBytes: 1000 };
    expect(ask({ plan: capped, usedBytes: 1000 })).toMatchObject({ cause: 'data_used', step: 'pay' });
    expect(ask({ plan: capped, usedBytes: 999 }).cause).toBe('own_equipment');
  });

  it('a known outage explains it before any guess about the home', () => {
    expect(ask({ outage })).toMatchObject({ cause: 'outage', step: 'wait', until: min(90).toISOString(), text: expect.stringContaining('Fibre cut') });
    expect(ask({ outage: { ...outage, eta: min(-5) } }).until).toBeNull();
  });

  it('says the provider is down only when their router really went silent', () => {
    expect(ask({ router: { lastHeartbeatAt: min(-10) } })).toMatchObject({ cause: 'isp_unreachable', step: 'support' });
    expect(ask({ router: { lastHeartbeatAt: new Date(NOW.getTime() - 179_000) } }).cause).toBe('own_equipment');
    expect(ask({ router: { lastHeartbeatAt: new Date(NOW.getTime() - 180_000) } }).cause).toBe('isp_unreachable');
    // It just reported this customer's own session: it is alive.
    expect(ask({ router: { lastHeartbeatAt: min(-10) }, session: live }).cause).toBe('online');
    // An older session report is no such proof.
    expect(ask({ router: { lastHeartbeatAt: min(-10) }, session: { ...live, updatedAt: min(-12) } }).cause).toBe('isp_unreachable');
    // We were down ourselves.
    expect(ask({ router: { lastHeartbeatAt: min(-10) }, serverUpSeconds: 60 })).toMatchObject({ cause: 'unknown', step: 'wait' });
  });

  it('online needs fresh news of the session', () => {
    expect(ask({ session: live })).toMatchObject({ cause: 'online', step: 'restart' });
    expect(ask({ session: { ...live, updatedAt: min(-16) } }).cause).toBe('unknown');
  });

  it('blames the home only when everything else is known to work', () => {
    expect(ask({})).toMatchObject({ cause: 'own_equipment', step: 'restart', text: expect.stringContaining('11:20') });
    expect(ask({ accounts: [{ type: 'hotspot', status: 'active' }] }).text).toContain('sign in');
    // Nobody else on that router: their own recent sign-off is enough, an old or odd one is not.
    expect(ask({ othersOnline: 0 }).cause).toBe('own_equipment');
    expect(ask({ othersOnline: 0, session: { ...base.session!, cause: 'NAS-Reboot' } }).cause).toBe('unknown');
    expect(ask({ othersOnline: 0, session: { ...base.session!, stoppedAt: day(-3) } }).cause).toBe('unknown');
  });

  it("admits when it doesn't know", () => {
    for (const o of [{ subscription: null }, { router: null }, { router: { lastHeartbeatAt: null } }, { session: null }, { accounts: [], session: null }] as Partial<ConnectionFacts>[]) {
      expect(ask(o)).toMatchObject({ cause: 'unknown', title: "We don't know yet", step: 'support' });
    }
  });

  it('gives one step and a finding to send, with the local time', () => {
    const a = ask({});
    expect(a.finding).toMatch(/^Connection check on Tue,? 5 Jan,? 12:00: Your router is off or not connected\./);
  });
});
