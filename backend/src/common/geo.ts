/**
 * Geohash cells for grouping customers by area without PostGIS. A cell of precision 7 is about
 * 150 m × 150 m (the stored value, roughly a street); its first 6 characters are ~1.2 km × 0.6 km
 * (a neighbourhood: what outage grouping uses); 5 characters ~5 km. A prefix match on the stored
 * hash therefore finds everyone in a bigger cell with a plain btree index.
 */
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

export const GEOHASH_STORED_PRECISION = 7;
export const GEOHASH_AREA_PRECISION = 6;

export function geohash(lat: number, lng: number, precision = GEOHASH_STORED_PRECISION): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new RangeError('Coordinates out of range');
  }
  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let out = '';
  let bit = 0;
  let ch = 0;
  let even = true;
  while (out.length < precision) {
    if (even) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) {
        ch = (ch << 1) | 1;
        lngMin = mid;
      } else {
        ch <<= 1;
        lngMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) {
        ch = (ch << 1) | 1;
        latMin = mid;
      } else {
        ch <<= 1;
        latMax = mid;
      }
    }
    even = !even;
    if (++bit === 5) {
      out += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return out;
}

/** Centre of a geohash cell (for drawing an area on the map). */
export function geohashCentre(hash: string): { lat: number; lng: number } {
  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let even = true;
  for (const c of hash) {
    const v = BASE32.indexOf(c);
    if (v < 0) throw new RangeError('Not a geohash');
    for (let b = 4; b >= 0; b--) {
      const on = (v >> b) & 1;
      if (even) {
        const mid = (lngMin + lngMax) / 2;
        if (on) lngMin = mid;
        else lngMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (on) latMin = mid;
        else latMax = mid;
      }
      even = !even;
    }
  }
  return { lat: (latMin + latMax) / 2, lng: (lngMin + lngMax) / 2 };
}

/** Kenya-sized sanity check is left to callers; this only rejects the "null island" 0,0 that broken GPS sends. */
export function plausiblePoint(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001);
}
