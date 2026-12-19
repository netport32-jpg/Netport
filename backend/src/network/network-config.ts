import { z } from 'zod';

/**
 * Router network design (MASTER_PLAN §22): which services run on which interfaces, and the
 * address pools handed to subscribers. Pure: validation and defaults only, no I/O.
 */

const IFACE = /^[A-Za-z0-9._-]{1,32}$/;
const DNS_NAME = /^(?=.{1,63}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

export interface Ipv4Cidr {
  network: number; // as uint32
  prefix: number;
}

export function parseIpv4(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export const formatIpv4 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export function parseCidr(cidr: string): Ipv4Cidr | null {
  const [ip, p] = cidr.trim().split('/');
  const addr = parseIpv4(ip ?? '');
  const prefix = Number(p);
  if (addr === null || !Number.isInteger(prefix) || prefix < 8 || prefix > 30) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { network: (addr & mask) >>> 0, prefix };
}

export const cidrSize = (c: Ipv4Cidr) => 2 ** (32 - c.prefix);
const cidrEnd = (c: Ipv4Cidr) => c.network + cidrSize(c) - 1;
export const overlaps = (a: Ipv4Cidr, b: Ipv4Cidr) => a.network <= cidrEnd(b) && b.network <= cidrEnd(a);

/** Gateway = first usable, pool = second usable … last usable. */
export function poolOf(c: Ipv4Cidr) {
  return { gateway: formatIpv4(c.network + 1), first: formatIpv4(c.network + 2), last: formatIpv4(cidrEnd(c) - 1), usable: cidrSize(c) - 3 };
}

const cidrString = z.string().trim().refine((v) => parseCidr(v) !== null, 'Use a private IPv4 range like 10.20.0.0/16 (prefix /8 to /30)');
const ipString = z.string().trim().refine((v) => parseIpv4(v) !== null, 'Use an IPv4 address');

export const nasNetworkConfigSchema = z
  .object({
    wanInterface: z.string().trim().regex(IFACE, 'Interface names use letters, numbers, . _ -').default('ether1'),
    /** Optional second internet line for failover / load balancing. */
    wan2Interface: z.string().trim().regex(IFACE).nullable().default(null),
    pppoe: z
      .object({
        interface: z.string().trim().regex(IFACE).default('bridge-pppoe'),
        poolCidr: cidrString.default('10.20.0.0/16'),
      })
      .strict()
      .nullable()
      .default(null),
    hotspot: z
      .object({
        interface: z.string().trim().regex(IFACE).default('bridge-hotspot'),
        poolCidr: cidrString.default('10.50.0.0/22'),
        dnsName: z.string().trim().toLowerCase().regex(DNS_NAME, 'Use a name like wifi.myisp.local').default('wifi.netport.local'),
        leaseTime: z.string().trim().regex(/^\d{1,3}[mh]$/, 'Like 30m or 1h').default('1h'),
      })
      .strict()
      .nullable()
      .default(null),
    dnsServers: z.array(ipString).min(1).max(4).default(['1.1.1.1', '8.8.8.8']),
  })
  .strict();

export type NasNetworkConfig = z.infer<typeof nasNetworkConfigSchema>;

/** Ranges the router itself or the hub use; subscriber pools must stay clear of them. */
export interface ReservedRange {
  label: string;
  cidr: string;
}

export interface ConfigIssue {
  level: 'error' | 'warning';
  field: string;
  message: string;
}

const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map((c) => parseCidr(c)!);

/**
 * Cross-field checks zod can't express: services match the role, pools are private, don't
 * overlap each other or reserved ranges, and are big enough for the expected subscribers.
 */
export function checkNetworkConfig(
  cfg: NasNetworkConfig,
  opts: { role: 'pppoe' | 'hotspot' | 'both' | 'core'; reserved?: ReservedRange[]; expectedSubscribers?: number },
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const wantsPppoe = opts.role === 'pppoe' || opts.role === 'both';
  const wantsHotspot = opts.role === 'hotspot' || opts.role === 'both';
  if (wantsPppoe && !cfg.pppoe) issues.push({ level: 'error', field: 'pppoe', message: 'This router runs PPPoE: set its interface and address pool.' });
  if (wantsHotspot && !cfg.hotspot) issues.push({ level: 'error', field: 'hotspot', message: 'This router runs hotspot: set its interface and address pool.' });
  if (!wantsPppoe && cfg.pppoe) issues.push({ level: 'warning', field: 'pppoe', message: 'PPPoE settings are ignored because this router is not running PPPoE.' });
  if (!wantsHotspot && cfg.hotspot) issues.push({ level: 'warning', field: 'hotspot', message: 'Hotspot settings are ignored because this router is not running hotspot.' });

  const pools: { field: string; label: string; c: Ipv4Cidr; iface: string }[] = [];
  if (wantsPppoe && cfg.pppoe) pools.push({ field: 'pppoe.poolCidr', label: 'PPPoE pool', c: parseCidr(cfg.pppoe.poolCidr)!, iface: cfg.pppoe.interface });
  if (wantsHotspot && cfg.hotspot) pools.push({ field: 'hotspot.poolCidr', label: 'Hotspot pool', c: parseCidr(cfg.hotspot.poolCidr)!, iface: cfg.hotspot.interface });

  for (const p of pools) {
    if (!PRIVATE.some((r) => p.c.network >= r.network && cidrEnd(p.c) <= cidrEnd(r))) {
      issues.push({ level: 'error', field: p.field, message: `${p.label} must be a private range (10.x, 172.16–31.x, 192.168.x or 100.64.x).` });
    }
    if (p.iface === cfg.wanInterface || p.iface === cfg.wan2Interface) {
      issues.push({ level: 'error', field: p.field.replace('poolCidr', 'interface'), message: `${p.label} can't use the internet port ${p.iface}.` });
    }
    for (const r of opts.reserved ?? []) {
      const rc = parseCidr(r.cidr);
      if (rc && overlaps(p.c, rc)) issues.push({ level: 'error', field: p.field, message: `${p.label} overlaps ${r.label} (${r.cidr}).` });
    }
    const usable = poolOf(p.c).usable;
    if (opts.expectedSubscribers && usable < opts.expectedSubscribers * 1.2) {
      issues.push({ level: 'warning', field: p.field, message: `${p.label} has ${usable} addresses; plan for at least ${Math.ceil(opts.expectedSubscribers * 1.2)}.` });
    }
  }
  if (pools.length === 2) {
    if (overlaps(pools[0].c, pools[1].c)) issues.push({ level: 'error', field: 'hotspot.poolCidr', message: 'PPPoE and hotspot pools overlap.' });
    if (pools[0].iface === pools[1].iface) issues.push({ level: 'error', field: 'hotspot.interface', message: 'PPPoE and hotspot need different interfaces (bridges).' });
  }
  if (cfg.wan2Interface && cfg.wan2Interface === cfg.wanInterface) {
    issues.push({ level: 'error', field: 'wan2Interface', message: 'The second internet line must be a different port.' });
  }
  return issues;
}

/** Defaults for a role, so the wizard can start from something sensible. */
export function defaultNetworkConfig(role: 'pppoe' | 'hotspot' | 'both' | 'core'): NasNetworkConfig {
  return nasNetworkConfigSchema.parse({
    pppoe: role === 'pppoe' || role === 'both' ? {} : null,
    hotspot: role === 'hotspot' || role === 'both' ? {} : null,
  });
}
