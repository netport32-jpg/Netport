// @ts-check
/**
 * NetPort hub control plane. Runs on each hub VPS next to WireGuard and FreeRADIUS.
 *   POST   /hub/peers       { publicKey, tunnelIp }  add/replace a router peer
 *   DELETE /hub/peers       { publicKey }            remove a router peer
 *   POST   /hub/disconnect  { tunnelIp, secret, username }  RADIUS Disconnect-Request (RFC 5176)
 *   POST   /hub/coa         { tunnelIp, secret, username, rateLimit, sessionTimeout? }  CoA-Request: new speed, no drop
 *   PUT    /hub/peers       { peers: [{ publicKey, tunnelIp }] }  make sure all of these are present
 *   POST   /hub/forget      { tunnelIp, username }  drop a cached login (suspend, plan change)
 *   *      /rest/...        relay to a router's RouterOS REST API inside the tunnel
 *   GET    /healthz
 * Auth: `Authorization: Bearer $HUB_TOKEN` on everything except /healthz.
 *
 * A second listener on 127.0.0.1:8788 answers FreeRADIUS (see radius-proxy.js).
 */
import { execFile } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createHash, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { RadiusProxy } from './radius-proxy.js';
import { inTunnel, isPort, isRateLimit, isRestPath, isSecret, isWgKey, radiusString } from './validate.js';

const run = promisify(execFile);
const cfg = {
  token: process.env.HUB_TOKEN ?? '',
  wgInterface: process.env.WG_INTERFACE ?? 'wg0',
  tunnelCidr: process.env.ROUTER_TUNNEL_CIDR ?? '10.64.0.0/16',
  host: process.env.HUB_LISTEN_HOST ?? '127.0.0.1',
  port: Number(process.env.HUB_LISTEN_PORT ?? 8787),
  relayTimeoutMs: Number(process.env.HUB_RELAY_TIMEOUT_MS ?? 10_000),
  maxBody: 1_000_000,
  apiUrl: process.env.NETPORT_API_URL ?? '',
  apiToken: process.env.NETPORT_HUB_TOKEN ?? '',
  radiusPort: Number(process.env.HUB_RADIUS_PORT ?? 8788),
  radiusTimeoutMs: Number(process.env.HUB_RADIUS_TIMEOUT_MS ?? 1_200),
  cacheFile: process.env.HUB_CACHE_FILE || null,
};
if (cfg.token.length < 32) {
  console.error('HUB_TOKEN must be set (>= 32 chars)');
  process.exit(1);
}

const digest = (v) => createHash('sha256').update(v).digest();
const authorized = (req, token = cfg.token) => timingSafeEqual(digest(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''), digest(token));
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
const log = (level, msg, extra = {}) => console.log(JSON.stringify({ level, msg, time: new Date().toISOString(), ...extra }));

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > cfg.maxBody) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

/** Peers currently holding `ip` (key rotation: the old key must go). */
async function peersFor(ip) {
  const { stdout } = await run('wg', ['show', cfg.wgInterface, 'allowed-ips']);
  return stdout
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(([, ips]) => ips?.split(',').some((x) => x === `${ip}/32`))
    .map(([key]) => key);
}

async function persist() {
  await run('wg-quick', ['save', cfg.wgInterface]).catch((e) => log('warn', 'wg-quick save failed', { err: e.message }));
}

async function addPeer(body) {
  const { publicKey, tunnelIp } = body;
  if (!isWgKey(publicKey) || !inTunnel(tunnelIp, cfg.tunnelCidr)) return [400, { error: 'publicKey and an in-tunnel tunnelIp are required' }];
  for (const old of await peersFor(tunnelIp)) {
    if (old !== publicKey) await run('wg', ['set', cfg.wgInterface, 'peer', old, 'remove']);
  }
  await run('wg', ['set', cfg.wgInterface, 'peer', publicKey, 'allowed-ips', `${tunnelIp}/32`]);
  await persist();
  log('info', 'peer added', { tunnelIp, nasId: body.nasId });
  return [200, { ok: true }];
}

