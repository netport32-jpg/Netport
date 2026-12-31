import { checkNetworkConfig, defaultNetworkConfig, nasNetworkConfigSchema, parseCidr, poolOf } from './network-config';
import { generateGraceList } from './grace';
import { generateKeyChangeScript, generateOnboardingScript, generateRemovalScript, ros, SCRIPT_VERSION, type ScriptInput } from './script-generator';

const base = (over: Partial<ScriptInput['nas']> = {}): ScriptInput => ({
  nas: { id: '11111111-1111-4111-8111-111111111111', name: 'Kasarani POP', role: 'both', mode: 'radius', config: defaultNetworkConfig('both'), ...over },
  tunnel: { ip: '10.64.0.12', cidr: '10.64.0.0/16' },
  hubs: [
    { name: 'nbo-1', host: 'hub1.example.net', port: 51820, publicKey: 'HUB1PUBKEYbase64xxxxxxxxxxxxxxxxxxxxxxxxxx=', tunnelIp: '10.64.0.1' },
    { name: 'nbo-2', host: 'hub2.example.net', port: 51820, publicKey: 'HUB2PUBKEYbase64xxxxxxxxxxxxxxxxxxxxxxxxxx=', tunnelIp: '10.64.0.2' },
  ],
  apiUser: { username: 'np-api', password: 'Pw"with$special?chars\\' },
  radiusSecret: 'radius-secret-0123456789',
  onboardingToken: 'onb_tok',
  agentToken: 'agent_tok',
  apiBase: 'https://api.example.com',
  portalBase: 'https://pay.example.com',
});

describe('ros() string escaping', () => {
  it('escapes quotes, $, ?, backslashes and newlines so values cannot break out of the literal', () => {
    expect(ros('a"b$c?d\\e\nf')).toBe('"a\\"b\\$c\\?d\\\\e\\nf"');
  });
});

