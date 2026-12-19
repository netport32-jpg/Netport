// @ts-check
/** Pure input validation for the hub. Everything that reaches a command line passes through here. */

const WG_KEY = /^[A-Za-z0-9+/]{42,43}=?$/;

/** @param {string} ip */
export function parseIpv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip).trim());
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

/** @param {string} cidr */
export function parseCidr(cidr) {
  const [ip, bits] = String(cidr).split('/');
  const addr = parseIpv4(ip ?? '');
  const prefix = Number(bits);
  if (addr === null || !Number.isInteger(prefix) || prefix < 1 || prefix > 32) return null;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return { network: (addr & mask) >>> 0, mask };
}

/** True only for an IPv4 address inside the tunnel range (SSRF guard for the relay). */
export function inTunnel(ip, cidr) {
  const a = parseIpv4(ip);
  const c = parseCidr(cidr);
  return a !== null && c !== null && ((a & c.mask) >>> 0) === c.network;
}

export const isWgKey = (k) => typeof k === 'string' && WG_KEY.test(k);

/** RADIUS attribute value for radclient stdin: no control characters, quotes escaped. */
export function radiusString(v) {
  if (typeof v !== 'string' || v.length === 0 || v.length > 253 || /[\x00-\x1f\x7f]/.test(v)) return null;
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Shared secrets go on the command line after `--`; still refuse anything odd. */
export const isSecret = (s) => typeof s === 'string' && /^[A-Za-z0-9]{16,128}$/.test(s);

/** Relay path: RouterOS REST paths only, no traversal, no scheme tricks. */
export const isRestPath = (p) => typeof p === 'string' && /^\/rest(\/[A-Za-z0-9._*%-]+)*\/?(\?.*)?$/.test(p) && !p.includes('..');

/** MikroTik rate-limit value ("5M/10M 8M/20M 3750k/7500k 16/16"): digits, units, slashes, spaces only. */
export const isRateLimit = (v) => typeof v === 'string' && /^[0-9]+[kMG]?\/[0-9]+[kMG]?( [0-9]+[kMG]?\/[0-9]+[kMG]?){0,3}$/.test(v);

export const isPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;
