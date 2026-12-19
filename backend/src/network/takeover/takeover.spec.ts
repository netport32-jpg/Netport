import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCutoverPlan } from './cutover-plan';
import { buildDiscoveryReport, pppPasswords } from './discovery-report';
import { parseExport, rateLimitMbps, tokenize } from './routeros-export';

/** A router running a typical RADIUS-based third-party biller, plus local PPP secrets. */
const FIXTURE = readFileSync(join(__dirname, '../../../test/fixtures/routeros-thirdparty.rsc'), 'utf8');

describe('RouterOS export parser', () => {
  it('tokenizes quotes, escapes and find selectors', () => {
    expect(tokenize(String.raw`set [ find default-name="ether 1" ] comment="a \"b\" \_c"`)).toEqual(['set', '[ find default-name="ether 1" ]', 'comment=a "b"  c']);
    expect(tokenize(String.raw`add name=x password=Pa\$\$w0rd`)).toEqual(['add', 'name=x', 'password=Pa$$w0rd']);
    expect(tokenize(String.raw`add note="caf\C3\A9"`)[1]).toBe('note=caf\xC3\xA9');
  });

  it('parses paths, commands, header and wrapped lines', () => {
    const p = parseExport('# by RouterOS 7.15\n/ip pool\nadd name=a \\\n    ranges=1.1.1.1-1.1.1.9\n/system identity set name=X\n');
    expect(p.header.version).toBe('7.15');
    expect(p.items).toEqual([
      expect.objectContaining({ path: '/ip pool', command: 'add', props: { name: 'a', ranges: '1.1.1.1-1.1.1.9' } }),
      expect.objectContaining({ path: '/system identity', command: 'set', props: { name: 'X' } }),
    ]);
  });

  it('reads plan speed from rate limits', () => {
    expect(rateLimitMbps('10M/10M')).toBe(10);
    expect(rateLimitMbps('2M/5M 4M/8M 1M/2M 30/30')).toBe(5);
    expect(rateLimitMbps('512k/1536k')).toBe(2);
    expect(rateLimitMbps('1G/1G')).toBe(1000);
    expect(rateLimitMbps('garbage')).toBeNull();
    expect(rateLimitMbps(undefined)).toBeNull();
  });
});

describe('Discovery report', () => {
  const report = buildDiscoveryReport(FIXTURE, ['hub.test.invalid', '10.64.0.1', 'api.netport.test']);

  it('identifies the router', () => {
    expect(report.router).toEqual({ identity: 'KasaraniCore', version: '7.16.1', model: 'C52iG-5HaxD2HaxD', serial: 'HFA0912345' });
  });

  it('finds every component of the other billing system, and none of ours', () => {
    const kinds = report.foreign.map((f) => `${f.kind}:${f.detail}`);
    expect(kinds).toEqual(expect.arrayContaining([
      'radius:41.90.1.2',
      'vpn:ovpn-out1 → vpn.otherbilling.co.ke',
      'scheduler:billing-sync → api.otherbilling.co.ke',
      'walled_garden:*.otherbilling.co.ke',
      'hotspot_portal:hsprof1 uses flash/otherbilling',
      'router_user:billing (full, from 41.90.1.0/24)',
    ]));
    expect(kinds.join()).not.toMatch(/10\.64\.0\.1|hub\.test\.invalid|backup|noc/);
    expect(report.usesRadius).toEqual({ ppp: true, hotspot: true });
    expect(report.netportItems).toBe(4);
  });

  it('lists PPP users with phone and name guesses, but never passwords', () => {
    expect(report.pppUsers).toEqual([
      expect.objectContaining({ username: 'john', profile: '10Mbps', phoneGuess: '254712345678', nameGuess: 'John Kamau', disabled: false }),
      expect.objectContaining({ username: 'mary', profile: 'Home5', phoneGuess: '254722000111', nameGuess: 'Block B call' }),
      expect.objectContaining({ username: 'olduser', disabled: true, phoneGuess: null, nameGuess: null }),
    ]);
    expect(JSON.stringify(report)).not.toMatch(/Pa\$\$w0rd|sp ace|s3cr3t/);
  });

  it('maps profiles to speeds with user counts, and summarises the network', () => {
    expect(report.profiles).toEqual([
      { name: '10Mbps', rateLimit: '10M/10M', speedMbps: 10, users: 1 },
      { name: 'Home5', rateLimit: '2M/5M 4M/8M 1M/2M 30/30', speedMbps: 5, users: 2 },
    ]);
    expect(report.network.pppoeServers).toEqual([{ service: 'isp', interface: 'bridge-lan' }]);
    expect(report.network.pools).toEqual([
      { name: 'pppoe-pool', ranges: '10.10.0.2-10.10.255.254' },
      { name: 'caf\u00e9-pool', ranges: '10.99.0.2-10.99.0.9' },
    ]);
    expect(report.hotspotUsers).toBe(1);
  });

  it('extracts passwords only through the import path, unescaped exactly', () => {
    const pw = pppPasswords(FIXTURE);
    expect(pw.get('john')).toBe('Pa$$w0rd');
    expect(pw.get('mary')).toBe('sp ace"q');
  });
});

describe('Cutover plan', () => {
  const plan = buildCutoverPlan(buildDiscoveryReport(FIXTURE, ['hub.test.invalid', '10.64.0.1']));

  it('disables (never removes) each foreign component, with an exact rollback', () => {
    expect(plan.script).toContain('/radius disable [find where address="41.90.1.2"]');
    expect(plan.script).toContain('/interface ovpn-client disable [find where name="ovpn-out1"]');
    expect(plan.script).toContain('/system scheduler disable [find where name="billing-sync"]');
    expect(plan.script).toContain('/ip hotspot walled-garden disable [find where dst-host="*.otherbilling.co.ke"]');
    expect(plan.script).toContain('/user disable [find where name="billing"]');
    expect(plan.script).not.toMatch(/\bremove\b/);
    expect(plan.script).not.toMatch(/10\.64\.0\.1|np-wg|backup/);
    const disables = plan.script.split('\n').filter((l) => l.includes(' disable ')).length;
    const enables = plan.rollback.split('\n').filter((l) => l.includes(' enable ')).length;
    expect(disables).toBe(5);
    expect(enables).toBe(disables);
    expect(plan.steps.find((s) => s.kind === 'hotspot_portal')?.manual).toMatch(/captive portal/);
  });

  it('escapes hostile names from the router', () => {
    const evil = buildCutoverPlan({
      ...buildDiscoveryReport(FIXTURE, []),
      foreign: [{ kind: 'scheduler', label: 'x', detail: 'a"; /system reset-configuration; $x → evil.example', path: '/system scheduler' }],
    });
    expect(evil.script).toContain('name="a\\"; /system reset-configuration; \\$x"');
  });
});
