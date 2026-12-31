import { parseCidr, poolOf, type NasNetworkConfig } from './network-config';
import type { NasMode, NasRole } from '../database/schema';

/**
 * Generates the RouterOS v7 onboarding script (MASTER_PLAN §4.4). Pure function of its input.
 *
 * Idempotency rules (safe to re-run, safe to upgrade):
 *  - named items (profiles, pools, servers, users) are upserted: `add` if missing, else `set`;
 *  - unnamed items (firewall/NAT rules, walled garden, RADIUS servers) are removed by their
 *    `np:<block>` comment and re-added;
 *  - the WireGuard interface is created once and never recreated (its key must stay stable).
 * Every object we create carries `comment="np:<block>:v<SCRIPT_VERSION>"` so the removal
 * script deletes exactly what we added and nothing else.
 */

/** Bump when the generated script changes; heartbeats report it so the update centre can flag old scripts. */
export const SCRIPT_VERSION = 4;

/** Saved customer list; on flash so it survives a power cut during the outage. */
export const GRACE_FILE = 'flash/np-grace.rsc';
const HOTSPOT_DIR = 'flash/np-hotspot';
const LOGIN_FILE = `${HOTSPOT_DIR}/login.html`;

export interface HubEndpoint {
  name: string;
  /** Public DNS name or IP the router dials. */
  host: string;
  port: number;
  publicKey: string;
  /** Hub address inside the tunnel (also its RADIUS address). */
  tunnelIp: string;
}

export interface ScriptInput {
  nas: { id: string; name: string; role: NasRole; mode: NasMode; config: NasNetworkConfig };
  tunnel: { ip: string; cidr: string };
  hubs: HubEndpoint[];
  apiUser: { username: string; password: string };
  radiusSecret: string;
  /** Bearer token the router uses for registration (one-time) and heartbeats (long-lived). */
  onboardingToken: string;
  agentToken: string;
  /** Public API origin, e.g. https://api.example.com */
  apiBase: string;
  /** Captive portal / pay page origin, e.g. https://pay.example.com */
  portalBase: string;
  /** The router's old tunnel key may not be used again: drop it, so the script makes a new one. */
  newKey?: boolean;
}

export interface KeyChangeInput {
  name: string;
  tunnel: { ip: string; cidr: string };
  hubs: HubEndpoint[];
  /** Null on routers that don't use RADIUS. */
  radiusSecret: string | null;
  onboardingToken: string;
  agentToken: string;
  apiBase: string;
}

/** RouterOS string literal: escapes the characters the script parser treats specially. */
export function ros(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\?/g, '\\?').replace(/\r?\n/g, '\\n')}"`;
}

const tag = (block: string) => ros(`np:${block}:v${SCRIPT_VERSION}`);
const findTagged = (block: string) => `[find where comment~${ros(`^np:${block}:`)}]`;
const props = (p: Record<string, string | number | boolean>) =>
  Object.entries(p)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? ros(v) : typeof v === 'boolean' ? (v ? 'yes' : 'no') : v}`)
    .join(' ');

/** add-if-missing, else set, keyed by `name`. */
function upsert(menu: string, name: string, p: Record<string, string | number | boolean>, block: string): string {
  const body = props({ ...p, comment: `np:${block}:v${SCRIPT_VERSION}` });
  return `:if ([:len [${menu} find where name=${ros(name)}]] = 0) do={ ${menu} add name=${ros(name)} ${body} } else={ ${menu} set [find where name=${ros(name)}] ${body} }`;
}

/** remove everything tagged with this block, then add fresh rows. */
function replaceAll(menu: string, block: string, rows: Record<string, string | number | boolean>[]): string[] {
  return [`${menu} remove ${findTagged(block)}`, ...rows.map((r) => `${menu} add ${props(r)} comment=${tag(block)}`)];
}

const hostOf = (url: string) => new URL(url).host;

function section(title: string, lines: string[]): string {
  return [`# --- ${title} ---`, ...lines, ''].join('\n');
}

