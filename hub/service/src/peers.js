// @ts-check
/**
 * Router keys on this hub's WireGuard interface.
 *
 * NetPort sends its list with a version, in parts, and says how many routers there are in all. Only a
 * list that arrived whole may remove anything:
 *   - keys NetPort cancelled go at once;
 *   - keys NetPort does not know go only when a NetPort owner switched that on, and more than 5% of
 *     this hub's routers (or an empty list) waits until a person confirmed those very keys.
 * A list without a version (an older NetPort) only ever adds, as before.
 */
import { inTunnel, isWgKey } from './validate.js';

const MAX_REMOVED_SHARE = 0.05;
/** A router that registered moments ago may be missing from a list that was read before it. */
const NEW_KEY_MS = 15 * 60_000;

/** @typedef {{ publicKey: string, tunnelIp: string | null }} Peer */

export class Peers {
  /**
   * @param {{ wg: (args: string[]) => Promise<string>, save: () => Promise<void>, cidr: string,
   *   now?: () => number, log?: (level: string, msg: string, extra?: object) => void }} o
   */
  constructor(o) {
    this.wg = o.wg;
    this.save = o.save;
    this.cidr = o.cidr;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => {});
    /** Version of the last list that arrived whole. */
    this.version = 0;
    /** @type {{ version: number, parts: Map<number, Peer[]> } | null} */
    this.incoming = null;
    /** @type {Map<string, number>} */
    this.added = new Map();
  }

  /** @returns {Promise<Map<string, string | null>>} key → tunnel address (null: may connect, but has no address yet) */
  async present() {
    const out = await this.wg(['allowed-ips']);
    const rows = out.split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r.length > 1);
    return new Map(rows.map(([key, ...ips]) => [key, ips[0] === '(none)' ? null : ips.join(',').replace(/\/32$/, '')]));
  }

  /** @param {string} key @param {string} ip */
  put(key, ip) {
    return this.wg(['peer', key, 'allowed-ips', `${ip}/32`]);
  }

  drop(key) {
    return this.wg(['peer', key, 'remove']);
  }

  remember(key) {
    const now = this.now();
    for (const [k, at] of this.added) if (now - at > NEW_KEY_MS) this.added.delete(k);
    this.added.set(key, now);
  }

  /** @returns {Promise<[number, any]>} */
  async add({ publicKey, tunnelIp, nasId }) {
    if (!isWgKey(publicKey) || !inTunnel(tunnelIp, this.cidr)) return [400, { error: 'publicKey and an in-tunnel tunnelIp are required' }];
    this.remember(publicKey);
    // Key change: the old key must go.
    for (const [old, ip] of await this.present()) if (ip === tunnelIp && old !== publicKey) await this.drop(old);
    await this.put(publicKey, tunnelIp);
    await this.save();
    this.log('info', 'peer added', { tunnelIp, nasId });
    return [200, { ok: true }];
  }

  /**
   * A key that still has to be proven: the router can complete a connection with it, but no address
   * belongs to it, so nothing it sends is accepted and no other router is disturbed.
   * @returns {Promise<[number, any]>}
   */
  async probe({ publicKey }) {
    if (!isWgKey(publicKey)) return [400, { error: 'publicKey required' }];
    this.remember(publicKey);
    if (!(await this.present()).has(publicKey)) {
      await this.wg(['peer', publicKey, 'allowed-ips', '']);
      await this.save();
    }
    return [200, { ok: true }];
  }

  /** @returns {Promise<[number, any]>} */
  async remove({ publicKey }) {
    if (!isWgKey(publicKey)) return [400, { error: 'publicKey required' }];
    await this.drop(publicKey);
    this.added.delete(publicKey);
    await this.save();
    return [200, { ok: true }];
  }

  /** Read only: who may connect here and who did. No private or shared keys. @returns {Promise<[number, any]>} */
  async report() {
    const seen = new Map((await this.wg(['latest-handshakes'])).split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r.length > 1).map(([k, t]) => [k, Number(t)]));
    const peers = [...(await this.present())].map(([publicKey, tunnelIp]) => {
      const t = seen.get(publicKey) ?? 0;
      return { publicKey, tunnelIp, handshakeAt: t > 0 ? new Date(t * 1000).toISOString() : null };
    });
    return [200, { peers, listVersion: this.version || null }];
  }

  /** @returns {Promise<[number, any]>} */
  async sync(body) {
    const peers = Array.isArray(body.peers) ? body.peers : null;
    if (!peers || !peers.every((p) => isWgKey(p?.publicKey) && inTunnel(p?.tunnelIp, this.cidr))) return [400, { error: 'peers: [{ publicKey, tunnelIp }] is required' }];
    const list = body.list;
    if (list && !(Number.isInteger(list.version) && Number.isInteger(list.part) && Number.isInteger(list.parts) && Number.isInteger(list.total) && list.part >= 0 && list.part < list.parts)) return [400, { error: 'list: version, part, parts and total are required' }];
    if (list && list.version < this.version) return [409, { error: 'a newer list was already loaded', listVersion: this.version }];

    const have = await this.present();
    const keyOf = new Map([...have].filter(([, ip]) => ip).map(([key, ip]) => [ip, key]));
    let added = 0;
    for (const p of peers) {
      if (have.get(p.publicKey) === p.tunnelIp) continue;
      const old = keyOf.get(p.tunnelIp);
      if (old && old !== p.publicKey) {
        await this.drop(old);
        have.delete(old);
      }
      await this.put(p.publicKey, p.tunnelIp);
      have.set(p.publicKey, p.tunnelIp);
      keyOf.set(p.tunnelIp, p.publicKey);
      added++;
    }
    const result = { ok: true, added };
    const whole = list ? this.collect(list, peers) : null;
    if (whole) Object.assign(result, await this.tidy(whole, body, have));
    if (added || result.removed?.length) await this.save();
    if (added) this.log('info', 'peers synced', { added });
    return [200, result];
  }

  /** The whole list once every part is here and the count is right; null until then. */
  collect(list, peers) {
    if (this.incoming?.version !== list.version) this.incoming = { version: list.version, parts: new Map() };
    this.incoming.parts.set(list.part, peers);
    if (this.incoming.parts.size < list.parts) return null;
    const all = [...this.incoming.parts.values()].flat();
    this.incoming = null;
    if (all.length !== list.total) {
      this.log('warn', 'router list does not add up: nothing removed', { got: all.length, total: list.total });
      return null;
    }
    this.version = list.version;
    return all;
  }

  /** What a whole list lacks. @param {Peer[]} all @param {Map<string, string | null>} have */
  async tidy(all, body, have) {
    const keys = (v) => new Set(Array.isArray(v) ? v.filter(isWgKey) : []);
    const wanted = new Set(all.map((p) => p.publicKey));
    const [cancelled, probes, confirmed] = [keys(body.cancelled), keys(body.probes), keys(body.confirmed)];
    /** @type {Peer[]} */
    const removed = [];
    const size = have.size;
    const take = async (publicKey) => {
      removed.push({ publicKey, tunnelIp: have.get(publicKey) ?? null });
      await this.drop(publicKey);
      have.delete(publicKey);
    };
    for (const k of [...have.keys()]) if (cancelled.has(k) && !wanted.has(k)) await take(k);
    const now = this.now();
    const unknown = [...have.keys()].filter((k) => !wanted.has(k) && !probes.has(k) && now - (this.added.get(k) ?? -Infinity) > NEW_KEY_MS);
    const tooMany = !all.length || unknown.length > size * MAX_REMOVED_SHARE;
    const held = !unknown.every((k) => confirmed.has(k)) && (body.removeUnknown !== true || tooMany);
    if (!held) for (const k of unknown) await take(k);
    if (removed.length) this.log('warn', 'router keys removed', { removed });
    return { complete: true, listVersion: this.version, removed, unknown: held ? unknown.map((k) => ({ publicKey: k, tunnelIp: have.get(k) ?? null })) : [] };
  }
}
