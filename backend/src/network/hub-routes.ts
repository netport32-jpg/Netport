import { env } from '../config/env';

/**
 * Which hub to talk to (§4.1). Every router keeps a tunnel to every hub, so any hub can reach
 * it. The one that last worked for a router goes first, and a hub that did not answer goes to
 * the back of the queue for a while instead of costing every call a timeout.
 */
const DOWN_MS = 30_000;
const downUntil = new Map<string, number>();
const lastGood = new Map<string, string>();
const MAX_REMEMBERED = 10_000;

const clean = (u: string) => u.replace(/\/$/, '');

export function hubUrls(): string[] {
  return [...new Set([env.VPN_RELAY_URL, ...env.ROUTER_HUBS.map((h) => h.controlUrl)].filter((u): u is string => !!u).map(clean))];
}

/** The hub's name in ROUTER_HUBS; a control address that is not listed there belongs to the first one. */
export function hubName(url: string): string {
  return env.ROUTER_HUBS.find((h) => h.controlUrl && clean(h.controlUrl) === url)?.name ?? env.ROUTER_HUBS[0]?.name ?? 'hub';
}

export function hubsFor(router: string, now = Date.now()): string[] {
  const good = lastGood.get(router);
  const rank = (u: string) => ((downUntil.get(u) ?? 0) > now ? 2 : 0) + (u === good ? 0 : 1);
  return hubUrls().sort((a, b) => rank(a) - rank(b));
}

export function hubFailed(url: string, now = Date.now()) {
  downUntil.set(url, now + DOWN_MS);
}

export function hubWorked(url: string, router?: string) {
  downUntil.delete(url);
  if (!router) return;
  if (lastGood.size >= MAX_REMEMBERED) lastGood.clear();
  lastGood.set(router, url);
}