export function generateOnboardingScript(input: ScriptInput): string {
  const { nas, tunnel, hubs, config } = { ...input, config: input.nas.config };
  const tunnelPrefix = parseCidr(tunnel.cidr)!.prefix;
  const radius = nas.mode === 'radius';
  const runsPppoe = nas.role === 'pppoe' || nas.role === 'both';
  const runsHotspot = nas.role === 'hotspot' || nas.role === 'both';
  const portalHost = hostOf(input.portalBase);
  const apiHost = hostOf(input.apiBase);
  const out: string[] = [];

  out.push(
    [
      `# NetPort router onboarding v${SCRIPT_VERSION} for "${nas.name.replace(/[\r\n]/g, ' ')}" (${nas.role}, ${nas.mode} mode)`,
      '# Safe to re-run: it updates what it created (comment np:*) and never touches anything else.',
      '# Remove everything it added: Admin -> Network -> Router -> Remove NetPort.',
      ':if ([:tonum [:pick [/system resource get version] 0 1]] < 7) do={ :error "NetPort needs RouterOS v7 or newer. Upgrade first: /system package update install" }',
      '# HTTPS calls verify NetPort\'s certificate; RouterOS 7.19+ ships a trusted root store.',
      ':do { /certificate settings set builtin-trust-store=fetch } on-error={ :log warning "NetPort: built-in trust store unavailable; import a CA bundle if fetch fails" }',
      '',
    ].join('\n'),
  );

  // 1. Tunnel to the hubs. Created once: recreating would rotate the key the hub trusts.
  out.push(
    section('Secure tunnel to NetPort hubs (WireGuard)', [
      ...(input.newKey ? [`:do { /interface wireguard peers remove ${findTagged('wg-peer')} } on-error={}`, `/interface wireguard remove ${findTagged('wg')}`] : []),
      `:if ([:len [/interface wireguard find where name="np-wg"]] = 0) do={ /interface wireguard add name="np-wg" listen-port=13231 mtu=1420 comment=${tag('wg')} }`,
      ...replaceAll(
        '/interface wireguard peers',
        'wg-peer',
        hubs.map((h) => ({
          interface: 'np-wg',
          'public-key': h.publicKey,
          'endpoint-address': h.host,
          'endpoint-port': h.port,
          'allowed-address': `${h.tunnelIp}/32`,
          'persistent-keepalive': '25s',
        })),
      ),
      `/ip address remove ${findTagged('wg-addr')}`,
      `/ip address add address=${ros(`${tunnel.ip}/${tunnelPrefix}`)} interface="np-wg" comment=${tag('wg-addr')}`,
      ...replaceAll('/ip firewall filter', 'fw-in', [{ chain: 'input', 'in-interface': 'np-wg', action: 'accept' }]),
      // Must sit above any drop rules; `place-before` fails on an empty list, so move after adding.
      `:do { /ip firewall filter move ${findTagged('fw-in')} destination=0 } on-error={}`,
    ]),
  );

  // 2. Management user, only valid from the hub side of the tunnel.
  out.push(
    section('Management access for NetPort (tunnel only)', [
      // reboot: RouterOS updates (install restarts the router) and RouterBOARD firmware upgrades (§29.1).
      upsert('/user group', 'np', { policy: 'read,write,api,rest-api,test,reboot' }, 'api'),
      upsert('/user', input.apiUser.username, { group: 'np', password: input.apiUser.password, address: hubs.map((h) => `${h.tunnelIp}/32`).join(',') }, 'api'),
    ]),
  );

  // 3. RADIUS (router asks NetPort at each login; sessions survive a hub outage).
  if (radius) {
    out.push(
      section('RADIUS: logins are checked live against NetPort', [
        ...replaceAll(
          '/radius',
          'radius',
          hubs.map((h) => ({
            address: h.tunnelIp,
            secret: input.radiusSecret,
            service: [runsPppoe ? 'ppp' : '', runsHotspot ? 'hotspot' : ''].filter(Boolean).join(','),
            'src-address': tunnel.ip,
            timeout: '1500ms',
          })),
        ),
        '/radius incoming set accept=yes port=3799',
      ]),
    );
  }

  // 4. Expired / unpaid customers: kept online only for the pay page.
  out.push(
    section('Unpaid customers see the pay page (walled garden)', [
      ...replaceAll('/ip firewall address-list', 'portal', [
        { list: 'np-portal', address: portalHost.split(':')[0] },
        { list: 'np-portal', address: apiHost.split(':')[0] },
      ]),
      ...replaceAll('/ip firewall filter', 'expired', [
        { chain: 'forward', 'src-address-list': 'np-expired', 'dst-address-list': 'np-portal', action: 'accept' },
        { chain: 'forward', 'src-address-list': 'np-expired', protocol: 'udp', 'dst-port': '53', action: 'accept' },
        { chain: 'forward', 'src-address-list': 'np-expired', action: 'reject', 'reject-with': 'icmp-network-unreachable' },
      ]),
      `:do { /ip firewall filter move ${findTagged('expired')} destination=0 } on-error={}`,
      ...replaceAll('/ip firewall nat', 'expired', [
        { chain: 'dstnat', 'src-address-list': 'np-expired', protocol: 'tcp', 'dst-port': '80', action: 'redirect', 'to-ports': '8099' },
      ]),
      // The proxy only serves redirected, expired customers; nobody else (the internet included) may reach it.
      ...replaceAll('/ip firewall filter', 'proxy-guard', [{ chain: 'input', protocol: 'tcp', 'dst-port': '8099', 'src-address-list': '!np-expired', action: 'drop' }]),
      `:do { /ip firewall filter move ${findTagged('proxy-guard')} destination=0 } on-error={}`,
      '/ip proxy set enabled=yes port=8099',
      ...replaceAll('/ip proxy access', 'expired', [
        { action: 'deny', 'redirect-to': `${portalHost}/expired?nas=${nas.id}` },
      ]),
    ]),
  );

  if (runsPppoe && config.pppoe) {
    const c = parseCidr(config.pppoe.poolCidr)!;
    const pool = poolOf(c);
    out.push(
      section('PPPoE server', [
        `:if ([:len [/interface find where name=${ros(config.pppoe.interface)}]] = 0) do={ /interface bridge add name=${ros(config.pppoe.interface)} comment=${tag('pppoe')} }`,
        upsert('/ip pool', 'np-pppoe', { ranges: `${pool.first}-${pool.last}` }, 'pppoe'),
        upsert(
          '/ppp profile',
          'np-default',
          { 'local-address': pool.gateway, 'remote-address': 'np-pppoe', 'dns-server': config.dnsServers.join(','), 'only-one': true, 'change-tcp-mss': true },
          'pppoe',
        ),
        upsert('/ppp profile', 'np-expired', { 'local-address': pool.gateway, 'remote-address': 'np-pppoe', 'address-list': 'np-expired', 'rate-limit': '1M/1M', 'dns-server': config.dnsServers.join(',') }, 'pppoe'),
        `:if ([:len [/interface pppoe-server server find where service-name="np"]] = 0) do={ /interface pppoe-server server add service-name="np" interface=${ros(config.pppoe.interface)} default-profile="np-default" authentication=pap,chap,mschap2 one-session-per-host=yes disabled=no comment=${tag('pppoe')} } else={ /interface pppoe-server server set [find where service-name="np"] interface=${ros(config.pppoe.interface)} default-profile="np-default" disabled=no }`,
        radius ? '/ppp aaa set use-radius=yes accounting=yes interim-update=5m' : '/ppp aaa set use-radius=no',
      ]),
    );
  }

  if (runsHotspot && config.hotspot) {
    const h = config.hotspot;
    const c = parseCidr(h.poolCidr)!;
    const pool = poolOf(c);
    out.push(
      section('Hotspot (captive portal hosted by NetPort)', [
        `:if ([:len [/interface find where name=${ros(h.interface)}]] = 0) do={ /interface bridge add name=${ros(h.interface)} comment=${tag('hotspot')} }`,
        `/ip address remove ${findTagged('hotspot-addr')}`,
        `/ip address add address=${ros(`${pool.gateway}/${c.prefix}`)} interface=${ros(h.interface)} comment=${tag('hotspot-addr')}`,
        upsert('/ip pool', 'np-hotspot', { ranges: `${pool.first}-${pool.last}` }, 'hotspot'),
        upsert('/ip dhcp-server', 'np-hotspot', { interface: h.interface, 'address-pool': 'np-hotspot', 'lease-time': h.leaseTime, disabled: false }, 'hotspot'),
        ...replaceAll('/ip dhcp-server network', 'hotspot', [{ address: `${formatNetwork(c)}`, gateway: pool.gateway, 'dns-server': pool.gateway }]),
        upsert(
          '/ip hotspot profile',
          'np-hotspot',
          {
            'hotspot-address': pool.gateway,
            'dns-name': h.dnsName,
            'html-directory': HOTSPOT_DIR,
            'login-by': 'mac,cookie,http-chap,http-pap',
            'http-cookie-lifetime': '7d',
            'use-radius': radius,
            'radius-accounting': radius,
            'radius-interim-update': '5m',
            'mac-auth-mode': 'mac-as-username-and-password',
          },
          'hotspot',
        ),
        upsert('/ip hotspot', 'np-hotspot', { interface: h.interface, 'address-pool': 'np-hotspot', profile: 'np-hotspot', disabled: false }, 'hotspot'),
        ...replaceAll('/ip hotspot walled-garden', 'hotspot', [{ 'dst-host': portalHost.split(':')[0] }, { 'dst-host': apiHost.split(':')[0] }, { 'dst-host': '*.safaricom.co.ke' }]),
        // Anti-tethering (§5.3): RADIUS puts clients of packages that forbid sharing in this list;
        // their downstream packets leave with TTL 1, so a hotspot the phone shares gets nothing.
        ...replaceAll('/ip firewall mangle', 'no-tether', [{ chain: 'postrouting', 'out-interface': h.interface, 'dst-address-list': 'np-no-tether', action: 'change-ttl', 'new-ttl': 'set:1', passthrough: 'yes' }]),
        // Login page: a tiny redirect to the hosted portal (branding, packages, STK, vouchers).
        `:do { /tool fetch url=${ros(`${input.apiBase}/r/portal/${nas.id}/login.html`)} dst-path=${ros(LOGIN_FILE)} check-certificate=yes } on-error={ :log warning "NetPort: portal page download failed; retrying on next heartbeat" }`,
      ]),
    );
  }

  // 5. Register with NetPort (sends the tunnel public key; the hub then accepts this router).
  out.push(
    section('Register with NetPort', [
      // One scope: /import runs each top-level line separately, so locals would not survive.
      '{',
      ':local npPk [/interface wireguard get [find where name="np-wg"] public-key]',
      ':local npSerial ""',
      ':do { :set npSerial [/system routerboard get serial-number] } on-error={}',
      ':local npBody ("{\\"publicKey\\":\\"" . $npPk . "\\",\\"version\\":\\"" . [/system resource get version] . "\\",\\"board\\":\\"" . [/system resource get board-name] . "\\",\\"serial\\":\\"" . $npSerial . "\\",\\"scriptVersion\\":' + SCRIPT_VERSION + '}")',
      `/tool fetch url=${ros(`${input.apiBase}/r/register`)} http-method=post http-header-field=${ros(`Authorization: Bearer ${input.onboardingToken},Content-Type: application/json`)} http-data=$npBody check-certificate=yes output=none`,
      '}',
    ]),
  );

  // 6. Heartbeat every minute: lets NetPort see outages before customers call.
  const heartbeat = [
    ':local hs 0; :do { :set hs [/ip hotspot active print count-only] } on-error={}',
    ':local pp 0; :do { :set pp [/ppp active print count-only] } on-error={}',
    ':local r [/system resource get]',
    // Firmware and update channel feed the update centre; CHR/x86 have no routerboard, hence on-error.
    ':local fw ""; :local fu ""; :do { :set fw [/system routerboard get current-firmware]; :set fu [/system routerboard get upgrade-firmware] } on-error={}',
    ':local ch ""; :do { :set ch [/system package update get channel] } on-error={}',
    ':local body ("{\\"uptime\\":\\"" . ($r->"uptime") . "\\",\\"cpu\\":" . ($r->"cpu-load") . ",\\"freeMemory\\":" . ($r->"free-memory") . ",\\"version\\":\\"" . ($r->"version") . "\\",\\"pppoe\\":" . $pp . ",\\"hotspot\\":" . $hs . ",\\"arch\\":\\"" . ($r->"architecture-name") . "\\",\\"freeHdd\\":" . ($r->"free-hdd-space") . ",\\"totalHdd\\":" . ($r->"total-hdd-space") . ",\\"firmware\\":\\"" . $fw . "\\",\\"firmwareUpgrade\\":\\"" . $fu . "\\",\\"channel\\":\\"" . $ch . "\\",\\"script\\":${SCRIPT_VERSION}}")',
    `/tool fetch url=${ros(`${input.apiBase}/r/heartbeat`)} http-method=post http-header-field=${ros(`Authorization: Bearer ${input.agentToken},Content-Type: application/json`)} http-data=$body check-certificate=yes output=none`,
  ].join('\n');
  out.push(
    section('Heartbeat (every minute)', [
      upsert('/system script', 'np-heartbeat', { policy: 'read,write,test', source: heartbeat }, 'heartbeat'),
      upsert('/system scheduler', 'np-heartbeat', { interval: '1m', 'on-event': 'np-heartbeat', policy: 'read,write,test', 'start-time': 'startup' }, 'heartbeat'),
      ':do { /system script run np-heartbeat } on-error={}',
    ]),
  );

  // 7. Survival mode (§4.1): when no hub answers for 3 minutes, let paid-up customers in from a
  // list fetched every 6 hours; drop it again as soon as a hub answers.
  if (radius && (runsPppoe || runsHotspot)) {
    const anyHub = [
      ':local up 0',
      `:foreach h in={${hubs.map((h) => h.tunnelIp).join(';')}} do={ :if ($up = 0) do={ :do { :set up [/ping address=$h count=3 interval=500ms] } on-error={} } }`,
    ];
    const menus = [...(runsPppoe ? ['/ppp secret', '/ppp profile'] : []), ...(runsHotspot ? ['/ip hotspot user', '/ip hotspot user profile'] : [])];
    const survival = [
      ':global npMiss',
      ':if ([:typeof $npMiss] != "num") do={ :set npMiss 0 }',
      ...anyHub,
      // Profiles count too, so a half-finished import is also cleaned up.
      `:local on (${menus.map((m) => `[:len [${m} ${findTagged('grace').slice(1, -1)}]]`).join(' + ')})`,
      ':if ($up > 0) do={',
      ':set npMiss 0',
      `:if ($on > 0) do={ ${menus.map((m) => `:do { ${m} remove ${findTagged('grace')} } on-error={}`).join('; ')}; :log warning "NetPort: hub is back, logins are live again" }`,
      '} else={',
      ':set npMiss ($npMiss + 1)',
      `:if ($npMiss >= 3 and $on = 0) do={ :log warning "NetPort: no hub answers, using the saved customer list"; :do { /import file-name=${ros(GRACE_FILE)} } on-error={ :log error "NetPort: no saved customer list" } }`,
      '}',
    ].join('\n');
    const refresh = [
      ...anyHub,
      `:if ($up > 0) do={ /tool fetch url=${ros(`${input.apiBase}/r/agent/grace.rsc`)} http-header-field=${ros(`Authorization: Bearer ${input.agentToken}`)} dst-path=${ros(GRACE_FILE)} check-certificate=yes }`,
    ].join('\n');
    const policy = 'ftp,read,write,test,sensitive';
    out.push(
      section('Survival mode: paid-up customers stay online if NetPort cannot be reached', [
        upsert('/system script', 'np-survival', { policy, source: survival }, 'survival'),
        upsert('/system scheduler', 'np-survival', { interval: '1m', 'on-event': 'np-survival', policy, 'start-time': 'startup' }, 'survival'),
        upsert('/system script', 'np-grace-refresh', { policy, source: refresh }, 'survival'),
        upsert('/system scheduler', 'np-grace-refresh', { interval: '6h', 'on-event': 'np-grace-refresh', policy, 'start-time': 'startup' }, 'survival'),
        ':do { /system script run np-grace-refresh } on-error={}',
      ]),
    );
  }

  out.push(':log info "NetPort onboarding finished"\n:put "NetPort: done. Return to the NetPort tab to watch the checks go green."');
  return out.join('\n');
}

