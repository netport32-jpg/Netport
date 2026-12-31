import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { hashPassword } from '../src/auth/passwords';
import { env } from '../src/config/env';
import { RouterOnboardingService } from '../src/network/router-onboarding.service';
import { RouterIdentityService } from '../src/radius/router-identity.service';
import { auth, createCustomer, createTestContext, nextTotp, PASSWORD, setupTenant, stepUp, totpSecrets, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };
const PROVEN = 'NetPort-Tunnel-IP';
const NOWHERE = '10.99.99.99';

const rad = (attrs: Record<string, string | number | undefined>) =>
  Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== undefined).map(([k, v]) => [k, { type: typeof v === 'number' ? 'integer' : 'string', value: [v] }]));

let keys = 0;
const newKey = () => `${Buffer.from(`key-${process.pid}-${Date.now()}-${++keys}`).toString('base64').replace(/=/g, '').padEnd(43, 'A').slice(0, 43)}=`;

/** What a hub does with keys. `old`: the version that could only add. */
class FakeHub {
  peers = new Map<string, string | null>();
  connected = new Set<string>();
  old = false;
  down = false;
  lists: any[] = [];
  url = '';
  private server!: Server;

  async start() {
    this.server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => {
        const [status, body] = this.down ? [503, {}] : this.answer(`${req.method} ${req.url}`, raw ? JSON.parse(raw) : {});
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop = () => new Promise<void>((r) => { this.server.close(() => r()); this.server.closeAllConnections(); });

  private put(key: string, ip: string) {
    for (const [k, at] of this.peers) if (at === ip && k !== key) this.peers.delete(k);
    this.peers.set(key, ip);
  }

  private answer(route: string, b: any): [number, unknown] {
    if (route === 'POST /hub/peers') return this.put(b.publicKey, b.tunnelIp), [200, { ok: true }];
    if (route === 'DELETE /hub/peers') return this.peers.delete(b.publicKey), [200, { ok: true }];
    if (route === 'PUT /hub/peers') {
      this.lists.push(b);
      for (const p of b.peers) this.put(p.publicKey, p.tunnelIp);
      if (this.old || !b.list) return [200, { ok: true, added: 0 }];
      for (const k of b.cancelled) this.peers.delete(k);
      const wanted = new Set([...b.peers.map((p: any) => p.publicKey), ...b.probes]);
      const unknown = [...this.peers].filter(([k]) => !wanted.has(k)).map(([publicKey, tunnelIp]) => ({ publicKey, tunnelIp }));
      const go = b.removeUnknown || unknown.every((u) => b.confirmed.includes(u.publicKey));
      if (go) for (const u of unknown) this.peers.delete(u.publicKey);
      return [200, { ok: true, complete: true, removed: go ? unknown : [], unknown: go ? [] : unknown }];
    }
    if (this.old) return [404, { error: 'not found' }];
    if (route === 'POST /hub/peers/probe') return this.peers.has(b.publicKey) || this.peers.set(b.publicKey, null), [200, { ok: true }];
    if (route === 'GET /hub/peers') return [200, { peers: [...this.peers].map(([publicKey, tunnelIp]) => ({ publicKey, tunnelIp, handshakeAt: this.connected.has(publicKey) ? new Date().toISOString() : null })), listVersion: null }];
    return [404, {}];
  }
}

describe('Which router is speaking', () => {
  const saved = env.ROUTER_HUBS;
  const hub = new FakeHub();
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let root: { token: string; email: string };

  const as = (t: TenantFixture) => auth(t.ownerToken);
  const one = async (sql: string, ...args: unknown[]) => (await ctx.admin.query(sql, args)).rows[0];
  const nas = (id: string) => one('select * from nas_devices where id = $1', id);
  const sync = () => ctx.app.get(RouterOnboardingService).syncHubs();
  const report = async (t: TenantFixture, id: string) => (await ctx.http().get('/network/router-identity').set(as(t)).expect(200)).body.routers.find((r: any) => r.id === id);
  const setMode = (t: TenantFixture, mode: string) => ctx.http().put(`/platform/router-identity/isps/${t.tenantId}`).set(auth(root.token)).send({ mode });
  /** Straight to the setting: the conditions for switching it on have their own test. */
  const force = (t: TenantFixture, mode: 'watch' | 'enforce') =>
    ctx.admin.query(`insert into router_identity_settings (tenant_id, mode) values ($1, $2) on conflict (tenant_id) do update set mode = $2, watch_until = null`, [t.tenantId, mode]);
  const today = async (id: string) => {
    await ctx.app.get(RouterIdentityService).flush();
    const r = await one('select matched::int, unknown_address::int, other_router::int, missing::int, refused::int from router_identity_daily where nas_id = $1', id);
    return r ?? { matched: 0, unknown_address: 0, other_router: 0, missing: 0, refused: 0 };
  };

  const tokenOf = (command: string) => /\/r\/([A-Za-z0-9_-]+)\.rsc/.exec(command)![1];
  const agentOf = (script: string) => /\/r\/heartbeat\\?" http-method=post http-header-field=\\?"Authorization: Bearer ([A-Za-z0-9_-]+),/.exec(script)![1];
  const register = (token: string, publicKey: string) => ctx.http().post('/r/register').set('Authorization', `Bearer ${token}`).send({ publicKey, version: '7.19.2', board: 'hEX' });
  const beat = (agent: string) => ctx.http().post('/r/heartbeat').set('Authorization', `Bearer ${agent}`).send({ cpu: 5 });

  async function router(t: TenantFixture, key: string | null = newKey()) {
    const made = await ctx.http().post('/network/routers').set(as(t)).send({ name: uniq('Router '), role: 'pppoe', mode: 'radius' }).expect(201);
    const r = { id: made.body.router.id as string, ip: made.body.router.tunnelIp as string, key: key ?? '', agent: '' };
    const token = tokenOf(made.body.command);
    r.agent = agentOf((await ctx.http().get(`/r/${token}.rsc`).expect(200)).text);
    if (key) {
      await register(token, key).expect(201);
      hub.connected.add(key);
    }
    return r;
  }
  async function newLink(t: TenantFixture, id: string) {
    const res = await ctx.http().post(`/network/routers/${id}/onboarding-token`).set(as(t)).expect(201);
    const token = tokenOf(res.body.command);
    return { token, script: (await ctx.http().get(`/r/${token}.rsc`).expect(200)).text };
  }
  async function login(t: TenantFixture, nasId: string) {
    const username = uniq('ppp');
    const c = await createCustomer(ctx, t, t.planId);
    await ctx.http().post(`/customers/${c.id}/credit`).set(as(t)).send({ amount: t.planPrice, note: 'cash' }).expect(201);
    await ctx.http().post('/network/service-accounts').set(as(t)).send({ customerId: c.id, nasId, type: 'pppoe', username, password: 'S3cret-pw' }).expect(201);
    return username;
  }

  const secret = async (ip: string, proven?: string) => (await ctx.http().get('/radius/client').query({ ip, ...(proven ? { proven } : {}) }).set(HUB)).status;
  const authorize = async (user: string, claimed: string | undefined, proven?: string) => {
    const res = await ctx.http().post('/radius/authorize').set(HUB).send(rad({ 'NAS-IP-Address': claimed, [PROVEN]: proven, 'User-Name': user })).expect(200);
    return res.body['control:Cleartext-Password'] ? 'accepted' : 'refused';
  };
  const start = (claimed: string, proven: string | undefined, sid: string, kind = 'Start', secs = 0) =>
    rad({ 'NAS-IP-Address': claimed, [PROVEN]: proven, 'User-Name': 'someone', 'Acct-Session-Id': sid, 'Acct-Status-Type': kind, 'Acct-Session-Time': secs });
  const single = async (claimed: string, proven: string | undefined, sid: string) => {
    await ctx.http().post('/radius/accounting').set(HUB).send(start(claimed, proven, sid)).expect(204);
    return ((await one('select nas_id from radius_sessions where acct_session_id = $1', sid))?.nas_id ?? null) as string | null;
  };
  const batch = async (events: unknown[]) => (await ctx.http().post('/radius/accounting/batch').set(HUB).send({ events: events.map((attrs) => ({ attrs })) }).expect(200)).body;

  beforeAll(async () => {
    await hub.start();
    env.ROUTER_HUBS = [{ ...saved[0], name: 'hub-1', controlUrl: hub.url }];
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    const email = `${uniq('root')}@netport.test`;
    await ctx.admin.query(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const res = await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200);
    const enrol = await ctx.http().post('/auth/login/enroll/totp').send({ challenge: res.body.challenge }).expect(200);
    const done = await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge: res.body.challenge, factorId: enrol.body.factorId, code: nextTotp(enrol.body.secret) }).expect(200);
    totpSecrets.set(email, enrol.body.secret);
    root = { token: done.body.accessToken, email };
    await stepUp(ctx, root.token, email);
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    await stepUp(ctx, b.ownerToken, b.ownerEmail);
  });
  beforeEach(() => {
    hub.old = false;
    hub.down = false;
  });
  afterAll(async () => {
    await ctx?.close();
    env.ROUTER_HUBS = saved;
    await hub.stop();
  });

  describe('proof on every path', () => {
    let ra: Awaited<ReturnType<typeof router>>;
    let ra2: Awaited<ReturnType<typeof router>>;
    let rb: Awaited<ReturnType<typeof router>>;
    let user: string;
    beforeAll(async () => {
      [ra, ra2, rb] = [await router(a), await router(a), await router(b)];
      user = await login(a, ra.id);
    });
    afterEach(async () => {
      await force(a, 'watch');
      await force(b, 'watch');
      await ctx.app.get(RouterIdentityService).flush();
      await ctx.admin.query('delete from router_identity_daily');
    });

    it('watch: answers exactly as before and records what it saw', async () => {
      expect(await authorize(user, ra.ip, ra.ip)).toBe('accepted');
      expect(await authorize(user, ra.ip)).toBe('accepted'); // a hub that was not updated yet
      expect(await authorize(user, ra.ip, rb.ip)).toBe('accepted');
      expect(await authorize(user, NOWHERE, ra.ip)).toBe('refused');
      expect([await secret(ra.ip), await secret(ra.ip, ra.ip), await secret(NOWHERE, NOWHERE)]).toEqual([200, 200, 404]);
      expect(await single(ra.ip, undefined, uniq('w'))).toBe(ra.id);
      expect(await single(ra.ip, rb.ip, uniq('w'))).toBe(ra.id);
      const sid = uniq('w');
      await single(ra.ip, ra.ip, sid);
      expect(await batch([start(ra.ip, undefined, sid, 'Interim-Update', 60), start(ra.ip, ra.ip, sid, 'Interim-Update', 90)])).toEqual({ updated: 2, single: 0 });
      expect(await today(ra.id)).toEqual({ matched: 4, unknown_address: 1, other_router: 0, missing: 4, refused: 0 });
      expect(await today(rb.id)).toEqual({ matched: 0, unknown_address: 0, other_router: 2, missing: 0, refused: 0 });
    });

    it('enforce: the proven router works', async () => {
      await force(a, 'enforce');
      expect(await authorize(user, ra.ip, ra.ip)).toBe('accepted');
      expect(await authorize(user, undefined, ra.ip)).toBe('accepted');
      expect(await secret(ra.ip, ra.ip)).toBe(200);
      const sid = uniq('e');
      expect(await single(ra.ip, ra.ip, sid)).toBe(ra.id);
      expect(await batch([start(ra.ip, ra.ip, sid, 'Interim-Update', 60)])).toEqual({ updated: 1, single: 0 });
      expect((await one('select session_seconds s from radius_sessions where acct_session_id = $1', sid)).s).toBe(60);
    });

    it('enforce: an address of no router is accepted as the proven router', async () => {
      await force(a, 'enforce');
      expect(await authorize(user, NOWHERE, ra.ip)).toBe('accepted');
      const sid = uniq('u');
      expect(await single(NOWHERE, ra.ip, sid)).toBe(ra.id);
      expect(await batch([start(NOWHERE, ra.ip, sid, 'Interim-Update', 60)])).toEqual({ updated: 1, single: 0 });
      expect(await today(ra.id)).toMatchObject({ unknown_address: 3, refused: 0 });
    });

    it.each(['the ISP of the router that is named', 'the ISP of the router that speaks'])("enforce by %s: another router's address is refused", async (who) => {
      await force(who.endsWith('named') ? a : b, 'enforce');
      expect(await authorize(user, ra.ip, rb.ip)).toBe('refused');
      expect(await secret(ra.ip, rb.ip)).toBe(404);
      expect(await single(ra.ip, rb.ip, uniq('o'))).toBeNull();
      const sid = uniq('o');
      await single(ra.ip, ra.ip, sid);
      expect(await batch([start(ra.ip, rb.ip, sid, 'Interim-Update', 999), start(ra.ip, rb.ip, uniq('o'), 'Stop')])).toEqual({ updated: 0, single: 0, refused: 2 });
      expect((await one('select session_seconds s from radius_sessions where acct_session_id = $1', sid)).s).toBe(0);
      expect(await today(rb.id)).toMatchObject({ other_router: 5, refused: 5 });
    });

    it("enforce: also between two routers of one ISP", async () => {
      await force(a, 'enforce');
      expect(await authorize(user, ra.ip, ra2.ip)).toBe('refused');
      expect(await single(ra.ip, ra2.ip, uniq('s'))).toBeNull();
    });

    it('enforce: without proof, or with a proof that is not one clear address, refused', async () => {
      await force(a, 'enforce');
      expect(await authorize(user, ra.ip)).toBe('refused');
      expect(await authorize(user, ra.ip, NOWHERE)).toBe('refused');
      expect(await secret(ra.ip)).toBe(404);
      expect(await single(ra.ip, undefined, uniq('m'))).toBeNull();
      expect(await batch([start(ra.ip, undefined, uniq('m'), 'Interim-Update', 5)])).toEqual({ updated: 0, single: 0, refused: 1 });
      const two = { ...rad({ 'NAS-IP-Address': ra.ip, 'User-Name': user }), [PROVEN]: { type: 'ipaddr', value: [ra.ip, rb.ip] } };
      const res = await ctx.http().post('/radius/authorize').set(HUB).send(two).expect(200);
      expect(res.body['control:Cleartext-Password']).toBeUndefined();
    });

    it('one ISP enforcing changes nothing for another', async () => {
      await force(a, 'enforce');
      expect(await secret(rb.ip)).toBe(200);
      expect(await single(rb.ip, undefined, uniq('x'))).toBe(rb.id);
    });

    it('a hub that starts gets the whole list, with the hub token only', async () => {
      await ctx.http().get('/radius/peers').expect(401);
      const { body } = await ctx.http().get('/radius/peers').set(HUB).expect(200);
      expect(body.list).toEqual({ version: expect.any(Number), part: 0, parts: 1, total: body.peers.length });
      for (const r of [ra, rb]) expect(body.peers).toContainEqual({ publicKey: r.key, tunnelIp: r.ip });
    });
  });

  describe('switching it on', () => {
    it('only after 7 proven days with nothing unexplained; back to watch is always possible, with a time limit', async () => {
      const t = await setupTenant(ctx);
      const r = await router(t);
      await beat(r.agent).expect(201);
      await sync();
      const day = (ago: number, column: string) =>
        ctx.admin.query(`insert into router_identity_daily (nas_id, day, tenant_id, ${column}) values ($1, current_date - $2::int, $3, 5) on conflict (nas_id, day) do update set ${column} = 5`, [r.id, ago, t.tenantId]);
      const blockers = async () => (await setMode(t, 'enforce').expect(422)).body.details.blockers as string[];
      expect(await blockers()).toEqual(expect.arrayContaining([expect.stringMatching(/needs 7 days/)]));
      await day(9, 'matched');
      await day(1, 'matched');
      await day(1, 'missing');
      expect(await blockers()).toEqual([expect.stringMatching(/without proof/)]);
      await ctx.admin.query('update router_identity_daily set missing = 0, other_router = 2 where nas_id = $1', [r.id]);
      expect(await blockers()).toEqual([expect.stringMatching(/another router's address/)]);
      await ctx.admin.query('update router_identity_daily set other_router = 0 where nas_id = $1', [r.id]);
      await ctx.admin.query(`update router_hubs set reported_at = now() - interval '2 hours'`);
      expect(await blockers()).toEqual([expect.stringMatching(/has not sent a router report/)]);
      await sync();
      await setMode(t, 'enforce').expect(200);
      expect(await secret(r.ip)).toBe(404);
      await setMode(t, 'watch').expect(200);
      expect(await secret(r.ip)).toBe(200);
      const s = await one('select watch_until from router_identity_settings where tenant_id = $1', t.tenantId);
      expect(Math.round((s.watch_until.getTime() - Date.now()) / 3_600_000)).toBe(72);
    });

    it('is for NetPort owners only', async () => {
      await ctx.http().put(`/platform/router-identity/isps/${a.tenantId}`).set(as(a)).send({ mode: 'watch' }).expect(403);
      await ctx.http().get('/platform/router-identity').set(as(a)).expect(403);
    });
  });

  describe('one key, one router', () => {
    it("refuses another ISP's key and leaves that router alone", async () => {
      const owner = await router(a);
      const other = await router(b, null);
      const { token } = await newLink(b, other.id);
      expect((await register(token, owner.key).expect(409)).body.error).toBe('ROUTER_KEY_TAKEN');
      expect(hub.peers.get(owner.key)).toBe(owner.ip);
      expect(await nas(owner.id)).toMatchObject({ wg_public_key: owner.key, onboarding: 'registered', last_error: null });
      expect(await nas(other.id)).toMatchObject({ wg_public_key: null, needs_new_key: true });
      // The next setup link makes the router create a key of its own.
      const again = await newLink(b, other.id);
      expect(again.script).toContain('/interface wireguard remove [find where comment~"^np:wg:"]');
      const key = newKey();
      await register(again.token, key).expect(201);
      expect(await nas(other.id)).toMatchObject({ wg_public_key: key, needs_new_key: false, last_error: null });
    });

    it('the same router may run its setup again with the key it has', async () => {
      const r = await router(a);
      const { token, script } = await newLink(a, r.id);
      expect(script).not.toContain('/interface wireguard remove');
      await register(token, r.key).expect(201);
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key });
    });

    it('a new key counts only after a hub saw the router connect with it', async () => {
      const r = await router(a);
      const { token, script } = await newLink(a, r.id);
      const key = newKey();
      await register(token, key).expect(201);
      expect([hub.peers.get(r.key), hub.peers.get(key)]).toEqual([r.ip, null]);
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key });
      await sync();
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key });
      hub.connected.add(key);
      await beat(agentOf(script)).expect(201);
      expect(await nas(r.id)).toMatchObject({ wg_public_key: key, tunnel_ip: r.ip });
      expect(hub.peers.get(key)).toBe(r.ip);
      // The key that was replaced is finished everywhere.
      await sync();
      expect(hub.peers.has(r.key)).toBe(false);
      await register((await newLink(a, r.id)).token, r.key).expect(409);
    });

