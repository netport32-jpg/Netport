import { inQuietHours, quietHoursEnd } from './quiet-hours';

const nairobi = (t: string) => new Date(`2027-01-10T${t}:00+03:00`);
const NIGHT = { from: 20, to: 7 };
const TZ = 'Africa/Nairobi';

describe('quiet hours', () => {
  it('starts on the hour, runs over midnight and ends on the hour', () => {
    const quiet = (t: string) => inQuietHours(nairobi(t), TZ, NIGHT);
    expect(['19:59', '20:00', '23:59', '00:00', '06:59', '07:00'].map(quiet)).toEqual([false, true, true, true, true, false]);
  });

  it('can lie within one day, or be nothing at all', () => {
    expect(['12:59', '13:00', '14:59', '15:00'].map((t) => inQuietHours(nairobi(t), TZ, { from: 13, to: 15 }))).toEqual([false, true, true, false]);
    expect(inQuietHours(nairobi('02:00'), TZ, { from: 5, to: 5 })).toBe(false);
    expect(inQuietHours(nairobi('00:30'), TZ, { from: 20, to: 0 })).toBe(false);
  });

  it('says when they end, on the same or the next day, and uses the clock of the ISP', () => {
    expect(quietHoursEnd(nairobi('22:10'), TZ, NIGHT)).toEqual(new Date('2027-01-11T07:00:00+03:00'));
    expect(quietHoursEnd(nairobi('00:00'), TZ, NIGHT)).toEqual(nairobi('07:00'));
    expect(quietHoursEnd(nairobi('12:00'), TZ, NIGHT)).toBeNull();
    // 20:30 in Nairobi is 18:30 in Lagos.
    expect(inQuietHours(nairobi('20:30'), 'Africa/Lagos', NIGHT)).toBe(false);
  });
});