/**
 * Moves a working router to new keys: a second tunnel interface makes the new key, NetPort's settings
 * move to it, and if no hub answers there within a minute everything goes back to the old one. Online
 * customers are not touched: only the router's own connection to NetPort changes.
 */
export function generateKeyChangeScript(input: KeyChangeInput): string {
  const { tunnel, hubs } = input;
  const address = `${tunnel.ip}/${parseCidr(tunnel.cidr)!.prefix}`;
  const move = (to: string, ip: string, radius: string) => [
    `/interface wireguard peers set ${findTagged('wg-peer')} interface=${ros(to)}`,
    `/ip address set ${findTagged('wg-addr')} address=${ip} interface=${ros(to)}`,
    `/ip firewall filter set ${findTagged('fw-in')} in-interface=${ros(to)}`,
    ...(input.radiusSecret === null ? [] : [`/radius set ${findTagged('radius')} ${radius}`]),
  ];
  const swapToken = (from: string, to: string) =>
    `:foreach s in=[/system script find where comment~"^np:"] do={ :local t [/system script get $s source]; :local p [:find $t ${from}]; :if ([:typeof $p] = "num") do={ /system script set $s source=([:pick $t 0 $p] . ${to} . [:pick $t ($p + [:len ${from}]) [:len $t]]) } }`;
  return [
    `# NetPort: new keys for "${input.name.replace(/[\r\n]/g, ' ')}". Safe to stop: the old keys work until the new ones are proven.`,
    '{',
    `:if ([:len [/interface wireguard find where name="np-wg"]] = 0) do={ :error "NetPort: this router has no NetPort tunnel. Use the setup command instead." }`,
    `/interface wireguard remove [find where name="np-wg-new"]`,
    `/interface wireguard add name="np-wg-new" listen-port=13232 mtu=1420 comment=${tag('wg')}`,
    ':local npPk [/interface wireguard get [find where name="np-wg-new"] public-key]',
    ':local npSerial ""',
    ':do { :set npSerial [/system routerboard get serial-number] } on-error={}',
    ':local npBody ("{\\"publicKey\\":\\"" . $npPk . "\\",\\"version\\":\\"" . [/system resource get version] . "\\",\\"board\\":\\"" . [/system resource get board-name] . "\\",\\"serial\\":\\"" . $npSerial . "\\",\\"scriptVersion\\":' + SCRIPT_VERSION + '}")',
    `/tool fetch url=${ros(`${input.apiBase}/r/register`)} http-method=post http-header-field=${ros(`Authorization: Bearer ${input.onboardingToken},Content-Type: application/json`)} http-data=$npBody check-certificate=yes output=none`,
    `:local npOldAddr [/ip address get [:pick ${findTagged('wg-addr').replace('[find', '[/ip address find')} 0] address]`,
    ...(input.radiusSecret === null
      ? []
      : [`:local npRad [:pick ${findTagged('radius').replace('[find', '[/radius find')} 0]`, ':local npOldSrc [/radius get $npRad src-address]', ':local npOldSecret [/radius get $npRad secret]']),
    ...move('np-wg-new', ros(address), `src-address=${tunnel.ip} secret=${ros(input.radiusSecret ?? '')}`),
    ':local npUp 0',
    `:for i from=1 to=12 do={ :if ($npUp = 0) do={ :delay 5s; :foreach h in={${hubs.map((h) => h.tunnelIp).join(';')}} do={ :if ($npUp = 0) do={ :do { :set npUp [/ping address=$h count=1] } on-error={} } } } }`,
    ':if ($npUp = 0) do={',
    ...move('np-wg', '$npOldAddr', 'src-address=$npOldSrc secret=$npOldSecret'),
    '/interface wireguard remove [find where name="np-wg-new"]',
    ':error "NetPort: no hub answered on the new keys, so this router is back on its old ones. Nothing changed for customers."',
    '}',
    '/interface wireguard remove [find where name="np-wg"]',
    '/interface wireguard set [find where name="np-wg-new"] name="np-wg" listen-port=13231',
    // The check-in token belongs to the keys. Each stored script holds it once.
    `:local npNew ${ros(input.agentToken)}`,
    ':local npOld ""',
    ':do { :local t [/system script get [find where name="np-heartbeat"] source]; :local a ([:find $t "Authorization: Bearer "] + 22); :set npOld [:pick $t $a [:find $t "," $a]] } on-error={}',
    `:if ([:len $npOld] >= 16) do={ ${swapToken('$npOld', '$npNew')} }`,
    ':do { /system script run np-heartbeat } on-error={}',
    '}',
    ':log info "NetPort: this router now uses its new keys"',
    ':put "NetPort: done. The old keys stop working by themselves after 24 hours."',
  ].join('\n');
}