/** Puts back peers this hub missed while it was down. Peers it has but the list lacks are left alone. */
async function syncPeers(body) {
  const peers = Array.isArray(body.peers) ? body.peers : null;
  if (!peers || !peers.every((p) => isWgKey(p?.publicKey) && inTunnel(p?.tunnelIp, cfg.tunnelCidr))) return [400, { error: 'peers: [{ publicKey, tunnelIp }] is required' }];
  const { stdout } = await run('wg', ['show', cfg.wgInterface, 'allowed-ips'], { maxBuffer: 16_000_000 });
  const have = new Map(stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r.length > 1).map(([key, ...ips]) => [key, ips.join(',')]));
  const keyOf = new Map([...have].map(([key, ips]) => [ips, key]));
  let added = 0;
  for (const p of peers) {
    const ip = `${p.tunnelIp}/32`;
    if (have.get(p.publicKey) === ip) continue;
    const old = keyOf.get(ip);
    if (old && old !== p.publicKey) await run('wg', ['set', cfg.wgInterface, 'peer', old, 'remove']);
    await run('wg', ['set', cfg.wgInterface, 'peer', p.publicKey, 'allowed-ips', ip]);
    added++;
  }
  if (added) await persist();
  if (added) log('info', 'peers synced', { added });
  return [200, { ok: true, added }];
}

async function forget(body) {
  if (!inTunnel(body.tunnelIp, cfg.tunnelCidr) || typeof body.username !== 'string') return [400, { error: 'tunnelIp and username are required' }];
  return [200, { ok: true, forgotten: proxy?.forget(body.tunnelIp, body.username) ?? false }];
}

async function removePeer(body) {
  if (!isWgKey(body.publicKey)) return [400, { error: 'publicKey required' }];
  await run('wg', ['set', cfg.wgInterface, 'peer', body.publicKey, 'remove']);
  await persist();
  return [200, { ok: true }];
}

