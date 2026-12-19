import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { encryptSecret } from '../src/common/crypto';
import { env } from '../src/config/env';
import { HubClient } from '../src/network/hub.client';
import { RouterOsReleasesService } from '../src/network/updates/releases.service';
import { RouterUpdatesService } from '../src/network/updates/router-updates.service';
import { auth, createCustomer, createTestContext, enrollTotp, inviteStaff, setupTenant, stepUp, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** A RouterOS v7 REST API that installs updates the way a real router does (it drops the connection). */
class FakeRouter {
  version = '7.24.8';
  latest = '7.25.3';
  channel = 'long-term';
  firmware = { current: '7.24.8', upgrade: '7.24.8' };
  freeHdd = 64 * 1024 * 1024;
  calls: string[] = [];
  server: Server;
  constructor() {
    this.server = createServer((req, res) => this.handle(req, res));
  }
  get port() {
    return (this.server.address() as AddressInfo).port;
  }
  private json(res: ServerResponse, body: unknown) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }
  private handle(req: IncomingMessage, res: ServerResponse) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const path = (req.url ?? '').replace(/^\/rest/, '');
      this.calls.push(`${req.method} ${path}`);
      if (req.method === 'GET' && path === '/system/resource') return this.json(res, { version: `${this.version} (stable)`, 'free-hdd-space': String(this.freeHdd), 'architecture-name': 'arm64' });
      if (req.method === 'POST' && path === '/export') return this.json(res, []);
      if (req.method === 'POST' && path === '/system/package/update/set') {
        this.channel = (JSON.parse(body) as { channel: string }).channel;
        return this.json(res, []);
      }
      if (req.method === 'POST' && path === '/system/package/update/check-for-updates') return this.json(res, []);
      if (req.method === 'GET' && path === '/system/package/update') return this.json(res, { channel: this.channel, 'installed-version': this.version, 'latest-version': this.latest, status: 'New version is available' });
      if (req.method === 'GET' && path === '/system/routerboard') return this.json(res, { 'current-firmware': this.firmware.current, 'upgrade-firmware': this.firmware.upgrade });
      if (req.method === 'POST' && path === '/system/routerboard/upgrade') return this.json(res, []);
      // Install and reboot: the router goes away mid-request.
      if (req.method === 'POST' && (path === '/system/package/update/install' || path === '/system/reboot')) return req.socket.destroy();
      res.writeHead(404).end(JSON.stringify({ detail: 'no such command' }));
    });
  }
}