    it('a new key that never connects is given up', async () => {
      const r = await router(a);
      const key = newKey();
      await register((await newLink(a, r.id)).token, key).expect(201);
      await ctx.admin.query(`update router_credentials set registered_at = now() - interval '31 minutes' where public_key = $1`, [key]);
      hub.down = true;
      await sync();
      expect((await one('select status from router_credentials where public_key = $1', key)).status).toBe('pending'); // the hub could not say
      hub.down = false;
      await sync();
      expect(await one('select status, cancel_reason from router_credentials where public_key = $1', key)).toEqual({ status: 'cancelled', cancel_reason: 'not_connected' });
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key, needs_new_key: true });
      expect([hub.peers.get(r.key), hub.peers.has(key)]).toEqual([r.ip, false]);
    });

    it('takes over keys that the previous version registered during an update', async () => {
      const [known, fresh] = [await router(a), await router(a, null)];
      const [changed, first] = [newKey(), newKey()];
      await ctx.admin.query('update nas_devices set wg_public_key = $2 where id = $1', [known.id, changed]);
      await ctx.admin.query('update nas_devices set wg_public_key = $2 where id = $1', [fresh.id, first]);
      await sync();
      for (const [id, key] of [[known.id, changed], [fresh.id, first]]) {
        expect((await one(`select public_key from router_credentials where nas_id = $1 and status = 'active'`, id)).public_key).toBe(key);
        expect(hub.peers.has(key)).toBe(true);
      }
    });

    it('a hub that was not updated yet: setup, a new key and the list work as before', async () => {
      hub.old = true;
      const r = await router(a);
      const key = newKey();
      await register((await newLink(a, r.id)).token, key).expect(201);
      expect(await nas(r.id)).toMatchObject({ wg_public_key: key });
      expect(hub.peers.get(key)).toBe(r.ip);
      expect(await sync()).toMatchObject({ hubs: 1 });
      expect((await ctx.http().post(`/network/routers/${r.id}/new-keys`).set(as(a)).expect(422)).body.error).toBe('HUB_CANNOT_PROVE');
    });
  });

  describe('changing and cancelling keys', () => {
    const change = async (t: TenantFixture, id: string) => {
      const res = await ctx.http().post(`/network/routers/${id}/new-keys`).set(as(t)).expect(201);
      const token = tokenOf(res.body.command);
      const script = (await ctx.http().get(`/r/${token}.rsc`).expect(200)).text;
      return { token, script, ip: /address="(10\.64\.\d+\.\d+)\/16"/.exec(script)![1], agent: /npNew "([^"]+)"/.exec(script)![1] };
    };

    it('moves the router to a second set, and ends the first after 24 hours', async () => {
      const r = await router(a);
      const user = await login(a, r.id);
      await force(a, 'enforce');
      const next = await change(a, r.id);
      expect(next.ip).not.toBe(r.ip);
      const key = newKey();
      await register(next.token, key).expect(201);
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key, tunnel_ip: r.ip });
      expect([hub.peers.get(r.key), hub.peers.get(key)]).toEqual([r.ip, next.ip]);
      expect((await report(a, r.id)).change).toMatchObject({ state: 'pending' });

      hub.connected.add(key);
      await beat(next.agent).expect(201);
      const now = await nas(r.id);
      expect(now).toMatchObject({ wg_public_key: key, tunnel_ip: next.ip });
      expect(now.host).toBe(next.ip);
      // Both sets speak for this router until the old one ends, each only for itself.
      await beat(r.agent).expect(201);
      for (const ip of [r.ip, next.ip]) {
        expect(await authorize(user, ip, ip)).toBe('accepted');
        expect(await secret(ip, ip)).toBe(200);
      }
      expect(await authorize(user, r.ip, next.ip)).toBe('accepted');

      await ctx.admin.query(`update router_credentials set ends_at = now() - interval '1 minute' where public_key = $1`, [r.key]);
      expect(await secret(r.ip, r.ip)).toBe(404);
      await sync();
      expect(hub.peers.has(r.key)).toBe(false);
      await beat(r.agent).expect(401);
      expect(await secret(next.ip, next.ip)).toBe(200);
      await force(a, 'watch');
    });

    it('a request proven from the new address is proof enough', async () => {
      const r = await router(a);
      const next = await change(a, r.id);
      await register(next.token, newKey()).expect(201);
      expect(await secret(next.ip, next.ip)).toBe(200);
      for (let i = 0; i < 40 && (await nas(r.id)).tunnel_ip !== next.ip; i++) await new Promise((f) => setTimeout(f, 50));
      expect((await nas(r.id)).tunnel_ip).toBe(next.ip);
    });

    it('a change can be stopped, and the router stays as it was', async () => {
      const r = await router(a);
      const next = await change(a, r.id);
      const key = newKey();
      await register(next.token, key).expect(201);
      await ctx.http().delete(`/network/routers/${r.id}/new-keys`).set(as(a)).expect(200);
      expect([hub.peers.get(r.key), hub.peers.has(key)]).toEqual([r.ip, false]);
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key, tunnel_ip: r.ip });
      expect(await secret(next.ip, next.ip)).toBe(404);
      await beat(r.agent).expect(201);
    });

    it('a blocked router is out at once, and each hub is shown until it confirms', async () => {
      const r = await router(a);
      const user = await login(a, r.id);
      hub.down = true;
      await ctx.http().post(`/network/routers/${r.id}/block`).set(as(a)).expect(201);
      expect((await report(a, r.id)).blocked.hubs).toEqual([{ name: 'hub-1', confirmed: false }]);
      expect(await secret(r.ip, r.ip)).toBe(404);
      expect(await authorize(user, r.ip, r.ip)).toBe('refused');
      expect(await single(r.ip, r.ip, uniq('b'))).toBeNull();
      await beat(r.agent).expect(401);
      hub.down = false;
      await sync();
      expect(hub.peers.has(r.key)).toBe(false);
      expect(await report(a, r.id)).toMatchObject({ state: 'blocked', blocked: { hubs: [{ name: 'hub-1', confirmed: true }] } });
      // Only a new link with a new key brings it back.
      await register((await newLink(a, r.id)).token, r.key).expect(409);
      const link = await newLink(a, r.id);
      expect(link.script).toContain('/interface wireguard remove [find where comment~"^np:wg:"]');
      await register(link.token, newKey()).expect(201);
      expect(await nas(r.id)).toMatchObject({ blocked_at: null, needs_new_key: false });
      expect(await secret(r.ip, r.ip)).toBe(200);
      await beat(agentOf(link.script)).expect(201);
    });

    it("another ISP can neither change, stop nor block, nor see the router", async () => {
      const r = await router(a);
      await ctx.http().post(`/network/routers/${r.id}/new-keys`).set(as(b)).expect(404);
      await ctx.http().delete(`/network/routers/${r.id}/new-keys`).set(as(b)).expect(404);
      await ctx.http().post(`/network/routers/${r.id}/block`).set(as(b)).expect(404);
      expect(await report(b, r.id)).toBeUndefined();
      expect(await nas(r.id)).toMatchObject({ wg_public_key: r.key, blocked_at: null });
    });

    it('a removed router leaves no working key', async () => {
      const r = await router(a);
      hub.down = true;
      await ctx.http().delete(`/network/nas/${r.id}`).set(as(a)).expect(200);
      hub.down = false;
      await sync();
      expect(hub.peers.has(r.key)).toBe(false);
      expect((await one('select status from router_credentials where public_key = $1', r.key)).status).toBe('cancelled');
    });
  });

  describe("NetPort's list and the hub's", () => {
    it('unknown keys stay until an owner confirms those very keys', async () => {
      const stranger = newKey();
      hub.peers.set(stranger, '10.64.200.1');
      await sync();
      expect(hub.peers.has(stranger)).toBe(true);
      const view = async () => (await ctx.http().get('/platform/router-identity').set(auth(root.token)).expect(200)).body.hubs[0];
      expect((await view()).unknownKeys).toContainEqual({ publicKey: stranger, tunnelIp: '10.64.200.1' });
      const confirm = (publicKeys: string[]) => ctx.http().post('/platform/router-identity/hubs/hub-1/confirm-removal').set(auth(root.token)).send({ publicKeys });
      expect((await confirm([newKey()]).expect(400)).body.error).toBe('KEY_NOT_LISTED');
      await confirm((await view()).unknownKeys.map((k: any) => k.publicKey)).expect(201);
      await sync();
      expect(hub.peers.has(stranger)).toBe(false);
      const after = await view();
      expect(after).toMatchObject({ unknownKeys: [], confirmedKeys: [], cleanup: false });
      expect(after.removedKeys).toContainEqual(expect.objectContaining({ publicKey: stranger }));
    });

    it('compares each router with the hub', async () => {
      const [ok, silent, gone, moved] = [await router(a), await router(a), await router(a), await router(a)];
      hub.connected.delete(silent.key);
      await sync();
      expect((await report(a, ok.id)).state).toBe('match');
      expect((await report(a, silent.id)).state).toBe('never_connected');
      hub.peers.delete(gone.key);
      hub.peers.set(moved.key, '10.64.201.1');
      const { RouterKeysService } = await import('../src/network/router-keys.service');
      const { HubClient } = await import('../src/network/hub.client');
      await ctx.app.get(RouterKeysService).takeReports(await ctx.app.get(HubClient).reports());
      expect((await report(a, gone.id)).state).toBe('missing_on_hub');
      expect((await report(a, moved.id)).state).toBe('different');
      await sync();
      expect((await report(a, gone.id)).state).toBe('match');
    });
  });

  describe('the migration on data that already has doubles', () => {
    it('runs again safely, changes no router, and shows the double', async () => {
      const first = await router(a);
      const second = await router(b);
      // As it could be before keys were unique: two routers with one key.
      await ctx.admin.query('delete from router_credentials where nas_id = any($1)', [[first.id, second.id]]);
      await ctx.admin.query(`update nas_devices set wg_public_key = $2, last_heartbeat_at = case when id = $3 then now() end where id = any($1)`, [[first.id, second.id], first.key, first.id]);
      const before = (await ctx.admin.query('select * from nas_devices order by id')).rows;
      const warnings: string[] = [];
      const note = (n: { message?: string }) => warnings.push(n.message ?? '');
      const client = await ctx.admin.connect();
      client.on('notice', note);
      try {
        for (const part of readFileSync(resolve(__dirname, '../drizzle/0049_router_identity.sql'), 'utf8').split('--> statement-breakpoint')) await client.query(part);
      } finally {
        client.off('notice', note);
        client.release();
      }
      expect((await ctx.admin.query('select * from nas_devices order by id')).rows).toEqual(before);
      expect(warnings.join('\n')).toMatch(/router\(s\) share a tunnel key/);
      expect((await one('select nas_id from router_credentials where public_key = $1', first.key)).nas_id).toBe(first.id);
      expect((await report(b, second.id)).state).toBe('duplicate');

      // Both keep working. When the first moves on, the second keeps the key it uses.
      await sync();
      expect(hub.peers.has(first.key)).toBe(true);
      const key = newKey();
      await register((await newLink(a, first.id)).token, key).expect(201);
      hub.connected.add(key);
      await sync();
      expect(await nas(first.id)).toMatchObject({ wg_public_key: key });
      expect(await one('select nas_id, tenant_id, status from router_credentials where public_key = $1', first.key)).toEqual({ nas_id: second.id, tenant_id: b.tenantId, status: 'active' });
      await sync();
      expect(hub.peers.get(first.key)).toBe(second.ip);
    });
  });
});
