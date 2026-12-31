// @ts-check
/**
 * Hub-local RADIUS cache (MASTER_PLAN §4.1, §11.2). FreeRADIUS asks this process on 127.0.0.1
 * instead of the NetPort API. Normally every question goes to the API; when the API does not
 * answer in time:
 *   - a login it accepted before is accepted again, for as long as that answer was valid;
 *   - a router's shared secret comes from the last answer;
 *   - accounting is kept and sent later with the time it happened.
 * A refusal is never cached as an acceptance, and `forget` drops an answer at once (suspend,
 * plan change). Login answers hold passwords: on disk they are encrypted with a key derived
 * from the hub token.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

const CLIENT_MAX_AGE_S = 7 * 86_400;
/** A cached login is re-checked at least this often once the API is back. */
const STALE_SESSION_S = 3_600;
const MIN_LEFT_S = 60;
const MAX_LOGINS = 100_000;
const MAX_SPOOL = 100_000;
/** Session updates sent in one request. With a million customers online they are most of the traffic. */
const BATCH = 200;
const BATCH_TIMEOUT_MS = 10_000;
/** All the API reads from an update; FreeRADIUS sends much more. */
const KEPT = [
  'NetPort-Tunnel-IP',
  'Acct-Status-Type', 'Acct-Session-Id', 'User-Name', 'NAS-IP-Address', 'Packet-Src-IP-Address', 'Calling-Station-Id', 'Framed-IP-Address',
  'Acct-Session-Time', 'Acct-Input-Octets', 'Acct-Output-Octets', 'Acct-Input-Gigawords', 'Acct-Output-Gigawords',
];
const FAILURES_TO_OPEN = 3;
const OPEN_MS = 5_000;

/** @param {Record<string, any>} attrs @param {string} name */
export function attr(attrs, name) {
  let v = attrs?.[name];
  if (v && typeof v === 'object' && 'value' in v) v = v.value;
  if (Array.isArray(v)) v = v[0];
  return v === undefined || v === null ? undefined : String(v);
}
/** The router: by the tunnel address our FreeRADIUS saw it send from; the rest is what the router says. */
const nasOf = (a) => attr(a, 'NetPort-Tunnel-IP') ?? attr(a, 'NAS-IP-Address') ?? attr(a, 'Packet-Src-IP-Address') ?? '';
const key = (nas, user) => `${nas}\n${user}`;
const replyValue = (body, name) => {
  const v = body?.[name];
  return v && typeof v === 'object' ? v.value : v;
};