/** RFC 5176 request via radclient. Exits non-zero on NAK/timeout; only a missing binary is an error. */
function radclient(kind, body, attributes, ack) {
  return new Promise((resolve) => {
    const child = execFile('radclient', ['-t', '3', '-r', '1', '--', `${body.tunnelIp}:3799`, kind, body.secret], { timeout: 10_000 }, (err, stdout) => {
      if (err && /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') resolve([502, { error: 'radclient is not installed on this hub' }]);
      else resolve([200, { acked: ack.test(String(stdout)) }]);
    });
    child.stdin?.end(attributes.join('\n') + '\n');
  });
}

const target = (body) => isSecret(body.secret) && inTunnel(body.tunnelIp, cfg.tunnelCidr);

async function disconnect(body) {
  const user = radiusString(body.username);
  if (!user || !target(body)) return [400, { error: 'tunnelIp, secret and username are required' }];
  proxy?.forget(body.tunnelIp, body.username);
  return radclient('disconnect', body, [`User-Name = ${user}`], /Disconnect-ACK/);
}

/** Change the speed of a live session without dropping it (MikroTik accepts Mikrotik-Rate-Limit in CoA). */
async function coa(body) {
  const user = radiusString(body.username);
  const timeout = body.sessionTimeout === undefined ? null : Number(body.sessionTimeout);
  if (!user || !target(body) || !isRateLimit(body.rateLimit) || (timeout !== null && !(Number.isInteger(timeout) && timeout > 0 && timeout <= 604_800))) {
    return [400, { error: 'tunnelIp, secret, username and a valid rateLimit are required' }];
  }
  proxy?.forget(body.tunnelIp, body.username);
  const attrs = [`User-Name = ${user}`, `Mikrotik-Rate-Limit = "${body.rateLimit}"`];
  if (timeout !== null) attrs.push(`Session-Timeout = ${timeout}`);
  return radclient('coa', body, attrs, /CoA-ACK/);
}

/** Relay to RouterOS REST inside the tunnel. Target must be a tunnel address (no SSRF). */
function relay(req, res) {
  const host = String(req.headers['x-target-host'] ?? '');
  const port = Number(req.headers['x-target-port'] ?? 80);
  const tls = req.headers['x-target-tls'] === '1';
  const user = String(req.headers['x-target-user'] ?? '');
  const pass = String(req.headers['x-target-password'] ?? '');
  if (!inTunnel(host, cfg.tunnelCidr) || !isPort(port) || !isRestPath(req.url ?? '') || !user) {
    return send(res, 400, { error: 'Target must be a router inside the tunnel and a /rest path' });
  }
  const opts = {
    host,
    port,
    method: req.method,
    path: req.url,
    timeout: cfg.relayTimeoutMs,
    headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` },
    // Inside WireGuard the router's self-signed certificate is expected.
    ...(tls ? { rejectUnauthorized: false } : {}),
  };
  // `sent: false` = the router never got the request, so another hub may safely try it.
  let connected = false;
  const upstream = (tls ? httpsRequest : httpRequest)(opts, (r) => {
    res.writeHead(r.statusCode ?? 502, { 'content-type': r.headers['content-type'] ?? 'application/json' });
    r.pipe(res);
  });
  upstream.on('socket', (s) => s.once(tls ? 'secureConnect' : 'connect', () => (connected = true)));
  upstream.on('timeout', () => upstream.destroy(new Error('Router timed out')));
  upstream.on('error', (e) => {
    if (!res.headersSent) send(res, 504, { error: 'Router unreachable', detail: e.message, sent: connected });
    else res.destroy();
  });
  req.pipe(upstream);
}

const proxy =
  cfg.apiUrl && cfg.apiToken
    ? new RadiusProxy({ apiUrl: cfg.apiUrl, token: cfg.apiToken, secret: cfg.token, timeoutMs: cfg.radiusTimeoutMs, file: cfg.cacheFile, log })
    : null;

const routes = {
  'POST /hub/peers': addPeer,
  'DELETE /hub/peers': removePeer,
  'PUT /hub/peers': syncPeers,
  'POST /hub/forget': forget,
  'POST /hub/disconnect': disconnect,
  'POST /hub/coa': coa,
};

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/healthz') return send(res, 200, { ok: true, api: proxy ? proxy.apiUp : null });
    if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
    if (req.url?.startsWith('/rest')) return relay(req, res);
    const handler = routes[`${req.method} ${req.url}`];
    if (!handler) return send(res, 404, { error: 'not found' });
    const [status, body] = await handler(await readJson(req));
    send(res, status, body);
  } catch (e) {
    log('error', 'request failed', { url: req.url, err: e.message });
    if (!res.headersSent) send(res, e.status ?? 500, { error: e.status ? e.message : 'internal error' });
  }
});
server.requestTimeout = 30_000;
server.listen(cfg.port, cfg.host, () => log('info', 'hub listening', { host: cfg.host, port: cfg.port }));

// ---------------------------------------------------------------- RADIUS cache (FreeRADIUS only, loopback)

if (proxy) {
  await proxy.load();
  const radius = createServer(async (req, res) => {
    try {
      if (!authorized(req, cfg.apiToken)) return send(res, 401, {});
      const url = new URL(req.url ?? '/', 'http://hub');
      let out;
      if (req.method === 'GET' && url.pathname === '/radius/client') out = await proxy.client(url.searchParams.get('ip') ?? '');
      else if (req.method === 'POST' && url.pathname === '/radius/authorize') out = await proxy.authorize(await readJson(req));
      else if (req.method === 'POST' && url.pathname === '/radius/accounting') out = await proxy.accounting(await readJson(req));
      else out = [404, {}];
      if (out[0] === 204) {
        res.writeHead(204);
        return res.end();
      }
      send(res, out[0], out[1]);
    } catch (e) {
      log('error', 'radius request failed', { err: e.message });
      if (!res.headersSent) send(res, e.status ?? 500, {});
    }
  });
  radius.listen(cfg.radiusPort, '127.0.0.1', () => log('info', 'radius cache listening', { port: cfg.radiusPort }));
  setInterval(() => void proxy.flush(), 10_000).unref();
  setInterval(() => void proxy.save(), 30_000).unref();
} else log('warn', 'NETPORT_API_URL / NETPORT_HUB_TOKEN unset: no login cache on this hub');

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await proxy?.save();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3_000).unref();
  });
}
