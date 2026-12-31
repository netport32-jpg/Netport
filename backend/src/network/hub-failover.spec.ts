import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { env } from '../config/env';
import { MikrotikRest } from './adapters';
import { HttpHubClient } from './hub.client';
import { hubFailed, hubsFor, hubWorked } from './hub-routes';

interface Fake {
  url: string;
  calls: string[];
  bodies: string[];
  reply: (method: string, path: string) => [number, unknown];
  server: Server;
}

async function fakeHub(): Promise<Fake> {
  const f: Fake = { url: '', calls: [], bodies: [], reply: () => [200, { ok: true, acked: true }], server: null as never };
  f.server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', () => {
      f.bodies.push(raw);
      f.calls.push(`${req.method} ${req.url}`);
      const [status, body] = f.reply(req.method!, req.url!);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', r));
  f.url = `http://127.0.0.1:${(f.server.address() as AddressInfo).port}`;
  return f;
}

const kill = (h: Fake) =>
  new Promise<void>((r) => {
    h.server.close(() => r());
    h.server.closeAllConnections();
  });

describe('two hubs', () => {
  const saved = { relay: env.VPN_RELAY_URL, hubs: env.ROUTER_HUBS };
  let a: Fake;
  let b: Fake;
  let n = 0;
  /** A fresh router each time, so "last hub that worked" starts empty. */
  const target = () => ({ host: `10.64.1.${++n}`, port: 80, useTls: false, username: 'np-api', password: 'x' });
  const req = () => ({ tunnelIp: `10.64.2.${++n}`, secret: 's'.repeat(16), username: 'jane' });

  beforeEach(async () => {
    [a, b] = [await fakeHub(), await fakeHub()];
    env.VPN_RELAY_URL = a.url;
    env.ROUTER_HUBS = [a, b].map((h, i) => ({ name: `hub-${i + 1}`, host: 'h.test', port: 51820, publicKey: 'A'.repeat(43) + '=', tunnelIp: `10.64.0.${i + 1}`, controlUrl: h.url }));
  });
  afterEach(async () => {
    env.VPN_RELAY_URL = saved.relay;
    env.ROUTER_HUBS = saved.hubs;
    await Promise.all([kill(a), kill(b)]);
  });

  it('registers a router on both, and is content with one', async () => {
    const hub = new HttpHubClient();
    const peer = { tenantId: 't', nasId: 'n', publicKey: 'k', tunnelIp: '10.64.0.11' };
    await hub.addPeer(peer);
    expect([a.calls, b.calls]).toEqual([['POST /hub/peers'], ['POST /hub/peers']]);
    await kill(a);
    await hub.addPeer(peer);
    await kill(b);
    await expect(hub.addPeer(peer)).rejects.toThrow('No hub accepted');
  });

  it('a disconnect clears the cached login everywhere and falls over to the other hub', async () => {
    const hub = new HttpHubClient();
    a.reply = (_m, p) => [200, p === '/hub/disconnect' ? { acked: false } : { ok: true }];
    expect(await hub.disconnect(req())).toEqual({ ok: true, acked: true });
    expect(a.calls).toEqual(['POST /hub/forget', 'POST /hub/disconnect']);
    expect(b.calls).toEqual(['POST /hub/forget', 'POST /hub/disconnect']);
    await kill(a);
    expect((await hub.disconnect(req())).acked).toBe(true);
    await kill(b);
    await expect(hub.disconnect(req())).rejects.toThrow();
  });

  it.each<[string, unknown, unknown, boolean | undefined]>([
    ['one router refusal is an answer', { acked: false, answered: false }, { acked: false, answered: true }, true],
    ['silence on both', { acked: false, answered: false }, { acked: false, answered: false }, false],
    ['silence on one, an older hub on the other', { acked: false, answered: false }, { acked: false }, undefined],
    ['a refusal on one, an older hub on the other', { acked: false }, { acked: false, answered: true }, true],
    ['two older hubs', { acked: false }, { acked: false }, undefined],
  ])('tells whether the router replied: %s', async (_name, fromA, fromB, answered) => {
    const hub = new HttpHubClient();
    a.reply = () => [200, fromA];
    b.reply = () => [200, fromB];
    expect(await hub.disconnect(req())).toEqual({ acked: false, answered });
    expect(await hub.coa({ ...req(), rateLimit: '5M/5M' })).toEqual({ acked: false, answered });
  });

  it('passes on a confirmation, and leaves out a hub that is down', async () => {
    const hub = new HttpHubClient();
    a.reply = () => [200, { acked: true, answered: true }];
    expect(await hub.disconnect(req())).toEqual({ acked: true, answered: true });
    a.reply = () => [200, { acked: false, answered: false }];
    await kill(b);
    expect(await hub.disconnect(req())).toEqual({ acked: false, answered: false });
  });

  it('repeats a write on the second hub only when the router surely did not get it', async () => {
    b.reply = () => [200, { ret: '*1' }];
    a.reply = () => [504, { error: 'Router unreachable', sent: true }];
    await expect(new MikrotikRest(target()).post('/ppp/secret', {})).rejects.toThrow(/unreachable/i);
    expect(b.calls).toHaveLength(0);
    a.reply = () => [504, { error: 'Router unreachable', sent: false }];
    await expect(new MikrotikRest(target()).post('/ppp/secret', {})).resolves.toEqual({ ret: '*1' });
    a.reply = () => [504, { error: 'Router unreachable', sent: true }];
    await expect(new MikrotikRest(target()).get('/system/identity')).resolves.toEqual({ ret: '*1' });
    // The router's own "no" is an answer, not a reason to ask again.
    a.reply = () => [400, { detail: 'failure: already have such name' }];
    const before = b.calls.length;
    await expect(new MikrotikRest(target()).get('/ppp/secret')).rejects.toThrow(/already have/);
    expect(b.calls).toHaveLength(before);
  });

  it('remembers what worked and skips a hub that is down for a while', () => {
    hubWorked(b.url, '10.64.9.9');
    expect(hubsFor('10.64.9.9')[0]).toBe(b.url);
    hubFailed(b.url);
    expect(hubsFor('10.64.9.9')[0]).toBe(a.url);
    expect(hubsFor('10.64.9.9', Date.now() + 31_000)[0]).toBe(b.url);
  });

  it('sends the whole list with a version to both, and takes an answer from an older hub', async () => {
    const hub = new HttpHubClient();
    const key = 'K'.repeat(43) + '=';
    a.reply = () => [200, { ok: true, added: 0 }];
    b.reply = () => [200, { ok: true, added: 0, complete: true, removed: [], unknown: [] }];
    const got: [string, unknown][] = [];
    const list = { version: 7, cancelled: [key], probes: [], cleanupOf: (name: string) => ({ removeUnknown: name === 'hub-2', confirmed: [] }), onResult: (name: string, r: { complete?: boolean }) => void got.push([name, !!r.complete]) };
    expect(await hub.syncPeers([{ publicKey: 'k', tunnelIp: '10.64.0.11' }], list)).toBe(2);
    expect(got.sort()).toEqual([['hub-1', false], ['hub-2', true]]);
    // Cancelled keys must reach the hubs even when no router is left.
    expect(await hub.syncPeers([], list)).toBe(2);
    expect(JSON.parse(b.bodies.at(-1)!)).toEqual({ peers: [], list: { version: 7, part: 0, parts: 1, total: 0 }, cancelled: [key], probes: [], removeUnknown: true, confirmed: [] });
  });

  it('knows a hub that cannot check keys from one that is down', async () => {
    const hub = new HttpHubClient();
    a.reply = () => [404, {}];
    b.reply = () => [404, {}];
    expect(await hub.probe('k')).toBe(false);
    expect((await hub.reports()).map((r) => r.state)).toEqual(['old', 'old']);
    await kill(b);
    await expect(hub.probe('k')).rejects.toThrow();
    a.reply = () => [200, { peers: [] }];
    expect(await hub.probe('k')).toBe(true);
    expect((await hub.reports()).map((r) => r.state)).toEqual(['ok', 'down']);
    expect(await hub.dropKey('k')).toEqual(['hub-1']);
  });

  it('reports the health of each hub', async () => {
    a.reply = () => [200, { ok: true, api: false }];
    await kill(b);
    expect(await new HttpHubClient().health()).toEqual([
      { name: 'hub-1', ok: true, api: false },
      { name: 'hub-2', ok: false, api: null },
    ]);
  });
});
