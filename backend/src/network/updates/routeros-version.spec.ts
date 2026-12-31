import { changelogSecurity, compareVersions, inWindow, parseNewest, parseVersion, sameVersion, updateStatus, checkSafeVersions, knownExploitable } from './routeros-version';

describe('RouterOS versions', () => {
  it('parses heartbeat and release forms', () => {
    expect(parseVersion('7.16.2 (stable)')).toMatchObject({ major: 7, minor: 16, patch: 2 });
    expect(parseVersion('7.16')).toMatchObject({ patch: 0 });
    expect(parseVersion('7.17rc2')).toMatchObject({ minor: 17, pre: 2002 });
    expect(parseVersion('garbage')).toBeNull();
  });

  it('orders versions, pre-releases before finals', () => {
    expect(compareVersions('7.25.3', '7.25.10')).toBeLessThan(0);
    expect(compareVersions('7.17rc2', '7.17')).toBeLessThan(0);
    expect(compareVersions('7.17beta4', '7.17rc1')).toBeLessThan(0);
    expect(compareVersions('7.16 (stable)', '7.16.0')).toBe(0);
    expect(sameVersion('7.25.3 (stable)', '7.25.3')).toBe(true);
    expect(sameVersion(null, '7.25.3')).toBe(false);
  });

  it("reads MikroTik's newest-version file", () => {
    expect(parseNewest('7.25.3 1796645366\n')).toEqual({ version: '7.25.3', releasedAt: new Date(1796645366 * 1000) });
    expect(parseNewest('<html>')).toBeNull();
  });

  it('spots security fixes and CVEs in a changelog', () => {
    expect(changelogSecurity('*) system - improve security measures (includes CVE-2026-99362, cve-2026-99744);')).toEqual({ security: true, cves: ['CVE-2026-99362', 'CVE-2026-99744'] });
    expect(changelogSecurity('*) bgp - fix filters;')).toEqual({ security: false, cves: [] });
  });

  it('works out each router’s update status', () => {
    const stable = [
      { version: '7.25.1', security: false },
      { version: '7.25.2', security: true },
      { version: '7.25.3', security: false },
    ];
    expect(updateStatus('7.25.3 (stable)', stable)).toEqual({ status: 'up_to_date', latest: '7.25.3' });
    expect(updateStatus('7.25.2', stable)).toEqual({ status: 'update_available', latest: '7.25.3' });
    expect(updateStatus('7.24.8', stable)).toEqual({ status: 'security_update', latest: '7.25.3' });
    expect(updateStatus('6.49.10', stable)).toEqual({ status: 'unsupported', latest: null });
    expect(updateStatus(null, stable)).toEqual({ status: 'unknown', latest: null });
  });

  it('flags versions that attackers are known to break into, whatever the changelog says', () => {
    for (const v of ['7.16.2', '7.22.9', '7.23.8', '7.24', '7.24.5', '7.25', '6.49.22']) expect([v, knownExploitable(v)]).toEqual([v, true]);
    for (const v of ['7.24.6', '7.25.1', '7.26', '8.0', '6.49.23', null]) expect([v, knownExploitable(v)]).toEqual([v, false]);
    expect(updateStatus('7.24.2', [{ version: '7.24.3', security: false }]).status).toBe('security_update');
  });

  it('never calls a version with known holes up to date', () => {
    expect(updateStatus('7.24.5', [])).toEqual({ status: 'security_update', latest: null });
  });

  it('uses a list set by the platform', () => {
    const safe = ['6.49.24', '7.23.9', '7.25.3'];
    for (const v of ['6.49.23', '7.23.8', '7.24.8', '7.25.2']) expect([v, knownExploitable(v, safe)]).toEqual([v, true]);
    for (const v of ['6.49.24', '7.23.9', '7.25.3', '7.26.1']) expect([v, knownExploitable(v, safe)]).toEqual([v, false]);
    expect(updateStatus('7.25.2', [{ version: '7.25.3', security: false }], safe).status).toBe('security_update');
  });

  it('checks a list before it is used', () => {
    expect(checkSafeVersions(['7.25.4', '6.49.24', '7.24.10', '7.23.9'])).toEqual({ ok: true, versions: ['6.49.24', '7.23.9', '7.24.10', '7.25.4'] });
    for (const bad of [null, {}, [], ['6.49.24'], ['7.25.1rc1'], [7.25], ['7.25.1', '7.25.2'], ['7.24.5', '7.25.1'], ['7.24.6'], Array(21).fill('7.25.1')]) expect(checkSafeVersions(bad).ok).toBe(false);
  });

  it('checks the maintenance window in local time, across midnight too', () => {
    const at = (iso: string) => new Date(iso);
    // 02:30 in Nairobi = 23:30 UTC the day before.
    expect(inWindow(at('2026-12-16T23:30:00Z'), 'Africa/Nairobi', '02:00', '04:00')).toBe(true);
    expect(inWindow(at('2026-12-17T02:30:00Z'), 'Africa/Nairobi', '02:00', '04:00')).toBe(false);
    expect(inWindow(at('2026-12-17T20:30:00Z'), 'Africa/Nairobi', '23:00', '01:00')).toBe(true);
    expect(inWindow(at('2026-12-17T20:30:00Z'), 'Africa/Nairobi', '00:00', '00:00')).toBe(true);
  });
});
