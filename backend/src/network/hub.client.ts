import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';
import { hubFailed, hubsFor, hubUrls, hubWorked } from './hub-routes';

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

/**
 * Control plane for the WireGuard hubs: registers / removes router peers, RADIUS disconnects.
 * The hub service (hub/ in this repo) exposes these endpoints behind VPN_RELAY_TOKEN.
 */
export abstract class HubClient {
  abstract readonly enabled: boolean;
  /** Succeeds when at least one hub took the peer; `syncPeers` brings the others up to date. */
  abstract addPeer(peer: HubPeer): Promise<void>;
  abstract removePeer(peer: Pick<HubPeer, 'publicKey' | 'nasId'>): Promise<void>;
  /** Makes sure every hub has all of these peers. Returns how many hubs answered. */
  abstract syncPeers(peers: Pick<HubPeer, 'publicKey' | 'tunnelIp'>[]): Promise<number>;
  /** RADIUS Disconnect-Request (RFC 5176) to a router; the next login is decided afresh. */
  abstract disconnect(req: DisconnectRequest): Promise<{ acked: boolean }>;
  /** RADIUS CoA-Request: new speed / session limit for a live session, without dropping it. */
  abstract coa(req: CoaRequest): Promise<{ acked: boolean }>;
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

  private async call<T = unknown>(hub: string, method: 'POST' | 'DELETE' | 'PUT', path: string, body: unknown, timeoutMs = env.ROUTER_HTTP_TIMEOUT_MS): Promise<T> {
    let res: Response;
    try {
      res = await fetch(hub + path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.VPN_RELAY_TOKEN ?? ''}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      hubFailed(hub);
      throw err;
    }
    if (!res.ok) throw new Error(`Hub ${method} ${path} failed: HTTP ${res.status}`);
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

  async syncPeers(peers: Pick<HubPeer, 'publicKey' | 'tunnelIp'>[]) {
    const hubs = hubUrls();
    const ok = await Promise.allSettled(
      hubs.map(async (h) => {
        for (let i = 0; i < peers.length; i += SYNC_CHUNK) await this.call(h, 'PUT', '/hub/peers', { peers: peers.slice(i, i + SYNC_CHUNK) }, 60_000);
      }),
    );
    ok.forEach((r, i) => {
      if (r.status === 'rejected') this.logger.warn({ hub: hubs[i], err: (r.reason as Error).message }, 'Hub peer sync failed');
    });
    return ok.filter((r) => r.status === 'fulfilled').length;
  }

  private async radius(path: '/hub/disconnect' | '/hub/coa', req: DisconnectRequest | CoaRequest): Promise<{ acked: boolean }> {
    if (this.lab(path)) return { acked: false };
    const hubs = hubsFor(req.tunnelIp);
    // Every hub may hold a cached "yes" for this login: drop it before the session goes.
    if (hubs.length > 1) await this.everywhere('POST', '/hub/forget', { tunnelIp: req.tunnelIp, username: req.username }, FORGET_TIMEOUT_MS);
    let failure: Error | null = null;
    let answered = false;
    for (const hub of hubs) {
      try {
        const r = await this.call<{ acked: boolean }>(hub, 'POST', path, req);
        answered = true;
        if (r.acked) {
          hubWorked(hub, req.tunnelIp);
          return r;
        }
      } catch (err) {
        failure = err as Error;
      }
    }
    if (!answered && failure) throw failure;
    return { acked: false };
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
        const name = env.ROUTER_HUBS.find((h) => h.controlUrl?.replace(/\/$/, '') === hub)?.name ?? env.ROUTER_HUBS[0]?.name ?? 'hub';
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
