import { geohash, geohashCentre, plausiblePoint } from './geo';

describe('geohash', () => {
  it('matches the reference value for a known point', () => {
    // Reference: geohash.org encodes 57.64911, 10.40744 as u4pruydqqvj.
    expect(geohash(57.64911, 10.40744, 11)).toBe('u4pruydqqvj');
  });

  it('nearby homes share the area prefix', () => {
    const a = geohash(-1.28638, 36.81723); // Nairobi CBD
    const b = geohash(-1.28700, 36.81790); // ~100 m away
    expect(a.slice(0, 6)).toBe(b.slice(0, 6));
    expect(a).toHaveLength(7);
  });

  it('decodes to the cell centre', () => {
    const h = geohash(-1.28638, 36.81723, 9);
    const c = geohashCentre(h);
    expect(Math.abs(c.lat - -1.28638)).toBeLessThan(0.0001);
    expect(Math.abs(c.lng - 36.81723)).toBeLessThan(0.0001);
  });

  it('rejects out-of-range input', () => {
    expect(() => geohash(91, 0)).toThrow(RangeError);
    expect(() => geohashCentre('ail')).toThrow(RangeError);
  });

  it('flags null island as implausible', () => {
    expect(plausiblePoint(0, 0)).toBe(false);
    expect(plausiblePoint(-1.28, 36.8)).toBe(true);
  });
});
