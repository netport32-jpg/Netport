import { RELEASES, isNew, releasesFor } from './releases';

describe('release notes', () => {
  it('have unique ids and valid dates with a time zone', () => {
    expect(new Set(RELEASES.map((r) => r.id)).size).toBe(RELEASES.length);
    for (const r of RELEASES) {
      expect(Number.isNaN(Date.parse(r.date))).toBe(false);
      expect(r.date).toMatch(/T\d{2}:\d{2}.*([+-]\d{2}:\d{2}|Z)$/);
      expect(r.items.length).toBeGreaterThan(0);
    }
  });
  it('link only inside the console', () => {
    for (const r of RELEASES) for (const i of r.items) if (i.link) expect(i.link).toMatch(r.audience === 'isp' ? /^\/admin(\/|$|\?)/ : /^\/platform/);
  });
  it('lists newest first and marks notes newer than the last look', () => {
    const isp = releasesFor('isp');
    expect(Date.parse(isp[0].date)).toBeGreaterThanOrEqual(Date.parse(isp[1].date));
    expect(isNew(isp[0], new Date(Date.parse(isp[0].date) - 1))).toBe(true);
    expect(isNew(isp[0], new Date(Date.parse(isp[0].date) + 1))).toBe(false);
  });
});