describe('generateOnboardingScript', () => {
  it('matches the reviewed snapshot (any change to router config shows up in code review)', () => {
    expect(generateOnboardingScript(base())).toMatchSnapshot();
  });

  it('refuses RouterOS v6 up front instead of half-configuring the router', () => {
    expect(generateOnboardingScript(base())).toMatch(/< 7\) do=\{ :error "NetPort needs RouterOS v7/);
  });

  it('tags everything it creates and never recreates the WireGuard interface', () => {
    const s = generateOnboardingScript(base());
    expect(s).toContain(`comment="np:wg:v${SCRIPT_VERSION}"`);
    expect(s).toMatch(/:if \(\[:len \[\/interface wireguard find where name="np-wg"\]\] = 0\) do=/);
    expect(s).not.toMatch(/\/interface wireguard remove/);
    // Unnamed rules are replaced by tag, so a re-run cannot duplicate them.
    expect(s).toContain('/ip firewall nat remove [find where comment~"^np:expired:"]');
  });

  it('escapes secrets embedded in the script', () => {
    const s = generateOnboardingScript(base());
    expect(s).toContain('password="Pw\\"with\\$special\\?chars\\\\"');
    expect(s).not.toContain('Pw"with$special');
  });

  it('only configures the services the router runs', () => {
    const pppoe = generateOnboardingScript(base({ role: 'pppoe', config: defaultNetworkConfig('pppoe') }));
    expect(pppoe).toContain('/interface pppoe-server server');
    expect(pppoe).not.toContain('/ip hotspot profile');
    expect(pppoe).toContain('service="ppp"');

    const hotspot = generateOnboardingScript(base({ role: 'hotspot', config: defaultNetworkConfig('hotspot') }));
    expect(hotspot).toContain('/ip hotspot profile');
    expect(hotspot).not.toContain('pppoe-server');
    expect(hotspot).toContain('login-by="mac,cookie,http-chap,http-pap"');
  });

  it('API mode skips RADIUS entirely', () => {
    const s = generateOnboardingScript(base({ mode: 'api' }));
    expect(s).not.toContain('/radius add');
    expect(s).toContain('/ppp aaa set use-radius=no');
  });

  it('restricts the management user to the hub tunnel addresses', () => {
    expect(generateOnboardingScript(base())).toContain('address="10.64.0.1/32,10.64.0.2/32"');
  });
});

describe('survival mode', () => {
  it('is set up on RADIUS routers only, for the services they run', () => {
    expect(generateOnboardingScript(base({ mode: 'api' }))).not.toContain('np-survival');
    const pppoe = generateOnboardingScript(base({ role: 'pppoe', config: defaultNetworkConfig('pppoe') }));
    expect(pppoe).toContain('np-survival');
    expect(pppoe).toContain(':foreach h in={10.64.0.1;10.64.0.2}');
    expect(pppoe).not.toContain('/ip hotspot user');
  });

  it('writes one tagged line per customer, with every value escaped', () => {
    const s = generateGraceList(
      [
        { kind: 'pppoe', name: 'jane', password: 'a"; /system reset-configuration; "$x', rateLimit: '10M/10M', framedIp: '10.20.0.9' },
        { kind: 'pppoe', name: 'joe', password: 'pw', rateLimit: '10M/10M' },
        { kind: 'hotspot', name: 'AA:BB:CC:DD:EE:FF', password: 'AA:BB:CC:DD:EE:FF', rateLimit: '5M/5M' },
      ],
      defaultNetworkConfig('both'),
      new Date('2026-12-17T00:00:00Z'),
    );
    const lines = s.trim().split('\n').slice(1);
    expect(lines).toHaveLength(5); // 2 profiles + 3 people
    expect(lines.every((l) => l.startsWith(':do { ') && l.endsWith(`comment="np:grace:v${SCRIPT_VERSION}" } on-error={}`))).toBe(true);
    expect(s).toContain('password="a\\"; /system reset-configuration; \\"\\$x"');
    expect(s).toContain('remote-address="10.20.0.9"');
    expect(s.match(/ppp profile add/g)).toHaveLength(1);
  });
});

describe('generateRemovalScript', () => {
  it('only removes NetPort-tagged objects', () => {
    const s = generateRemovalScript();
    const removals = s.split('\n').filter((l) => l.includes(' remove ') && !l.includes('/file remove [find where name="flash/np-'));
    expect(removals.every((l) => l.includes('comment~"^np:"'))).toBe(true);
    // The saved customer list holds passwords: it must go too.
    expect(s).toContain('/file remove [find where name="flash/np-grace.rsc"]');
  });
});

const keyChange = (radiusSecret: string | null = 'new-secret') =>
  generateKeyChangeScript({ name: 'Kasarani POP', tunnel: { ip: '10.64.0.99', cidr: '10.64.0.0/16' }, hubs: base().hubs, radiusSecret, onboardingToken: 'onb_tok', agentToken: 'next_agent', apiBase: 'https://api.example.com' });

describe('new keys', () => {
  it('a router whose key was refused drops it before it makes a new one; others keep theirs', () => {
    const s = generateOnboardingScript({ ...base(), newKey: true });
    const at = (text: string) => s.indexOf(text);
    expect(at('/interface wireguard remove [find where comment~"^np:wg:"]')).toBeGreaterThan(-1);
    expect(at('/interface wireguard remove [find where comment~"^np:wg:"]')).toBeLessThan(at('/interface wireguard add name="np-wg"'));
    expect(generateOnboardingScript({ ...base(), newKey: false })).toBe(generateOnboardingScript(base()));
  });

  it('moves the router, and puts every setting back when no hub answers', () => {
    const s = keyChange();
    const [move, rest] = s.split(':if ($npUp = 0) do={\n');
    const [back, done] = rest.split('\n}\n');
    for (const what of ['/interface wireguard peers set', '/ip address set', '/ip firewall filter set', '/radius set']) {
      expect(move).toContain(what);
      expect(back).toContain(what);
    }
    expect(back).toContain('address=$npOldAddr interface="np-wg"');
    expect(back).toContain('src-address=$npOldSrc secret=$npOldSecret');
    // The old interface goes only after a hub answered on the new one.
    expect(move + back).not.toContain('/interface wireguard remove [find where name="np-wg"]');
    expect(done).toContain('/interface wireguard remove [find where name="np-wg"]');
    expect(s).not.toContain('/ppp');
    expect(s).toMatchSnapshot();
  });

  it('leaves RADIUS alone on a router that does not use it', () => {
    expect(keyChange(null)).not.toContain('/radius');
  });
});

/**
 * What a script leaves on a router: objects (menu), single settings (menu + property) and files.
 * Read from the script text itself, so anything added to the setup later must be undone too.
 */
function additions(script: string) {
  const menus = new Set<string>();
  const settings = new Map<string, Set<string>>();
  const files = new Set<string>();
  // Stored scripts are text inside a value: unescape them so what they do counts as well.
  const text = `${script}\n${script.replace(/\\n/g, '\n').replace(/\\(["$?\\])/g, '$1')}`;
  for (const [, menu] of text.matchAll(/(\/[a-z][a-z -]*?) add /g)) menus.add(menu);
  for (const [, menu, rest] of text.matchAll(/(\/[a-z][a-z -]*?) set (?!\[find|\$)([^}\n]*)/g)) {
    for (const [, key] of rest.matchAll(/([a-z-]+)=/g)) settings.set(menu, (settings.get(menu) ?? new Set()).add(key));
  }
  for (const [, file] of text.matchAll(/dst-path="([^"\\]+)"/g)) files.add(file);
  return { menus, settings, files };
}

/** Left on purpose, each with its reason. */
const LEFT_IN_PLACE = new Map([
  // Which built-in certificates the router trusts; the factory value differs per RouterOS version and we never read the old one.
  ['/certificate settings', 'builtin-trust-store'],
]);

describe('removal undoes everything the setup adds', () => {
  const removal = generateRemovalScript();
  const undone = additions(removal);
  const scripts: [string, string][] = [];
  for (const role of ['pppoe', 'hotspot', 'both'] as const)
    for (const mode of ['radius', 'api'] as const) scripts.push([`${role}, ${mode}`, generateOnboardingScript(base({ role, mode, config: defaultNetworkConfig(role) }))]);
  scripts.push([
    'saved customer list',
    generateGraceList([{ kind: 'pppoe', name: 'a', password: 'b', rateLimit: '1M/1M' }, { kind: 'hotspot', name: 'c', password: 'd', rateLimit: '1M/1M' }], defaultNetworkConfig('both'), new Date()),
  ]);

  scripts.push(['new keys', keyChange()]);

  it.each(scripts)('%s', (_name, script) => {
    const added = additions(script);
    expect(added.menus.size).toBeGreaterThan(0);
    const left = [
      ...[...added.menus].filter((m) => !removal.includes(`${m} remove [find where comment~"^np:"]`)),
      ...[...added.settings].flatMap(([menu, keys]) => [...keys].filter((k) => !undone.settings.get(menu)?.has(k) && LEFT_IN_PLACE.get(menu) !== k).map((k) => `${menu} ${k}`)),
      ...[...added.files].filter((f) => !removal.includes(`/file remove [find where name="${f}"]`)),
    ];
    expect(left).toEqual([]);
  });

  it('closes the web proxy before the rule that guards it goes', () => {
    const off = removal.indexOf('/ip proxy set enabled=no');
    expect(off).toBeGreaterThan(-1);
    expect(off).toBeLessThan(removal.indexOf('/ip firewall filter remove'));
    expect(removal).not.toContain('port=8099');
  });
});

describe('network config checks', () => {
  it('derives gateway and pool from a CIDR', () => {
    expect(poolOf(parseCidr('10.50.0.0/22')!)).toEqual({ gateway: '10.50.0.1', first: '10.50.0.2', last: '10.50.3.254', usable: 1021 });
  });

  it('accepts the defaults for every role', () => {
    for (const role of ['pppoe', 'hotspot', 'both'] as const) {
      expect(checkNetworkConfig(defaultNetworkConfig(role), { role }).filter((i) => i.level === 'error')).toEqual([]);
    }
  });

  it('flags overlapping pools, shared bridges, public ranges, WAN misuse and reserved overlaps', () => {
    const cfg = nasNetworkConfigSchema.parse({
      pppoe: { interface: 'bridge-lan', poolCidr: '10.20.0.0/16' },
      hotspot: { interface: 'bridge-lan', poolCidr: '10.20.4.0/22' },
    });
    const errors = checkNetworkConfig(cfg, { role: 'both', reserved: [{ label: 'NetPort tunnel', cidr: '10.20.0.0/24' }] })
      .filter((i) => i.level === 'error')
      .map((i) => i.message);
    expect(errors).toEqual(
      expect.arrayContaining([expect.stringMatching(/pools overlap/), expect.stringMatching(/different interfaces/), expect.stringMatching(/overlaps NetPort tunnel/)]),
    );
    const pub = nasNetworkConfigSchema.parse({ pppoe: { interface: 'ether1', poolCidr: '41.90.0.0/24' } });
    const msgs = checkNetworkConfig(pub, { role: 'pppoe' }).map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining([expect.stringMatching(/private range/), expect.stringMatching(/internet port ether1/)]));
  });

  it('warns when a pool is too small for the expected subscribers', () => {
    const cfg = nasNetworkConfigSchema.parse({ hotspot: { poolCidr: '10.50.0.0/24' } });
    expect(checkNetworkConfig(cfg, { role: 'hotspot', expectedSubscribers: 500 }).some((i) => i.level === 'warning' && /plan for at least 600/.test(i.message))).toBe(true);
  });

  it('rejects malformed values at the schema boundary', () => {
    expect(nasNetworkConfigSchema.safeParse({ wanInterface: 'ether1; /system reset' }).success).toBe(false);
    expect(nasNetworkConfigSchema.safeParse({ pppoe: { poolCidr: '10.0.0.0/33' } }).success).toBe(false);
    expect(nasNetworkConfigSchema.safeParse({ hotspot: { dnsName: 'Bad Name!' } }).success).toBe(false);
  });
});
