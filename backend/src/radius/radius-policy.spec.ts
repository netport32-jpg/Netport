import { decide, EXPIRED_PROFILE, MAX_SESSION_SECONDS, MB, type PolicyInput } from './radius-policy';

const now = new Date('2026-12-16T12:00:00Z');
const inHours = (h: number) => new Date(now.getTime() + h * 3_600_000);
const base = (over: Partial<PolicyInput> = {}): PolicyInput => ({
  account: { type: 'pppoe', status: 'active', profile: null, password: 'pw' },
  customerStatus: 'active',
  subscription: { status: 'active', expiresAt: inHours(5) },
  plan: { speedMbps: 10, serviceProfile: 'home-10', deviceLimit: 1 },
  openSessions: 0,
  now,
  ...over,
});

describe('RADIUS decision', () => {
  it('accepts an active subscriber with plan speed and a session that ends at expiry', () => {
    const d = decide(base());
    expect(d).toMatchObject({ result: 'accept', password: 'pw' });
    if (d.result !== 'accept') throw new Error();
    expect(d.reply).toEqual({ 'Session-Timeout': 5 * 3600, 'Acct-Interim-Interval': 300, 'Mikrotik-Rate-Limit': '10M/10M', 'Mikrotik-Group': 'home-10' });
  });

  it('caps long sessions so the router re-asks at least daily', () => {
    const d = decide(base({ subscription: { status: 'active', expiresAt: inHours(24 * 20) } }));
    expect(d.result === 'accept' && d.reply['Session-Timeout']).toBe(MAX_SESSION_SECONDS);
  });

  it('puts an expired PPPoE subscriber in the walled garden (pay page only)', () => {
    const d = decide(base({ subscription: { status: 'active', expiresAt: inHours(-1) } }));
    expect(d).toMatchObject({ result: 'walled', password: 'pw', reason: 'expired' });
    expect(d.result === 'walled' && d.reply['Mikrotik-Group']).toBe(EXPIRED_PROFILE);
  });

  it('refuses an expired hotspot login so the portal can sell a package', () => {
    const d = decide(base({ account: { type: 'hotspot', status: 'active', profile: null, password: 'pw' }, subscription: null }));
    expect(d).toMatchObject({ result: 'reject', reason: 'expired' });
  });

  it('walls a suspended account even if it has paid time', () => {
    expect(decide(base({ account: { type: 'pppoe', status: 'suspended', profile: null, password: 'pw' } })).reason).toBe('suspended');
    expect(decide(base({ customerStatus: 'suspended' })).reason).toBe('suspended');
  });

  it('enforces the package device limit', () => {
    expect(decide(base({ openSessions: 1 }))).toMatchObject({ result: 'reject', reason: 'device_limit' });
    expect(decide(base({ openSessions: 1, plan: { speedMbps: 10, serviceProfile: null, deviceLimit: 3 } })).result).toBe('accept');
  });

  it('rejects unknown accounts', () => {
    expect(decide(base({ account: null }))).toMatchObject({ result: 'reject', reason: 'no_account' });
  });

  it('never grants a sub-minute session even seconds before expiry', () => {
    const d = decide(base({ subscription: { status: 'active', expiresAt: new Date(now.getTime() + 5_000) } }));
    expect(d.result === 'accept' && d.reply['Session-Timeout']).toBe(60);
  });
});

describe('Package features in the RADIUS reply', () => {
  it('uses separate upload/download rates and burst', () => {
    const d = decide(base({ plan: { speedMbps: 10, uploadMbps: 5, burst: { downMbps: 20, upMbps: 8, thresholdPct: 75, seconds: 16 }, serviceProfile: null, deviceLimit: 1 } }));
    expect(d.result === 'accept' && d.reply['Mikrotik-Rate-Limit']).toBe('5M/10M 8M/20M 3750k/7500k 16/16');
  });

  it('sends the remaining data as Total-Limit (+ gigawords above 4 GiB)', () => {
    const d = decide(base({ plan: { speedMbps: 10, serviceProfile: null, deviceLimit: 1, dataCapMb: 10_240 }, usedBytes: 1024 * MB }));
    if (d.result !== 'accept') throw new Error(d.reason);
    const left = 9 * 1024 * MB;
    expect(d.reply['Mikrotik-Total-Limit-Gigawords']).toBe(Math.floor(left / 2 ** 32));
    expect(d.reply['Mikrotik-Total-Limit']).toBe(left % 2 ** 32);
  });

  it('after the cap: reduced speed when the package has one, else the pay page', () => {
    const capped = { speedMbps: 10, serviceProfile: null, deviceLimit: 1, dataCapMb: 100 };
    const fup = decide(base({ plan: { ...capped, fupMbps: 1 }, usedBytes: 100 * MB }));
    expect(fup).toMatchObject({ result: 'accept', reason: 'fup' });
    expect(fup.result === 'accept' && fup.reply['Mikrotik-Rate-Limit']).toBe('1M/1M');
    expect(fup.result === 'accept' && fup.reply['Mikrotik-Total-Limit']).toBeUndefined();
    expect(decide(base({ plan: capped, usedBytes: 101 * MB }))).toMatchObject({ result: 'walled', reason: 'data_cap' });
  });

  it('night bundles work only inside their window and end with it (tenant timezone)', () => {
    const night = { speedMbps: 10, serviceProfile: null, deviceLimit: 1, timeWindow: { start: '22:00', end: '06:00' } };
    // 12:00Z = 15:00 Nairobi → outside
    expect(decide(base({ plan: night, timezone: 'Africa/Nairobi' }))).toMatchObject({ result: 'walled', reason: 'outside_window' });
    // 20:30Z = 23:30 Nairobi → inside, 6h30 left (but the paid time left is 5h from `now`, so use a later expiry)
    const late = new Date('2026-12-16T20:30:00Z');
    const d = decide(base({ plan: night, timezone: 'Africa/Nairobi', now: late, subscription: { status: 'active', expiresAt: new Date(late.getTime() + 48 * 3_600_000) } }));
    expect(d.result === 'accept' && d.reply['Session-Timeout']).toBe(6.5 * 3600);
  });

  it('anti-tethering packages put the client in the no-tether address list', () => {
    const d = decide(base({ plan: { ...base().plan!, antiTethering: true } }));
    expect(d.result === 'accept' && d.reply['Mikrotik-Address-List']).toBe('np-no-tether');
    const off = decide(base());
    expect(off.result === 'accept' && off.reply['Mikrotik-Address-List']).toBeUndefined();
  });

  it('hands a PPPoE static IP out only while service is live', () => {
    const acct = { ...base().account!, framedIp: '10.20.0.50' };
    const live = decide(base({ account: acct }));
    expect(live.result === 'accept' && live.reply['Framed-IP-Address']).toBe('10.20.0.50');
    const lapsed = decide(base({ account: acct, subscription: { status: 'expired', expiresAt: new Date(Date.now() - 1000) } }));
    expect(lapsed.result === 'walled' && lapsed.reply['Framed-IP-Address']).toBeUndefined();
  });
});