function formatNetwork(c: { network: number; prefix: number }) {
  return `${[c.network >>> 24, (c.network >>> 16) & 255, (c.network >>> 8) & 255, c.network & 255].join('.')}/${c.prefix}`;
}

/**
 * Removes exactly what the onboarding script created (by comment) and puts the single settings it
 * changed back to RouterOS's own defaults, leaving the router otherwise untouched.
 */
export function generateRemovalScript(): string {
  const menus = [
    '/system scheduler',
    '/system script',
    '/ppp secret',
    '/ip hotspot user',
    '/ip hotspot user profile',
    '/ip hotspot walled-garden',
    '/ip hotspot',
    '/ip hotspot profile',
    '/ip dhcp-server network',
    '/ip dhcp-server',
    '/interface pppoe-server server',
    '/ppp profile',
    '/ip pool',
    '/ip proxy access',
    '/ip firewall nat',
    '/ip firewall mangle',
    '/ip firewall filter',
    '/ip firewall address-list',
    '/radius',
    '/user',
    '/user group',
    '/ip address',
    '/interface wireguard peers',
    '/interface wireguard',
    '/interface bridge',
  ];
  return [
    '# Removes everything NetPort added (objects whose comment starts with np:).',
    // First, while the firewall rule that guards it is still there: the web proxy on port 8099.
    ':do { /ip proxy set enabled=no port=8080 } on-error={ :log warning "NetPort removal: turn off /ip proxy by hand" }',
    ...menus.map((m) => `:do { ${m} remove [find where comment~"^np:"] } on-error={ :log warning "NetPort removal: ${m} skipped" }`),
    ...[GRACE_FILE, LOGIN_FILE, HOTSPOT_DIR].map((f) => `:do { /file remove [find where name=${ros(f)}] } on-error={}`),
    '/ppp aaa set use-radius=no accounting=yes interim-update=0s',
    ':do { /radius incoming set accept=no port=3799 } on-error={}',
    ':put "NetPort configuration removed."',
  ].join('\n');
}
