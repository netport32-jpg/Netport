import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';
import { hubFailed, hubName, hubsFor, hubUrls, hubWorked } from './hub-routes';

export interface HubPeer {
  tenantId: string;
  nasId: string;
  publicKey: string;
  tunnelIp: string;
}

export interface HubHealth {
  name: string;
  ok: boolean;
  /** Whether that hub can reach the NetPort API; null when it doesn't say. */
  api: boolean | null;
}

/** NetPort's complete router list at one moment. */
export interface HubListMeta {
  version: number;
  /** Keys that must be gone from every hub. */
  cancelled: string[];
  /** New keys that may connect to prove themselves, but have no address yet. */
  probes: string[];
  /** Whether this hub may remove keys NetPort doesn't know, and the ones a person confirmed. */
  cleanupOf: (hub: string) => { removeUnknown: boolean; confirmed: string[] };
  onResult: (hub: string, result: HubSyncResult) => void;
}

/** `complete` is missing when the hub runs a version that can only add routers. */
export interface HubSyncResult {
  added?: number;
  complete?: boolean;
  removed?: { publicKey: string; tunnelIp: string | null }[];
  unknown?: { publicKey: string; tunnelIp: string | null }[];
}

export interface RouterReply {
  acked: boolean;
  /** Whether the router replied at all, also with a refusal. Missing: a hub is too old to say. */
  answered?: boolean;
}

export interface HubReport {
  hub: string;
  /** ok: answered. old: this hub has no report yet. down: no answer. */
  state: 'ok' | 'old' | 'down';
  peers: { publicKey: string; tunnelIp: string | null; handshakeAt: string | null }[];
}

/**
 * Control plane for the WireGuard hubs: registers / removes router peers, RADIUS disconnects.
 * The hub service (hub/ in this repo) exposes these endpoints behind VPN_RELAY_TOKEN.
 */
export abstract class HubClient {
  abstract readonly enabled: boolean;
  /** Succeeds when at least one hub took the peer; `syncPeers` brings the others up to date. */
  abstract addPeer(peer: HubPeer): Promise<void>;
  abstract removePeer(peer: Pick<HubPeer, 'publicKey' | 'nasId'>): Promise<void>;
  /** Makes sure every hub has all of these peers, and tells it what else may go. Returns how many hubs answered. */
  abstract syncPeers(peers: Pick<HubPeer, 'publicKey' | 'tunnelIp'>[], list?: HubListMeta): Promise<number>;
  /** Lets a new key connect without an address, to prove it. False: no hub can do that yet. */
  abstract probe(publicKey: string): Promise<boolean>;
  /** Removes a key; returns the names of the hubs where it is gone. */
  abstract dropKey(publicKey: string): Promise<string[]>;
  /** Which keys each hub holds and when they last connected. Read only. */
  abstract reports(): Promise<HubReport[]>;
  /** RADIUS Disconnect-Request (RFC 5176) to a router; the next login is decided afresh. */
  abstract disconnect(req: DisconnectRequest): Promise<RouterReply>;
  /** RADIUS CoA-Request: new speed / session limit for a live session, without dropping it. */
  abstract coa(req: CoaRequest): Promise<RouterReply>;
  abstract health(): Promise<HubHealth[]>;
}

export interface CoaRequest extends DisconnectRequest {
  rateLimit: string;
  sessionTimeout?: number;
}

export interface DisconnectRequest {
  tunnelIp: string;
  secret: string;
  username: string;
}

const HEALTH_TIMEOUT_MS = 3_000;
const FORGET_TIMEOUT_MS = 3_000;
const SYNC_CHUNK = 5_000;

@Injectable()
export class HttpHubClient extends HubClient {
  private readonly logger = new Logger(HttpHubClient.name);
  readonly enabled = hubUrls().length > 0;

