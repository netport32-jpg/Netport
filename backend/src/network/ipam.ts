/** IPv4 helpers for IP pools (no IPv6: home ISPs here hand out IPv4 statics). */

const OCTET = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

export function ipToInt(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4 || !parts.every((p) => OCTET.test(p))) return null;
  return parts.reduce((n, p) => n * 256 + Number(p), 0);
}

export function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export interface Block {
  /** Normalised, e.g. 10.0.0.0/24 even if 10.0.0.7/24 was typed. */
  cidr: string;
  network: number;
  broadcast: number;
  prefix: number;
  /** Usable host addresses (network and broadcast excluded below /31). */
  firstHost: number;
  lastHost: number;
  size: number;
}

/** The smallest pool is a /30, the largest a /16 (65,534 addresses), to keep listings sane. */
export function parseCidr(input: string): Block | null {
  const m = /^\s*([\d.]+)\/(\d{1,2})\s*$/.exec(input);
  if (!m) return null;
  const ip = ipToInt(m[1]);
  const prefix = Number(m[2]);
  if (ip === null || prefix < 16 || prefix > 30) return null;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const network = (ip & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  return { cidr: `${intToIp(network)}/${prefix}`, network, broadcast, prefix, firstHost: network + 1, lastHost: broadcast - 1, size: broadcast - network - 1 };
}

export const inBlock = (b: Block, ip: number) => ip >= b.firstHost && ip <= b.lastHost;
export const overlaps = (a: Block, b: Block) => a.network <= b.broadcast && b.network <= a.broadcast;

/** The first host address that is not taken, reserved or the gateway; null when the pool is full. */
export function nextFree(b: Block, taken: Set<number>): number | null {
  for (let n = b.firstHost; n <= b.lastHost; n++) if (!taken.has(n)) return n;
  return null;
}
