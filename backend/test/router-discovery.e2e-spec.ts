import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decryptSecret } from '../src/common/crypto';
import { DiscoveryService } from '../src/network/takeover/discovery.service';
import { DISCOVERY_CHUNK_BYTES } from '../src/network/takeover/discovery-script';
import { auth, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

const BASE = readFileSync(join(__dirname, 'fixtures/routeros-thirdparty.rsc'), 'utf8');

/** Pads the export so a chunk boundary falls inside the multi-byte "é" (tests byte-exact reassembly). */
function exportSplittingUtf8(): Buffer {
  const at = Buffer.from(BASE.slice(0, BASE.indexOf('café-pool') + 3), 'utf8').length;
  const pad = `#${'x'.repeat(DISCOVERY_CHUNK_BYTES - at - 3)}\n`; // é's first byte becomes the chunk's last
  const buf = Buffer.from(pad + BASE, 'utf8');
  expect(buf[DISCOVERY_CHUNK_BYTES - 1]).toBe(0xc3);
  return buf;
}

/** Switching from another billing system: discover (read-only) → review → import. */
describe('Router discovery & takeover import', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(async () => ctx?.close());

  const tokenFrom = (command: string) => /\/r\/d\/([A-Za-z0-9_-]+)\.rsc/.exec(command)![1];
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  async function upload(token: string, data: Buffer) {
    const parts: Buffer[] = [];
    for (let o = 0; o < data.length; o += DISCOVERY_CHUNK_BYTES) parts.push(data.subarray(o, o + DISCOVERY_CHUNK_BYTES));
    // Out of order, with one retried part: the server orders by part number and upserts.
    for (const i of [...parts.keys()].reverse()) {
      await ctx.http().post(`/r/discovery/part/${i}/${data.length}`).set(bearer(token)).set('Content-Type', 'application/octet-stream').send(parts[i]).expect(201);
    }
    await ctx.http().post(`/r/discovery/part/0/${data.length}`).set(bearer(token)).set('Content-Type', 'application/octet-stream').send(parts[0]).expect(201);
    await ctx.http().post(`/r/discovery/finish/${parts.length}/${data.length}`).set(bearer(token)).expect(201);
  }

  async function discovered(t: TenantFixture) {
    const created = await ctx.http().post('/network/discoveries').set(auth(t.ownerToken)).send({}).expect(201);
    expect(created.body.command).toMatch(/^\/tool fetch url="http:\/\/localhost:3000\/r\/d\/[A-Za-z0-9_-]{32}\.rsc" dst-path=np-d\.rsc; :delay 1s; \/import np-d\.rsc; \/file remove np-d\.rsc$/);
    const token = tokenFrom(created.body.command);
    const script = await ctx.http().get(`/r/d/${token}.rsc`).expect(200);
    expect(script.headers['cache-control']).toBe('no-store');
    return { id: created.body.discovery.id as string, token, script: script.text };
  }

  it('serves a read-only script once, and rejects bad tokens', async () => {
    const d = await discovered(a);
    expect(d.script).toContain('/export terse show-sensitive file=$file');
    expect(d.script).toContain('/file read file=$name offset=$off chunk-size=$chunk as-value');
    expect(d.script).toContain(`Authorization: Bearer ${d.token}`);
    // Read-only: nothing in the script adds, sets or removes router config (only its own temp file).
    const mutations = d.script.split('\n').filter((l) => /^\s*\/(?!tool fetch|export|file (read|remove|get)|system resource)/.test(l));
    expect(mutations).toEqual([]);
    expect(d.script).not.toMatch(/\/(ppp|ip|interface|radius|user|system scheduler)\b.*\b(add|set|remove)\b/);

    const again = await ctx.http().get(`/r/d/${d.token}.rsc`).expect(410);
    expect(again.text).toMatch(/^:error "NetPort: .*already used/);
    await ctx.http().get('/r/d/not-a-token.rsc').expect(404);
    await ctx.http().post('/r/discovery/part/0/10').set(bearer('x'.repeat(32))).set('Content-Type', 'application/octet-stream').send(Buffer.from('0123456789')).expect(401);
    await ctx.http().post('/r/discovery/part/0/10').set('Content-Type', 'application/octet-stream').send(Buffer.from('0123456789')).expect(401);
    // Oversized chunk / nonsense sizes.
    await ctx.http().post('/r/discovery/part/0/99').set(bearer(d.token)).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(30_000, 1)).expect(413);
    await ctx.http().post('/r/discovery/part/0/999999999').set(bearer(d.token)).set('Content-Type', 'application/octet-stream').send(Buffer.from('a')).expect(400);
  });

  it('reassembles chunks byte-exactly, builds the report and the takeover plan, encrypts the raw export', async () => {
    const d = await discovered(a);
    const data = exportSplittingUtf8();
    await upload(d.token, data);
    // finish is idempotent (router retries).
    await ctx.http().post(`/r/discovery/finish/2/${data.length}`).set(bearer(d.token)).expect(201);

    const res = await ctx.http().get(`/network/discoveries/${d.id}`).set(auth(a.ownerToken)).expect(200);
    expect(res.body.discovery.status).toBe('ready');
    const r = res.body.report;
    expect(r.router.identity).toBe('KasaraniCore');
    expect(r.foreign.map((f: { kind: string }) => f.kind).sort()).toEqual(['hotspot_portal', 'radius', 'router_user', 'scheduler', 'vpn', 'walled_garden']);
    expect(r.network.pools).toContainEqual({ name: 'café-pool', ranges: '10.99.0.2-10.99.0.9' });
    expect(r.pppUsers).toHaveLength(3);
    // The tenant's "Home 10" (10 Mbps) is suggested for the 10Mbps profile; nothing matches Home5.
    expect(res.body.plan.profiles).toEqual([
      { profile: '10Mbps', suggestedPlanId: a.planId },
      { profile: 'Home5', suggestedPlanId: null },
    ]);
    expect(res.body.plan.cutover.script).toContain('/radius disable [find where address="41.90.1.2"]');
    expect(res.body.plan.cutover.rollback).toContain('/radius enable [find where address="41.90.1.2"]');
    expect(JSON.stringify(res.body)).not.toMatch(/Pa\$\$w0rd|s3cr3t/);

    const row = (await ctx.admin.query<{ raw_enc: string }>('select raw_enc from router_discoveries where id = $1', [d.id])).rows[0];
    expect(row.raw_enc).not.toContain('Pa$$w0rd');
    expect(decryptSecret(row.raw_enc, a.tenantId)).toBe(data.toString('utf8'));
    expect((await ctx.admin.query('select 1 from router_discovery_parts where discovery_id = $1', [d.id])).rowCount).toBe(0);

    // Another ISP can't see it, and uploads after completion are refused.
    await ctx.http().get(`/network/discoveries/${d.id}`).set(auth(b.ownerToken)).expect(404);
    const listB = await ctx.http().get('/network/discoveries').set(auth(b.ownerToken)).expect(200);
    expect(listB.body.data.map((x: { id: string }) => x.id)).not.toContain(d.id);
    await ctx.http().post(`/r/discovery/part/0/${data.length}`).set(bearer(d.token)).set('Content-Type', 'application/octet-stream').send(Buffer.from('a')).expect(409);
  });

  it('fails cleanly on an incomplete upload', async () => {
    const d = await discovered(a);
    const data = exportSplittingUtf8();
    await ctx.http().post(`/r/discovery/part/0/${data.length}`).set(bearer(d.token)).set('Content-Type', 'application/octet-stream').send(data.subarray(0, DISCOVERY_CHUNK_BYTES)).expect(201);
    await ctx.http().post(`/r/discovery/finish/2/${data.length}`).set(bearer(d.token)).expect(422);
    const res = await ctx.http().get(`/network/discoveries/${d.id}`).set(auth(a.ownerToken)).expect(200);
    expect(res.body.discovery).toMatchObject({ status: 'failed', error: expect.stringMatching(/incomplete/) });
  });

  it('imports users with their router passwords, mapped to packages, idempotently', async () => {
    const d = await discovered(a);
    await upload(d.token, Buffer.from(BASE, 'utf8'));
    const nas = await ctx.http().post('/network/nas').set(auth(a.ownerToken)).send({ name: 'Kasarani core', host: '10.64.9.9', apiUsername: 'np', apiPassword: 'x'.repeat(20) }).expect(201);
    const home5 = await ctx.http().post('/plans').set(auth(a.ownerToken)).send({ name: 'Home 5', speedMbps: 5, price: 1500, serviceProfile: 'home5' }).expect(201);
    const until = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const body = {
      nasId: nas.body.id,
      profiles: [
        { profile: '10Mbps', planId: a.planId },
        { profile: 'Home5', planId: home5.body.id },
      ],
      users: [
        { username: 'john', phone: '0712345678', fullName: 'John Kamau' },
        { username: 'mary', phone: '0722000111' },
        { username: 'olduser', phone: '0733000222', fullName: 'Old User' },
        { username: 'ghost', phone: '0744000333' },
        { username: 'john', phone: 'not-a-phone' },
      ],
      serviceUntil: until,
    };
    // Another ISP can't import this discovery.
    await ctx.http().post(`/network/discoveries/${d.id}/import`).set(auth(b.ownerToken)).send(body).expect(404);

    const first = await ctx.http().post(`/network/discoveries/${d.id}/import`).set(auth(a.ownerToken)).send(body).expect(201);
    expect(first.body).toMatchObject({ created: 3, linkedExisting: 0, skippedExisting: 0 });
    expect(first.body.errors).toEqual([
      { username: 'ghost', message: 'Not found on the router' },
      { username: 'john', message: 'Enter a valid Kenyan mobile number' },
    ]);

    type Acct = { username: string; password_enc: string; profile: string | null; nas_id: string; status: string; customer_id: string };
    const accountsOf = async (tenantId: string) =>
      (await ctx.admin.query<Acct>('select username, password_enc, profile, nas_id, status, customer_id from service_accounts where tenant_id = $1', [tenantId])).rows;
    const accounts = await accountsOf(a.tenantId);
    const john = accounts.find((s) => s.username === 'john')!;
    const mary = accounts.find((s) => s.username === 'mary')!;
    const old = accounts.find((s) => s.username === 'olduser')!;
    // Passwords survive exactly, so no subscriber reconfigures a router.
    expect(decryptSecret(john.password_enc, a.tenantId)).toBe('Pa$$w0rd');
    expect(decryptSecret(mary.password_enc, a.tenantId)).toBe('sp ace"q');
    expect(mary.profile).toBe('home5');
    expect(john.nas_id).toBe(nas.body.id);
    // Active users keep service until the chosen date; a user disabled on the old system pays first.
    expect(john.status).toBe('active');
    expect(old.status).toBe('suspended');
    const sub = (await ctx.admin.query<{ status: string; expires_at: Date }>('select status, expires_at from subscriptions where customer_id = $1', [john.customer_id])).rows[0];
    expect(sub.status).toBe('active');
    expect(sub.expires_at.toISOString()).toBe(new Date(`${until}T23:59:59+03:00`).toISOString());

    const customer = await ctx.http().get(`/customers/${john.customer_id}`).set(auth(a.ownerToken)).expect(200);
    expect(customer.body.customer).toMatchObject({ fullName: 'John Kamau', phone: '254712345678', status: 'active' });

    // Re-running is safe.
    const second = await ctx.http().post(`/network/discoveries/${d.id}/import`).set(auth(a.ownerToken)).send(body).expect(201);
    expect(second.body).toMatchObject({ created: 0, skippedExisting: 3 });
    expect(await accountsOf(a.tenantId)).toHaveLength(3);
  });

  it('purges raw exports after the retention window', async () => {
    const d = await discovered(b);
    await upload(d.token, Buffer.from(BASE, 'utf8'));
    await ctx.admin.query(`update router_discoveries set completed_at = now() - interval '8 days' where id = $1`, [d.id]);
    expect(await ctx.app.get(DiscoveryService).purgeRaw()).toBeGreaterThanOrEqual(1);
    const row = (await ctx.admin.query<{ raw_enc: string | null; report: unknown }>('select raw_enc, report from router_discoveries where id = $1', [d.id])).rows[0];
    expect(row.raw_enc).toBeNull();
    expect(row.report).not.toBeNull();
    const nas = await ctx.http().post('/network/nas').set(auth(b.ownerToken)).send({ name: 'B core', host: '10.64.9.10', apiUsername: 'np', apiPassword: 'x'.repeat(20) }).expect(201);
    await ctx
      .http()
      .post(`/network/discoveries/${d.id}/import`)
      .set(auth(b.ownerToken))
      .send({ nasId: nas.body.id, profiles: [{ profile: '10Mbps', planId: b.planId }], users: [{ username: 'john', phone: '0712345678' }] })
      .expect(409);
  });
});