/** MASTER_PLAN §29.1: release feed, update status, canary + batches, wait for heartbeat, firmware, auto-halt. */
describe('Router update centre (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let feed: Server;
  const routers: FakeRouter[] = [];
  let updates: RouterUpdatesService;
  let feedChangelogFetches = 0;

  beforeAll(async () => {
    feed = createServer((req, res) => {
      const m = /^\/routeros\/(.+)$/.exec(req.url ?? '');
      const file = m?.[1] ?? '';
      const newest: Record<string, string> = { 'NEWESTa7.stable': '7.25.3 1796645366', 'NEWESTa7.long-term': '7.24.8 1796642033', 'NEWESTa7.testing': '7.26beta2 1796700000' };
      if (newest[file]) return res.end(newest[file]);
      if (file.endsWith('/CHANGELOG')) {
        feedChangelogFetches++;
        return res.end(file.startsWith('7.25.3') ? '*) system - improve security measures (includes CVE-2026-99362);\n*) bgp - fix filters;' : '*) bgp - fix filters;');
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => feed.listen(0, '127.0.0.1', r));
    Object.assign(env, { ROUTEROS_RELEASES_URL: `http://127.0.0.1:${(feed.address() as AddressInfo).port}/routeros` });
    for (let i = 0; i < 2; i++) {
      const r = new FakeRouter();
      await new Promise<void>((ok) => r.server.listen(0, '127.0.0.1', ok));
      routers.push(r);
    }
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    updates = ctx.app.get(RouterUpdatesService);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(async () => {
    await ctx.close();
    feed.close();
    for (const r of routers) r.server.close();
  });

  async function router(name: string, version: string, fake?: FakeRouter) {
    const res = await ctx.http().post('/network/routers').set(auth(a.ownerToken)).send({ name, role: 'pppoe', mode: 'radius' }).expect(201);
    const id = res.body.router.id as string;
    await ctx.admin.query(
      `update nas_devices set onboarding = 'adopted', last_heartbeat_at = now(), router_os_version = $2, host = '127.0.0.1', port = $3, use_tls = false,
         api_username = 'np-api', api_password_enc = $4, facts = '{"updateChannel":"stable","scriptVersion":1}'::jsonb where id = $1`,
      [id, `${version} (stable)`, fake?.port ?? 1, encryptSecret('router-pw', a.tenantId)],
    );
    return id;
  }
  const item = async (nasId: string) => (await ctx.admin.query(`select status, step, error, from_version, firmware_from, firmware_to from router_update_items where nas_id = $1 order by created_at desc limit 1`, [nasId])).rows[0];
  const heartbeat = (nasId: string, version: string) => ctx.admin.query(`update nas_devices set router_os_version = $2, last_heartbeat_at = now() + interval '1 second' where id = $1`, [nasId, `${version} (stable)`]);

  it('tracks MikroTik releases and flags security updates, alerting owners once', async () => {
    const releases = ctx.app.get(RouterOsReleasesService);
    const canary = await router('Kasarani core', '7.24.8', routers[0]);
    const other = await router('Ruiru core', '7.24.8', routers[1]);
    await router('Old v6 box', '6.49.10');
    const c = await createCustomer(ctx, a, a.planId);
    await ctx.http().post('/network/service-accounts').set(auth(a.ownerToken)).send({ customerId: c.id, nasId: other, type: 'pppoe', username: `x${Date.now()}`, password: 'Initial-pw1' }).expect(201);

    const fresh = await releases.poll();
    expect(fresh).toEqual(expect.arrayContaining([{ channel: 'stable', version: '7.25.3', security: true }, { channel: 'long-term', version: '7.24.8', security: false }]));
    expect(await releases.poll()).toEqual([]); // nothing new, changelogs not fetched again
    expect(feedChangelogFetches).toBe(3);
    await updates.alertSecurity(fresh);
    const mail = ctx.queue.jobs.find((j) => j.name === 'email' && String(j.data.subject) === 'Security update for 2 routers: RouterOS 7.25.3');
    expect(mail).toBeDefined();

    const ov = await ctx.http().get('/network/updates').set(auth(a.ownerToken)).expect(200);
    expect(ov.body.summary).toMatchObject({ routers: 3, securityUpdate: 2, unsupported: 1, scriptOutdated: 3 });
    expect(ov.body.latest).toMatchObject({ stable: '7.25.3', 'long-term': '7.24.8', testing: '7.26beta2' });
    expect(ov.body.routers.find((r: { id: string }) => r.id === canary)).toMatchObject({ version: '7.24.8', status: 'security_update', latest: '7.25.3', online: true });
    const rel = await ctx.http().get('/network/updates/releases').set(auth(a.ownerToken)).expect(200);
    expect(rel.body.find((r: { version: string }) => r.version === '7.25.3')).toMatchObject({ security: true, cves: ['CVE-2026-99362'] });
    expect((await ctx.http().get('/network/updates/changelog?channel=stable&version=7.25.3').set(auth(a.ownerToken)).expect(200)).body.changelog).toMatch(/CVE-2026-99362/);
  });

  it('updates the canary first, then the rest; waits for the heartbeat and firmware; halts on failure', async () => {
    const ids = (await ctx.admin.query(`select id, name from nas_devices where tenant_id = $1 order by name`, [a.tenantId])).rows as { id: string; name: string }[];
    const [kas, old, ruiru] = [ids.find((r) => r.name === 'Kasarani core')!.id, ids.find((r) => r.name === 'Old v6 box')!.id, ids.find((r) => r.name === 'Ruiru core')!.id];
    const cs = await inviteStaff(ctx, a, 'customer_service');
    await ctx.http().post('/network/updates/runs').set(auth(cs.token)).send({ nasIds: [kas] }).expect(403);
    const body = { nasIds: [kas, ruiru, old], windowStart: null, windowEnd: null, batchSize: 2 };
    // Technicians may roll out, but only right after confirming it is them.
    const tech = await inviteStaff(ctx, a, 'tech_support');
    const noStep = await ctx.http().post('/network/updates/runs').set(auth(tech.token)).send(body).expect(403);
    expect(noStep.body.error).toBe('STEP_UP_REQUIRED');
    await enrollTotp(ctx, tech.token, tech.email);
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    const run = (await ctx.http().post('/network/updates/runs').set(auth(a.ownerToken)).send(body).expect(201)).body;
    expect(run).toMatchObject({ ref: expect.stringMatching(/^UPD-\d+$/), targetVersion: '7.25.3', channel: 'stable', status: 'scheduled' });
    expect(run.items.map((i: { name: string; canary: boolean }) => [i.name, i.canary])).toEqual([
      ['Kasarani core', true], // no customers on it → canary
      ['Ruiru core', false],
    ]);
    expect(run.skipped).toEqual([expect.objectContaining({ name: 'Old v6 box', reason: expect.stringMatching(/major change/) })]);
    // A router can't be in two rollouts at once.
    await ctx.http().post('/network/updates/runs').set(auth(a.ownerToken)).send({ nasIds: [kas], windowStart: null, windowEnd: null }).expect(422);

    // Tick 1: canary pre-checks, exports its config, installs. The other waits.
    await updates.tick();
    expect(await item(kas)).toMatchObject({ status: 'rebooting', from_version: '7.24.8' });
    expect(routers[0].calls).toEqual(expect.arrayContaining(['POST /export', 'POST /system/package/update/set', 'POST /system/package/update/install']));
    expect(routers[0].channel).toBe('stable');
    expect(await item(ruiru)).toMatchObject({ status: 'pending' });

    // Still restarting: nothing changes.
    await updates.tick();
    expect(await item(kas)).toMatchObject({ status: 'rebooting' });

    // Back on 7.25.3 → RouterBOARD firmware is behind → upgrade + reboot.
    routers[0].version = '7.25.3';
    routers[0].firmware.upgrade = '7.25.3';
    await heartbeat(kas, '7.25.3');
    await updates.tick();
    expect(await item(kas)).toMatchObject({ status: 'firmware', firmware_from: '7.24.8', firmware_to: '7.25.3' });
    expect(routers[0].calls).toContain('POST /system/routerboard/upgrade');

    // Firmware done → canary done → the next batch starts in the same tick.
    routers[0].firmware.current = '7.25.3';
    await heartbeat(kas, '7.25.3');
    await updates.tick();
    expect(await item(kas)).toMatchObject({ status: 'done' });
    expect(await item(ruiru)).toMatchObject({ status: 'rebooting' });

    // Ruiru never comes back → failed → rollout halts and its creator hears about it.
    await ctx.admin.query(`update router_update_items set deadline_at = now() - interval '1 minute' where nas_id = $1 and status = 'rebooting'`, [ruiru]);
    await updates.tick();
    expect(await item(ruiru)).toMatchObject({ status: 'failed', error: 'Did not come back within 15 minutes' });
    let d = (await ctx.http().get(`/network/updates/runs/${run.id}`).set(auth(a.ownerToken)).expect(200)).body;
    expect(d).toMatchObject({ status: 'halted', haltReason: 'Router failed: Did not come back within 15 minutes' });
    expect(ctx.queue.jobs.some((j) => j.name === 'email' && String(j.data.subject).startsWith(`${run.ref} stopped`))).toBe(true);

    // Someone looks, resumes: nothing left → done. The failed router stays failed.
    await ctx.http().post(`/network/updates/runs/${run.id}/resume`).set(auth(a.ownerToken)).expect(201);
    await updates.tick();
    d = (await ctx.http().get(`/network/updates/runs/${run.id}`).set(auth(a.ownerToken)).expect(200)).body;
    expect(d.status).toBe('done');
    expect(d.items.map((i: { status: string }) => i.status)).toEqual(['done', 'failed']);

    // Other ISPs see none of it.
    await ctx.http().get(`/network/updates/runs/${run.id}`).set(auth(b.ownerToken)).expect(404);
    expect((await ctx.http().get('/network/updates').set(auth(b.ownerToken)).expect(200)).body.routers).toEqual([]);
  });

  it('waits for the maintenance window and refuses a target the channel no longer offers', async () => {
    const ruiru = (await ctx.admin.query(`select id from nas_devices where tenant_id = $1 and name = 'Ruiru core'`, [a.tenantId])).rows[0].id as string;
    await ctx.admin.query(`update nas_devices set last_heartbeat_at = now() where id = $1`, [ruiru]);
    // A window that is never "now": two hours from the current Nairobi time.
    const hh = (Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 2) % 24;
    const pad = (n: number) => String(n).padStart(2, '0');
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    const later = (await ctx.http().post('/network/updates/runs').set(auth(a.ownerToken)).send({ nasIds: [ruiru], windowStart: `${pad(hh)}:00`, windowEnd: `${pad(hh)}:30` }).expect(201)).body;
    await updates.tick();
    expect((await ctx.http().get(`/network/updates/runs/${later.id}`).set(auth(a.ownerToken)).expect(200)).body).toMatchObject({ status: 'scheduled', windowStart: `${pad(hh)}:00` });
    await ctx.http().post(`/network/updates/runs/${later.id}/cancel`).set(auth(a.ownerToken)).expect(201);
    expect(await item(ruiru)).toMatchObject({ status: 'skipped', step: 'Rollout stopped' });

    // MikroTik moved the channel on between planning and install: never install something unplanned.
    routers[1].latest = '7.25.4';
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    await ctx.http().post('/network/updates/runs').set(auth(a.ownerToken)).send({ nasIds: [ruiru], windowStart: null, windowEnd: null }).expect(201);
    await updates.tick();
    expect(await item(ruiru)).toMatchObject({ status: 'failed', error: 'The stable channel now offers 7.25.4, not 7.25.3. Start a new rollout.' });
  });
});
