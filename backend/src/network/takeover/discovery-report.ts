import { normalizeKePhone } from '../../common/zod.pipe';
import { parseExport, rateLimitMbps, type ExportItem } from './routeros-export';

/** Something on the router that belongs to another billing system (MASTER_PLAN §29 step 1). */
export interface ForeignComponent {
  kind: 'radius' | 'vpn' | 'scheduler' | 'script' | 'walled_garden' | 'hotspot_portal' | 'router_user';
  label: string;
  detail: string;
  path: string;
}

export interface DiscoveredUser {
  username: string;
  profile: string | null;
  service: string;
  disabled: boolean;
  comment: string | null;
  /** Guessed from the comment; the ISP confirms before import. */
  phoneGuess: string | null;
  nameGuess: string | null;
  remoteAddress: string | null;
}

export interface DiscoveryReport {
  router: { identity: string | null; version: string | null; model: string | null; serial: string | null };
  foreign: ForeignComponent[];
  usesRadius: { ppp: boolean; hotspot: boolean };
  network: {
    bridges: string[];
    addresses: { address: string; interface: string }[];
    pools: { name: string; ranges: string }[];
    dhcpServers: { name: string; interface: string; pool: string | null }[];
    pppoeServers: { service: string; interface: string }[];
    hotspotServers: { name: string; interface: string; profile: string | null }[];
  };
  profiles: { name: string; rateLimit: string | null; speedMbps: number | null; users: number }[];
  pppUsers: DiscoveredUser[];
  hotspotUsers: number;
  /** Items NetPort itself manages (np: comments / np- names): never treated as foreign. */
  netportItems: number;
}