export class RadiusProxy {
  /**
   * @param {{ apiUrl: string, token: string, timeoutMs?: number, file?: string | null, secret?: string,
   *   fetchImpl?: typeof fetch, now?: () => number, log?: (level: string, msg: string, extra?: object) => void }} o
   */
  constructor(o) {
    this.apiUrl = o.apiUrl.replace(/\/$/, '');
    this.token = o.token;
    this.timeoutMs = o.timeoutMs ?? 1_200;
    this.file = o.file ?? null;
    this.cipherKey = createHash('sha256').update(`netport-hub-cache:${o.secret ?? o.token}`).digest();
    this.fetch = o.fetchImpl ?? fetch;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => {});
    /** @type {Map<string, { at: number, body: any }>} insertion order = oldest first */
    this.logins = new Map();
    /** @type {Map<string, { at: number, body: any }>} */
    this.clients = new Map();
    /** @type {Map<string, { at: number, body: any }>} */
    this.spool = new Map();
    this.seq = 0;
    this.failures = 0;
    this.openUntil = 0;
    this.dirty = false;
    this.flushing = false;
  }

  get apiUp() {
    return this.failures < FAILURES_TO_OPEN;
  }

  /** Throws when the API is unreachable, slow, or answers with an error of its own. */
  async api(method, path, body, headers = {}, timeoutMs = this.timeoutMs) {
    if (this.failures >= FAILURES_TO_OPEN && this.now() < this.openUntil) throw new Error('circuit open');
    // While it is down, one request at a time may test it; the rest use the cache at once.
    if (this.failures >= FAILURES_TO_OPEN) this.openUntil = this.now() + OPEN_MS;
    try {
      const res = await this.fetch(this.apiUrl + path, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok && res.status !== 404 && res.status !== 400) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (this.failures >= FAILURES_TO_OPEN) this.log('info', 'NetPort API is back');
      this.failures = 0;
      return { status: res.status, body: text ? JSON.parse(text) : {} };
    } catch (e) {
      this.failures++;
      if (this.failures === FAILURES_TO_OPEN) this.log('warn', 'NetPort API unreachable: answering logins from cache', { err: /** @type {Error} */ (e).message });
      if (this.failures >= FAILURES_TO_OPEN) this.openUntil = this.now() + OPEN_MS;
      throw e;
    }
  }

  /**
   * Shared secret of a router. `proven`: FreeRADIUS says this is the address the packet came from.
   * @param {string} ip @param {string} [proven] @returns {Promise<[number, any]>}
   */
  async client(ip, proven) {
    try {
      const r = await this.api('GET', `/radius/client?ip=${encodeURIComponent(ip)}${proven ? `&proven=${encodeURIComponent(proven)}` : ''}`);
      if (r.status === 200) this.put(this.clients, ip, r.body, MAX_LOGINS);
      else if (this.clients.delete(ip)) this.dirty = true;
      return [r.status, r.body];
    } catch {
      const hit = this.clients.get(ip);
      return hit && this.now() - hit.at < CLIENT_MAX_AGE_S * 1000 ? [200, hit.body] : [503, {}];
    }
  }

  /** @param {Record<string, any>} attrs @returns {Promise<[number, any]>} */
  async authorize(attrs) {
    const k = key(nasOf(attrs), (attr(attrs, 'User-Name') ?? '').trim());
    try {
      const r = await this.api('POST', '/radius/authorize', attrs);
      if (r.status === 200 && replyValue(r.body, 'control:Cleartext-Password') !== undefined) this.put(this.logins, k, r.body, MAX_LOGINS);
      else if (this.logins.delete(k)) this.dirty = true;
      return [r.status, r.body];
    } catch {
      const hit = this.logins.get(k);
      const body = hit && this.stale(hit);
      // 503 makes FreeRADIUS stay silent, so the router asks the other hub.
      return body ? [200, body] : [503, {}];
    }
  }

  /** The earlier answer, shortened by the time that passed. Null once the paid time it covered is over. */
  stale(hit) {
    const timeout = Number(replyValue(hit.body, 'reply:Session-Timeout'));
    const left = Math.floor(timeout - (this.now() - hit.at) / 1000);
    if (!Number.isFinite(left) || left < MIN_LEFT_S) return null;
    const old = hit.body['reply:Session-Timeout'];
    const value = Math.min(left, STALE_SESSION_S);
    return { ...hit.body, 'reply:Session-Timeout': old && typeof old === 'object' ? { ...old, value } : value };
  }

  /** Never fails: what the API can't take now is sent later. @param {Record<string, any>} attrs @returns {Promise<[number, any]>} */
  async accounting(attrs) {
    const at = this.now();
    const kind = attr(attrs, 'Acct-Status-Type') ?? '';
    const session = `${nasOf(attrs)}\n${attr(attrs, 'Acct-Session-Id') ?? this.seq++}`;
    // Updates of running sessions can wait for the next `flush`; a login or logout goes at once.
    if (kind === 'Interim-Update') {
      const slim = Object.fromEntries(KEPT.map((k) => [k, attr(attrs, k)]).filter(([, v]) => v !== undefined));
      this.put(this.spool, `${session}\n${kind}`, slim, MAX_SPOOL, at);
      return [204, {}];
    }
    if (kind === 'Stop') this.spool.delete(`${session}\nInterim-Update`);
    try {
      await this.api('POST', '/radius/accounting', attrs);
    } catch {
      // Counters are running totals: only the newest update of a session is worth keeping.
      const k = `${session}\n${kind}`;
      this.spool.delete(k);
      this.put(this.spool, k, attrs, MAX_SPOOL, at);
    }
    return [204, {}];
  }

  /** Sends gathered updates (in batches) and kept accounting, oldest first; stops at the first failure. */
  async flush() {
    if (this.flushing || !this.spool.size) return 0;
    this.flushing = true;
    let sent = 0;
    try {
      const all = [...this.spool];
      for (let i = 0; i < all.length; ) {
        const group = [];
        while (i < all.length && group.length < BATCH && all[i][0].endsWith('\nInterim-Update')) group.push(all[i++]);
        if (group.length) {
          const events = group.map(([, e]) => ({ attrs: e.body, at: new Date(e.at).toISOString() }));
          const r = await this.api('POST', '/radius/accounting/batch', { events }, {}, BATCH_TIMEOUT_MS);
          if (r.status !== 200) throw new Error(`batch refused: HTTP ${r.status}`);
        } else {
          const [, e] = all[i];
          group.push(all[i++]);
          await this.api('POST', '/radius/accounting', e.body, { 'x-netport-event-time': new Date(e.at).toISOString() });
        }
        for (const [k, e] of group) if (this.spool.get(k) === e) this.spool.delete(k);
        this.dirty = true;
        sent += group.length;
      }
    } catch {
      /* still down: next round */
    } finally {
      this.flushing = false;
    }
    if (this.spool.size > 1_000) this.log('warn', 'accounting is waiting', { sent, left: this.spool.size });
    return sent;
  }

  /** Suspend / plan change: the next login must be decided afresh. */
  forget(nas, username) {
    const had = this.logins.delete(key(nas, username));
    if (had) this.dirty = true;
    return had;
  }

  put(map, k, body, max, at = this.now()) {
    map.delete(k);
    map.set(k, { at, body });
    if (map.size > max) map.delete(map.keys().next().value);
    this.dirty = true;
  }

  // ---------------------------------------------------------------- disk (survives a hub reboot during an outage)

  async save() {
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.cipherKey, iv);
    const data = Buffer.concat([c.update(JSON.stringify({ v: 1, logins: [...this.logins], clients: [...this.clients], spool: [...this.spool] }), 'utf8'), c.final()]);
    const tmp = `${this.file}.tmp`;
    try {
      await writeFile(tmp, Buffer.concat([iv, c.getAuthTag(), data]), { mode: 0o600 });
      await rename(tmp, this.file);
    } catch (e) {
      this.dirty = true;
      this.log('warn', 'could not save the login cache', { err: /** @type {Error} */ (e).message });
    }
  }

  async load() {
    if (!this.file) return;
    try {
      const raw = await readFile(this.file);
      const d = createDecipheriv('aes-256-gcm', this.cipherKey, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      const o = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
      this.logins = new Map(o.logins);
      this.clients = new Map(o.clients);
      this.spool = new Map(o.spool);
      this.log('info', 'login cache loaded', { logins: this.logins.size, spool: this.spool.size });
    } catch (e) {
      // First start, or the token was rotated: begin empty.
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') this.log('warn', 'login cache ignored', { err: /** @type {Error} */ (e).message });
    }
  }
}
