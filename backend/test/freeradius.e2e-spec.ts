import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, setupTenant, type TestContext } from './helpers';

/**
 * Real FreeRADIUS (hub/freeradius image) → NetPort API, with radclient acting as a router from
 * its own tunnel address. Opt-in: needs Docker and the `netport-radius:dev` image.
 *   docker build -t netport-radius:dev hub/freeradius
 *   RUN_FREERADIUS_E2E=1 npx jest test/freeradius
 */
const run = process.env.RUN_FREERADIUS_E2E === '1' ? describe : describe.skip;

const NET = 'np-radius-e2e';
const RADIUS_NAME = 'np-radius-e2e-server';
const HUB_IP = '10.64.0.1';
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const quiet = (...args: string[]) => {
  try {
    docker(...args);
  } catch {
    /* already gone */
  }
};

run('FreeRADIUS hub → NetPort API (Docker)', () => {
  let ctx: TestContext;
  let nasIp: string;
  let secret: string;
  const user = `ppp${Date.now()}`;
  const password = 'Pa55-%{exec:id}'; // must be treated literally, never xlat-expanded

  /**
   * radclient from the router's tunnel address; returns its output even when it exits non-zero
   * (reject). Async on purpose: a sync child process would block the in-process API it calls.
   */
  const radclient = async (port: number, kind: 'auth' | 'acct', attrs: string) => {
    try {
      const { stdout } = await promisify(execFile)('docker', [
        'run', '--rm', '--network', NET, '--ip', nasIp, '-e', `A=${attrs}`, '-e', `S=${secret}`,
        '--entrypoint', 'sh', 'netport-radius:dev',
        '-c', `printf '%s' "$A" | radclient -x -t 3 -r 1 -- ${HUB_IP}:${port} ${kind} "$S" 2>&1`,
      ]);
      return stdout;
    } catch (err) {
      return String((err as { stdout?: string }).stdout ?? '');
    }
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    await ctx.app.listen(0, '0.0.0.0');
    const apiPort = (ctx.app.getHttpServer().address() as AddressInfo).port;

    const t = await setupTenant(ctx);
    const router = await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201);
    nasIp = router.body.router.tunnelIp;
    const c = await createCustomer(ctx, t, t.planId);
    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: t.planPrice, note: 'cash' }).expect(201);
    await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId: router.body.router.id, type: 'pppoe', username: user, password }).expect(201);
    const client = await ctx.http().get('/radius/client').query({ ip: nasIp }).set({ Authorization: `Bearer ${process.env.HUB_API_TOKEN}` }).expect(200);
    secret = client.body['control:FreeRADIUS-Client-Secret'].value;

    quiet('rm', '-f', RADIUS_NAME);
    quiet('network', 'rm', NET);
    // Docker takes .1 for its bridge unless told otherwise; the hub needs it.
    docker('network', 'create', '--subnet', '10.64.0.0/16', '--gateway', '10.64.255.254', NET);
    docker(
      'run', '-d', '--name', RADIUS_NAME, '--network', NET, '--ip', HUB_IP,
      '--add-host', 'host.docker.internal:host-gateway',
      '-e', `NETPORT_API_URL=http://host.docker.internal:${apiPort}`,
      '-e', `NETPORT_HUB_TOKEN=${process.env.HUB_API_TOKEN}`,
      '-e', 'ROUTER_TUNNEL_CIDR=10.64.0.0/16',
      'netport-radius:dev',
      ...(process.env.FREERADIUS_DEBUG ? ['radiusd', '-X'] : []),
    );
    for (let i = 0; i < 40 && !docker('logs', RADIUS_NAME).includes('Ready to process requests'); i++) await new Promise((r) => setTimeout(r, 250));
  }, 120_000);

  afterAll(async () => {
     
    if (process.env.FREERADIUS_DEBUG) console.log(docker('logs', RADIUS_NAME).slice(-6000));
    quiet('rm', '-f', RADIUS_NAME);
    quiet('network', 'rm', NET);
    await ctx?.close();
  });

  it('PAP login is accepted with the plan speed and a session limit', async () => {
    const out = await radclient(1812, 'auth', `User-Name = "${user}"\nUser-Password = "${password}"\nNAS-IP-Address = ${nasIp}\nService-Type = Framed-User\n`);
    expect(out).toMatch(/Received Access-Accept/);
    expect(out).toMatch(/Mikrotik-Rate-Limit = "10M\/10M"/);
    expect(out).toMatch(/Session-Timeout = \d+/);
  });

  it('CHAP login is verified by FreeRADIUS against the cleartext NetPort returns', async () => {
    const out = await radclient(1812, 'auth', `User-Name = "${user}"\nCHAP-Password = "${password}"\nNAS-IP-Address = ${nasIp}\n`);
    expect(out).toMatch(/Received Access-Accept/);
  });

  it('a wrong password is rejected', async () => {
    const out = await radclient(1812, 'auth', `User-Name = "${user}"\nUser-Password = "wrong"\nNAS-IP-Address = ${nasIp}\n`);
    expect(out).toMatch(/Received Access-Reject/);
  });

  it('accounting Start reaches NetPort and opens a live session', async () => {
    const out = await radclient(1813, 'acct', `User-Name = "${user}"\nAcct-Status-Type = Start\nAcct-Session-Id = "e2e-1"\nNAS-IP-Address = ${nasIp}\nFramed-IP-Address = 10.20.0.9\n`);
    expect(out).toMatch(/Received Accounting-Response/);
    const { rows } = await ctx.admin.query('select username, framed_ip, stopped_at from radius_sessions where acct_session_id = $1', ['e2e-1']);
    expect(rows[0]).toMatchObject({ username: user, framed_ip: '10.20.0.9', stopped_at: null });
  });
});
