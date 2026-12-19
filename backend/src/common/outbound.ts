import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { env } from '../config/env';

/**
 * Guard for requests to URLs that tenants control (SMS connectors, §18).
 * Only https to public addresses. The check runs when the socket connects (custom DNS lookup),
 * so a hostname that resolves to a public IP at validation time and a private one later
 * (DNS rebinding) is still refused. Redirects are never followed by callers.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPublicAddress(ip: string): boolean {
  // IPv4-mapped IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address it carries. (A ::ffff:0:0/96
  // rule can't be used: BlockList applies IPv6 rules to IPv4 lookups, so it would block every address.)
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return isPublicAddress(mapped[1]);
  const family = isIP(ip);
  if (!family) return false;
  if (family === 6 && /^::ffff:/i.test(ip)) return false;
  return !blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

export class OutboundBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboundBlockedError';
  }
}

const allowPrivate = () => env.OUTBOUND_ALLOW_PRIVATE;

/** Static checks on a URL a tenant gave us. DNS is checked again at connect time. */
export function assertSafeUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundBlockedError('Not a valid URL');
  }
  if (url.username || url.password) throw new OutboundBlockedError('Put credentials in headers or fields, not in the URL');
  if (url.protocol !== 'https:' && !(allowPrivate() && url.protocol === 'http:')) throw new OutboundBlockedError('Only https:// addresses are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host) && !allowPrivate()) throw new OutboundBlockedError('Private and local addresses are not allowed');
  if (!isIP(host) && !host.includes('.') && !allowPrivate()) throw new OutboundBlockedError('Use a full public hostname');
  return url;
}

const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
    if (err) return callback(err, '', 4);
    const usable = allowPrivate() ? addresses : addresses.filter((a) => isPublicAddress(a.address));
    if (!usable.length) return callback(new OutboundBlockedError(`${hostname} resolves to a private address`), '', 4);
    if (options.all) return (callback)(null, usable);
    return callback(null, usable[0].address, usable[0].family);
  });
};

/** Agents to pass to axios for tenant-controlled URLs (keep-alive keeps per-SMS latency low). */
export const guardedHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 50, lookup: guardedLookup });
export const guardedHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 20, lookup: guardedLookup });