  private async call<T = unknown>(hub: string, method: 'GET' | 'POST' | 'DELETE' | 'PUT', path: string, body: unknown, timeoutMs = env.ROUTER_HTTP_TIMEOUT_MS): Promise<T> {
    let res: Response;
    try {
      res = await fetch(hub + path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.VPN_RELAY_TOKEN ?? ''}` },
        body: method === 'GET' ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      hubFailed(hub);
      throw err;
    }
    if (!res.ok) throw Object.assign(new Error(`Hub ${method} ${path} failed: HTTP ${res.status}`), { status: res.status });
    hubWorked(hub);
    return (await res.json()) as T;
  }

  /** The same change on every hub; returns the hubs that took it. */
  private async everywhere(method: 'POST' | 'DELETE' | 'PUT', path: string, body: unknown, timeoutMs?: number): Promise<number> {
    const hubs = hubUrls();
    const results = await Promise.allSettled(hubs.map((h) => this.call(h, method, path, body, timeoutMs)));
    results.forEach((r, i) => {
      if (r.status === 'rejected') this.logger.warn({ hub: hubs[i], path, err: (r.reason as Error).message }, 'Hub did not take a change');
    });
    return results.filter((r) => r.status === 'fulfilled').length;
  }

  private lab(path: string): boolean {
    if (hubUrls().length) return false;
    this.logger.warn({ path }, 'No hub control address set: skipped (lab mode)');
    return true;
  }

  async addPeer(peer: HubPeer) {
    if (this.lab('/hub/peers')) return;
    if (!(await this.everywhere('POST', '/hub/peers', peer))) throw new Error('No hub accepted the router');
  }

  async removePeer(peer: Pick<HubPeer, 'publicKey' | 'nasId'>) {
    if (this.lab('/hub/peers')) return;
    if ((await this.everywhere('DELETE', '/hub/peers', peer)) < hubUrls().length) throw new Error('Not every hub removed the router');
  }

  async probe(publicKey: string) {
    const results = await Promise.allSettled(hubUrls().map((h) => this.call(h, 'POST', '/hub/peers/probe', { publicKey })));
    if (results.some((r) => r.status === 'fulfilled')) return true;
    const errors = results.map((r) => (r as PromiseRejectedResult).reason as Error & { status?: number });
    if (errors.every((e) => e.status === 404)) return false;
    throw new Error('No hub took the new key');
  }

  async dropKey(publicKey: string) {
    const hubs = hubUrls();
    const results = await Promise.allSettled(hubs.map((h) => this.call(h, 'DELETE', '/hub/peers', { publicKey })));
    return hubs.filter((_, i) => results[i].status === 'fulfilled').map(hubName);
  }

  reports(): Promise<HubReport[]> {
    return Promise.all(
      hubUrls().map(async (h): Promise<HubReport> => {
        const hub = hubName(h);
        try {
          return { hub, state: 'ok', peers: (await this.call<{ peers: HubReport['peers'] }>(h, 'GET', '/hub/peers', null)).peers };
        } catch (err) {
          return { hub, state: (err as { status?: number }).status === 404 ? 'old' : 'down', peers: [] };
        }
      }),
    );
  }

  async syncPeers(peers: Pick<HubPeer, 'publicKey' | 'tunnelIp'>[], list?: HubListMeta) {
    const hubs = hubUrls();
    const ok = await Promise.allSettled(
      hubs.map(async (h) => {
        const hub = hubName(h);
        const parts = Math.max(1, Math.ceil(peers.length / SYNC_CHUNK));
        let last: HubSyncResult = {};
        for (let part = 0; part < parts; part++) {
          const body = {
            peers: peers.slice(part * SYNC_CHUNK, (part + 1) * SYNC_CHUNK),
            ...(list ? { list: { version: list.version, part, parts, total: peers.length }, cancelled: list.cancelled, probes: list.probes, ...list.cleanupOf(hub) } : {}),
          };
          last = await this.call<HubSyncResult>(h, 'PUT', '/hub/peers', body, 60_000);
        }
        list?.onResult(hub, last);
      }),
    );
    ok.forEach((r, i) => {
      if (r.status === 'rejected') this.logger.warn({ hub: hubs[i], err: (r.reason as Error).message }, 'Hub peer sync failed');
    });
    return ok.filter((r) => r.status === 'fulfilled').length;
  }

  private async radius(path: '/hub/disconnect' | '/hub/coa', req: DisconnectRequest | CoaRequest): Promise<RouterReply> {
    if (this.lab(path)) return { acked: false };
    const hubs = hubsFor(req.tunnelIp);
    // Every hub may hold a cached "yes" for this login: drop it before the session goes.
    if (hubs.length > 1) await this.everywhere('POST', '/hub/forget', { tunnelIp: req.tunnelIp, username: req.username }, FORGET_TIMEOUT_MS);
    let failure: Error | null = null;
    const replies: (boolean | undefined)[] = [];
    for (const hub of hubs) {
      try {
        const r = await this.call<RouterReply>(hub, 'POST', path, req);
        replies.push(r.answered);
        if (r.acked) {
          hubWorked(hub, req.tunnelIp);
          return r;
        }
      } catch (err) {
        failure = err as Error;
      }
    }
    if (!replies.length && failure) throw failure;
    const answered = replies.includes(true) ? true : replies.includes(undefined) ? undefined : false;
    return { acked: false, answered };
  }

  disconnect(req: DisconnectRequest) {
    return this.radius('/hub/disconnect', req);
  }

  coa(req: CoaRequest) {
    return this.radius('/hub/coa', req);
  }

  health(): Promise<HubHealth[]> {
    return Promise.all(
      hubUrls().map(async (hub) => {
        const name = hubName(hub);
        try {
          const res = await fetch(`${hub}/healthz`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
          const b = (await res.json()) as { ok?: boolean; api?: boolean | null };
          return { name, ok: res.ok && b.ok === true, api: b.api ?? null };
        } catch {
          return { name, ok: false, api: null };
        }
      }),
    );
  }
}