const URL_HOST = /https?:\/\/([^/"'\s:]+)/gi;
const isOurs = (i: ExportItem) => /^np[:-]/.test(i.props.comment ?? '') || /^np-/.test(i.props.name ?? '');

function hostsIn(text: string): string[] {
  return [...text.matchAll(URL_HOST)].map((m) => m[1].toLowerCase());
}

/** Best-effort person name from a comment like "John Kamau 0712 345 678 - Block B". */
function nameFrom(comment: string): string | null {
  const cleaned = comment
    .replace(/(?:\+?254|0)\s?[17](?:[\s-]?\d){8}/g, ' ')
    .replace(/[^A-Za-z' .-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 && /[A-Za-z]{2}/.test(cleaned) ? cleaned.slice(0, 80) : null;
}

function phoneFrom(comment: string): string | null {
  const m = /(?:\+?254|0)\s?[17](?:[\s-]?\d){8}/.exec(comment);
  return m ? normalizeKePhone(m[0].replace(/[\s-]/g, '')) : null;
}

/**
 * Builds the discovery report from a `/export terse show-sensitive` dump.
 * `ourHosts` are NetPort's own hosts/IPs (hubs, API, portal), excluded from "foreign".
 * Passwords are deliberately not part of the report.
 */
export function buildDiscoveryReport(exportText: string, ourHosts: string[]): DiscoveryReport {
  const { items, header } = parseExport(exportText);
  const ours = new Set(ourHosts.map((h) => h.toLowerCase()));
  const foreignHost = (h: string | undefined) => !!h && !ours.has(h.toLowerCase());
  const at = (path: string) => items.filter((i) => i.path === path && i.command === 'add');
  const foreign: ForeignComponent[] = [];
  const push = (c: ForeignComponent) => {
    if (!foreign.some((f) => f.kind === c.kind && f.detail === c.detail)) foreign.push(c);
  };

  for (const r of at('/radius')) {
    if (isOurs(r)) continue;
    if (foreignHost(r.props.address)) push({ kind: 'radius', label: 'RADIUS server', detail: r.props.address, path: '/radius' });
  }
  for (const kind of ['ovpn-client', 'sstp-client', 'l2tp-client', 'pptp-client']) {
    for (const v of at(`/interface ${kind}`)) {
      if (!isOurs(v) && foreignHost(v.props['connect-to'])) push({ kind: 'vpn', label: `VPN tunnel (${kind.replace('-client', '').toUpperCase()})`, detail: `${v.props.name ?? kind} → ${v.props['connect-to']}`, path: `/interface ${kind}` });
    }
  }
  for (const p of at('/interface wireguard peers')) {
    if (!isOurs(p) && foreignHost(p.props['endpoint-address'])) push({ kind: 'vpn', label: 'VPN tunnel (WireGuard)', detail: `${p.props.interface ?? 'wireguard'} → ${p.props['endpoint-address']}`, path: '/interface wireguard peers' });
  }
  for (const [path, field, kind] of [['/system scheduler', 'on-event', 'scheduler'], ['/system script', 'source', 'script']] as const) {
    for (const s of at(path)) {
      if (isOurs(s)) continue;
      const hosts = hostsIn(s.props[field] ?? '').filter(foreignHost);
      if (hosts.length) push({ kind, label: kind === 'scheduler' ? 'Scheduled sync' : 'Script calling out', detail: `${s.props.name ?? '(unnamed)'} → ${[...new Set(hosts)].join(', ')}`, path });
    }
  }
  for (const w of at('/ip hotspot walled-garden')) {
    const host = (w.props['dst-host'] ?? '').replace(/^\*\.?/, '');
    if (!isOurs(w) && host && foreignHost(host)) push({ kind: 'walled_garden', label: 'Walled-garden entry', detail: w.props['dst-host'], path: '/ip hotspot walled-garden' });
  }
  for (const hp of at('/ip hotspot profile')) {
    const dir = hp.props['html-directory'];
    if (!isOurs(hp) && dir && !['hotspot', 'flash/hotspot'].includes(dir)) push({ kind: 'hotspot_portal', label: 'Custom hotspot pages', detail: `${hp.props.name ?? 'profile'} uses ${dir}`, path: '/ip hotspot profile' });
  }
  for (const u of at('/user')) {
    if (isOurs(u) || u.props.name === 'admin') continue;
    if (['full', 'write'].includes(u.props.group ?? '')) push({ kind: 'router_user', label: 'Router login', detail: `${u.props.name} (${u.props.group}${u.props.address ? `, from ${u.props.address}` : ''})`, path: '/user' });
  }

  const usesRadius = {
    ppp: items.some((i) => i.path === '/ppp aaa' && i.props['use-radius'] === 'yes'),
    hotspot: at('/ip hotspot profile').some((p) => p.props['use-radius'] === 'yes' && !isOurs(p)),
  };

  const secrets = at('/ppp secret').filter((s) => !isOurs(s) && s.props.name);
  const profileUse = new Map<string, number>();
  for (const s of secrets) profileUse.set(s.props.profile ?? 'default', (profileUse.get(s.props.profile ?? 'default') ?? 0) + 1);
  const profileItems = at('/ppp profile').filter((p) => !isOurs(p));
  const profiles = [...new Set([...profileItems.map((p) => p.props.name), ...profileUse.keys()].filter(Boolean))].map((name) => {
    const p = profileItems.find((x) => x.props.name === name);
    const rateLimit = p?.props['rate-limit'] ?? null;
    return { name, rateLimit, speedMbps: rateLimitMbps(rateLimit ?? undefined), users: profileUse.get(name) ?? 0 };
  });

  return {
    router: {
      identity: items.find((i) => i.path === '/system identity')?.props.name ?? null,
      version: header.version,
      model: header.model,
      serial: header.serial,
    },
    foreign,
    usesRadius,
    network: {
      bridges: at('/interface bridge').map((b) => b.props.name).filter(Boolean),
      addresses: at('/ip address').map((a) => ({ address: a.props.address, interface: a.props.interface })).filter((a) => a.address),
      pools: at('/ip pool').map((p) => ({ name: p.props.name, ranges: p.props.ranges ?? '' })).filter((p) => p.name),
      dhcpServers: at('/ip dhcp-server').map((d) => ({ name: d.props.name ?? '', interface: d.props.interface ?? '', pool: d.props['address-pool'] ?? null })),
      pppoeServers: at('/interface pppoe-server server').map((p) => ({ service: p.props['service-name'] ?? '', interface: p.props.interface ?? '' })),
      hotspotServers: at('/ip hotspot').map((h) => ({ name: h.props.name ?? '', interface: h.props.interface ?? '', profile: h.props.profile ?? null })),
    },
    profiles,
    pppUsers: secrets.map((s) => {
      const comment = s.props.comment ?? null;
      return {
        username: s.props.name,
        profile: s.props.profile ?? 'default',
        service: s.props.service ?? 'any',
        disabled: s.props.disabled === 'yes',
        comment,
        phoneGuess: comment ? phoneFrom(comment) : null,
        nameGuess: comment ? nameFrom(comment) : null,
        remoteAddress: s.props['remote-address'] ?? null,
      };
    }),
    hotspotUsers: at('/ip hotspot user').filter((u) => !isOurs(u) && u.props.name && u.props.name !== 'default-trial').length,
    netportItems: items.filter(isOurs).length,
  };
}

/** Passwords for import, read from the encrypted raw export only when importing. */
export function pppPasswords(exportText: string): Map<string, string> {
  return new Map(
    parseExport(exportText)
      .items.filter((i) => i.path === '/ppp secret' && i.command === 'add' && i.props.name && i.props.password !== undefined)
      .map((i) => [i.props.name, i.props.password]),
  );
}
