import { coerceCustom, guessColumns, mappingSchema, parseDate, parseMoney, parsePhone, parseServiceType, parseTags, parseUsername, type CustomFieldDef } from './import-fields';

const TZ = 'Africa/Nairobi';
const iso = (r: ReturnType<typeof parseDate>) => (r.ok ? r.value.toISOString() : r.message);

describe('import transforms', () => {
  it('reads Kenyan phones however Excel mangled them', () => {
    for (const raw of ['0712345678', '712345678', '254712345678', '+254 712 345 678', '254712345678.0', '0712-345-678']) {
      expect(parsePhone(raw)).toEqual({ ok: true, value: '254712345678' });
    }
    expect(parsePhone('0110123456')).toEqual({ ok: true, value: '254110123456' });
    expect(parsePhone('12345').ok).toBe(false);
  });

  it('reads money with currency, commas, brackets and signs', () => {
    expect(parseMoney('KES 1,500.00')).toEqual({ ok: true, value: 1500 });
    expect(parseMoney('Ksh. 200')).toEqual({ ok: true, value: 200 });
    expect(parseMoney('1 250')).toEqual({ ok: true, value: 1250 });
    expect(parseMoney('(300)')).toEqual({ ok: true, value: -300 });
    expect(parseMoney('-45.50')).toEqual({ ok: true, value: -46 });
    expect(parseMoney('abc').ok).toBe(false);
    expect(parseMoney('1.234.5').ok).toBe(false);
  });

  it('reads day-first dates in the ISP timezone, expiries to the end of the day', () => {
    expect(iso(parseDate('31/12/2026', 'dmy', TZ))).toBe('2026-12-30T21:00:00.000Z');
    expect(iso(parseDate('31/12/2026', 'dmy', TZ, { endOfDay: true }))).toBe('2026-12-31T20:59:59.000Z');
    expect(iso(parseDate('12/31/2026', 'mdy', TZ))).toBe('2026-12-30T21:00:00.000Z');
    expect(iso(parseDate('2026-12-31 14:05', 'dmy', TZ))).toBe('2026-12-31T11:05:00.000Z');
    expect(iso(parseDate('31-12-26 2:05 pm', 'dmy', TZ))).toBe('2026-12-31T11:05:00.000Z');
    expect(iso(parseDate('2026-12-31T10:00:00Z', 'dmy', TZ))).toBe('2026-12-31T10:00:00.000Z');
  });

  it('reads Excel serial dates and rejects impossible ones', () => {
    expect(iso(parseDate('46387', 'dmy', TZ))).toBe('2026-12-30T21:00:00.000Z');
    expect(parseDate('31/02/2026', 'dmy', TZ).ok).toBe(false);
    expect(parseDate('13/13/2026', 'dmy', TZ).ok).toBe(false);
    expect(parseDate('yesterday', 'dmy', TZ).ok).toBe(false);
  });

  it('splits tags, usernames and service types', () => {
    expect(parseTags('VIP; Estate A, vip |  corporate/biz')).toEqual(['vip', 'estate a', 'corporate-biz']);
    expect(parseUsername('jane.doe@fibre').ok).toBe(true);
    expect(parseUsername('jane doe').ok).toBe(false);
    expect(parseServiceType('PPPoE')).toEqual({ ok: true, value: 'pppoe' });
    expect(parseServiceType('Wi-Fi')).toEqual({ ok: true, value: 'hotspot' });
    expect(parseServiceType('dialup').ok).toBe(false);
  });
});

describe('custom fields', () => {
  const def = (over: Partial<CustomFieldDef>): CustomFieldDef => ({ key: 'k', label: 'Building', type: 'text', options: [], required: false, ...over });
  it('coerces each type', () => {
    expect(coerceCustom(def({ type: 'number' }), '1,200')).toEqual({ ok: true, value: 1200 });
    expect(coerceCustom(def({ type: 'boolean' }), 'Ndio')).toEqual({ ok: true, value: true });
    expect(coerceCustom(def({ type: 'select', options: ['Block A', 'Block B'] }), 'block b')).toEqual({ ok: true, value: 'Block B' });
    expect(coerceCustom(def({ type: 'select', options: ['Block A'] }), 'C').ok).toBe(false);
    expect(coerceCustom(def({ type: 'date' }), '05/01/2027')).toEqual({ ok: true, value: '2027-01-05' });
    expect(coerceCustom(def({ type: 'date' }), '2027-01-05')).toEqual({ ok: true, value: '2027-01-05' });
  });
  it('enforces required, allows empty optional', () => {
    expect(coerceCustom(def({ required: true }), ' ').ok).toBe(false);
    expect(coerceCustom(def({}), '')).toEqual({ ok: true, value: null });
  });
});

describe('mapping', () => {
  it('guesses columns from common header names, each header once', () => {
    const guess = guessColumns('customers', ['Client Name', 'Mobile No.', 'PPPoE Username', 'Password', 'Expiry Date', 'Package', 'Building'], [{ key: 'building', label: 'Building' }]);
    expect(guess).toEqual({ fullName: 'Client Name', phone: 'Mobile No.', username: 'PPPoE Username', password: 'Password', expiresAt: 'Expiry Date', plan: 'Package', 'custom.building': 'Building' });
    expect(guessColumns('customers', ['Phone Number']).phone).toBe('Phone Number');
  });
  it('defaults the options', () => {
    expect(mappingSchema.parse({})).toEqual({ columns: {}, dateFormat: 'dmy', balanceMeaning: 'credit', defaultServiceType: 'pppoe', planMap: {} });
  });
});
