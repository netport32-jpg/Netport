import { HubClient } from '../src/network/hub.client';
import { auth, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

const PUBKEY = 'kQ9z' + 'B'.repeat(39) + '=';

/** "Paste one line" router onboarding: wizard → one-time script → registration → heartbeats. */
describe('Router onboarding (one-line script)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let addPeer: jest.SpyInstance;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    addPeer = jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
  });
  afterAll(async () => ctx?.close());

  const tokenFrom = (command: string) => /\/r\/([A-Za-z0-9_-]+)\.rsc/.exec(command)![1];
  // The heartbeat call lives inside the stored script source, so its quotes are escaped.
  const agentFrom = (script: string) => /\/r\/heartbeat\\?" http-method=post http-header-field=\\?"Authorization: Bearer ([A-Za-z0-9_-]+),/.exec(script)![1];

  async function createRouter(t: TenantFixture, body: Record<string, unknown> = {}) {
    const site = await ctx.http().post('/network/sites').set(auth(t.ownerToken)).send({ name: `Site ${Math.random()}`, kind: 'tower', county: 'Nairobi' }).expect(201);
    const res = await ctx
      .http()
      .post('/network/routers')
      .set(auth(t.ownerToken))
      .send({ name: 'Kasarani POP', siteId: site.body.id, role: 'both', mode: 'radius', ...body })
      .expect(201);
    return res.body as { router: { id: string; tunnelIp: string; onboarding: string; status: string }; command: string; expiresAt: string };
  }

  it('exposes setup info with defaults for each role', async () => {
    const res = await ctx.http().get('/network/routers/setup-info').set(auth(a.ownerToken)).expect(200);
    expect(res.body.available).toBe(true);
    expect(res.body.defaults.both.pppoe.poolCidr).toBe('10.20.0.0/16');
    expect(res.body.defaults.hotspot.pppoe).toBeNull();
  });

  it('runs the full journey, and every token is single-use', async () => {
    const created = await createRouter(a);
    expect(created.router.onboarding).toBe('pending');
    expect(created.router.tunnelIp).toMatch(/^10\.64\.\d+\.\d+$/);
    expect(created.command).toMatch(/^\/tool fetch url="http:\/\/localhost:3000\/r\/[A-Za-z0-9_-]{22}\.rsc" dst-path=np\.rsc; :delay 1s; \/import np\.rsc; \/file remove np\.rsc$/);
    const token = tokenFrom(created.command);
    const id = created.router.id;

    let status = await ctx.http().get(`/network/routers/${id}/onboarding`).set(auth(a.ownerToken)).expect(200);
    expect(status.body.checks.map((c: { done: boolean }) => c.done)).toEqual([false, false, false]);

    // Router downloads the script (once).
    const script = await ctx.http().get(`/r/${token}.rsc`).expect(200);
    expect(script.headers['content-type']).toMatch(/text\/plain/);
    expect(script.headers['cache-control']).toBe('no-store');
    expect(script.text).toContain(`/ip address add address="${created.router.tunnelIp}/16" interface="np-wg"`);
    expect(script.text).toContain('/radius add address="10.64.0.1"');
    const replay = await ctx.http().get(`/r/${token}.rsc`).expect(410);
    expect(replay.text).toMatch(/^:error "NetPort: /);

    // Router registers its tunnel key; the hub is told to accept it.
    await ctx.http().post('/r/register').set('Authorization', `Bearer ${token}`).send({ publicKey: PUBKEY, version: '7.19.2 (stable)', board: 'CCR2004-1G-12S+2XS', serial: 'HE10ABCDEF' }).expect(201);
    expect(addPeer).toHaveBeenCalledWith(expect.objectContaining({ tenantId: a.tenantId, nasId: id, publicKey: PUBKEY, tunnelIp: created.router.tunnelIp }));
    await ctx.http().post('/r/register').set('Authorization', `Bearer ${token}`).send({ publicKey: PUBKEY }).expect(410);

    // Heartbeats with the agent token minted into the script.
    const agent = agentFrom(script.text);
    await ctx.http().post('/r/heartbeat').set('Authorization', `Bearer ${agent}`).send({ uptime: '2d03:04:05', cpu: 7, freeMemory: 812_000_000, version: '7.19.2 (stable)', pppoe: 42, hotspot: 17, arch: 'arm64', freeHdd: 90_000_000, totalHdd: 128_000_000, firmware: '7.18', firmwareUpgrade: '7.19.2', channel: 'stable', script: 2 }).expect(201);
    const throttled = await ctx.http().post('/r/heartbeat').set('Authorization', `Bearer ${agent}`).send({ cpu: 9 }).expect(201);
    expect(throttled.body.throttled).toBe(true);
    await ctx.http().post('/r/heartbeat').set('Authorization', 'Bearer not-a-real-agent-token-xx').send({}).expect(401);

    status = await ctx.http().get(`/network/routers/${id}/onboarding`).set(auth(a.ownerToken)).expect(200);
    expect(status.body.checks.every((c: { done: boolean }) => c.done)).toBe(true);
    expect(status.body.onboarding).toBe('adopted');
    expect(status.body.router).toMatchObject({ board: 'CCR2004-1G-12S+2XS', serial: 'HE10ABCDEF', online: true });
    expect(status.body.lastSample).toMatchObject({ cpuLoad: 7, uptimeSeconds: 2 * 86400 + 3 * 3600 + 4 * 60 + 5, activePppoe: 42, activeHotspot: 17 });
    // Update-centre facts; a later heartbeat without them keeps the last values.
    const facts = (await ctx.admin.query('select facts from nas_devices where id = $1', [id])).rows[0].facts;
    expect(facts).toEqual({ architecture: 'arm64', freeHddBytes: 90_000_000, totalHddBytes: 128_000_000, firmwareCurrent: '7.18', firmwareUpgrade: '7.19.2', updateChannel: 'stable', scriptVersion: 2 });

    const { rows } = await ctx.admin.query('select count(*)::int as n from router_heartbeats where nas_id = $1', [id]);
    expect(rows[0].n).toBe(1);
  });

  it('re-issuing a setup link kills the previous one', async () => {
    const created = await createRouter(a, { role: 'pppoe', mode: 'api' });
    const first = tokenFrom(created.command);
    const again = await ctx.http().post(`/network/routers/${created.router.id}/onboarding-token`).set(auth(a.ownerToken)).expect(201);
    await ctx.http().get(`/r/${first}.rsc`).expect(410);
    const script = await ctx.http().get(`/r/${tokenFrom(again.body.command)}.rsc`).expect(200);
    expect(script.text).not.toContain('/radius add');
    expect(script.text).not.toContain('/ip hotspot profile');
  });

  it('rejects an invalid network design with field-level issues', async () => {
    const res = await ctx
      .http()
      .post('/network/routers')
      .set(auth(a.ownerToken))
      .send({ name: 'Bad', role: 'both', networkConfig: { pppoe: { interface: 'bridge1', poolCidr: '10.64.0.0/20' }, hotspot: { interface: 'bridge1', poolCidr: '10.50.0.0/22' } } })
      .expect(422);
    expect(res.body.error).toBe('NETWORK_CONFIG_INVALID');
    const messages = (res.body.details.issues as { message: string }[]).map((i) => i.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(/overlaps the NetPort tunnel range/), expect.stringMatching(/different interfaces/)]));
  });

  it('keeps routers and sites isolated between ISPs', async () => {
    const created = await createRouter(a);
    await ctx.http().get(`/network/routers/${created.router.id}/onboarding`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().post(`/network/routers/${created.router.id}/onboarding-token`).set(auth(b.ownerToken)).expect(404);
    const sitesB = await ctx.http().get('/network/sites').set(auth(b.ownerToken)).expect(200);
    expect(sitesB.body.data).toEqual([]);
    // B cannot attach a router to A's site.
    const sitesA = await ctx.http().get('/network/sites').set(auth(a.ownerToken)).expect(200);
    await ctx.http().post('/network/routers').set(auth(b.ownerToken)).send({ name: 'Sneaky', role: 'pppoe', siteId: sitesA.body.data[0].id }).expect(404);
  });

  it('serves a hotspot login page that hands MikroTik variables to the hosted portal', async () => {
    const created = await createRouter(a, { role: 'hotspot' });
    const res = await ctx.http().get(`/r/portal/${created.router.id}/login.html`).expect(200);
    expect(res.text).toContain(`/hotspot/${created.router.id}?mac=$(mac-esc)&ip=$(ip)&login=$(link-login-only-esc)`);
  });
});
