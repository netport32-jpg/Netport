import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { auth, createCustomer, createTestContext, setupTenant, uniq, type TestContext } from './helpers';

/**
 * The real backup image against real PostgreSQL: copy, restore as the kind of owner a hosting company
 * gives (not a superuser), and open every stored secret. Opt-in, needs Docker:
 *   docker build -f backup.Dockerfile -t netport-backup:dev .
 *   RUN_BACKUP_E2E=1 npx jest test/backup-restore
 */
const run = process.env.RUN_BACKUP_E2E === '1' ? describe : describe.skip;

jest.setTimeout(180_000);

run('Encrypted backup and restore (Docker)', () => {
  let ctx: TestContext;
  let dir: string;
  let store: Server;
  const received: { method: string; url: string; body: Buffer }[] = [];
  const backupKey = randomBytes(32).toString('base64');
  const dataKey = process.env.DATA_ENCRYPTION_KEY!;
  const id = uniq('');
  const owner = `netport_test_owner_${id}`;
  const databases = ['a', 'b', 'c', 'empty'].map((x) => `netport_test_restore_${id}_${x}`);

  const inside = (url: string) => url.replace('localhost', 'host.docker.internal').replace('127.0.0.1', 'host.docker.internal');
  const source = () => inside(process.env.MIGRATION_DATABASE_URL!);
  const asOwner = (db: string) => {
    const u = new URL(source());
    u.username = owner;
    u.password = 'owner_password';
    u.pathname = `/${db}`;
    return u.toString();
  };
  const tool = (script: string, env: Record<string, string>, ...args: string[]) =>
    new Promise<{ ok: boolean; out: string }>((resolve) =>
      execFile(
        'docker',
        ['run', '--rm', '--add-host', 'host.docker.internal:host-gateway', '-v', `${dir}:/copies`, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'netport-backup:dev', 'node', `scripts/${script}`, ...args],
        (err, stdout, stderr) => resolve({ ok: !err, out: stdout + stderr }),
      ),
    );
  const backup = (url: string, env: Record<string, string> = {}) => tool('backup-db.mjs', { MIGRATION_DATABASE_URL: url, BACKUP_ENCRYPTION_KEY: backupKey, NODE_ENV: 'development', BACKUP_DIR: '/copies', ...env });
  const restore = (name: string, url: string, env: Record<string, string> = {}) =>
    tool('restore-db.mjs', { RESTORE_DATABASE_URL: url, BACKUP_ENCRYPTION_KEY: backupKey, DATA_ENCRYPTION_KEY: dataKey, ...env }, `/copies/${name}`);
  const latest = () => readdirSync(dir).filter((f) => f.endsWith('.dump.gpg')).sort().at(-1)!.replace('.dump.gpg', '');

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'np-copies-'));
    chmodSync(dir, 0o777);
    ctx = await createTestContext();
    for (const price of [1500, 2000]) {
      const isp = await setupTenant(ctx, { planPrice: price });
      const c = await createCustomer(ctx, isp, isp.planId);
      await ctx.http().post(`/customers/${c.id}/credit`).set(auth(isp.ownerToken)).send({ amount: price + 250, note: 'cash' }).expect(201);
      await ctx.http().post('/network/routers').set(auth(isp.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201);
    }
    await ctx.admin.query(`create role ${owner} login password 'owner_password' nosuperuser nobypassrls`);
    for (const d of databases) await ctx.admin.query(`create database ${d} owner ${owner}`);
    store = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (d: Buffer) => parts.push(d));
      req.on('end', () => {
        received.push({ method: req.method!, url: req.url!, body: Buffer.concat(parts) });
        res.setHeader('ETag', '"x"').end();
      });
    });
    await new Promise<void>((r) => store.listen(0, '0.0.0.0', r));
  });

  afterAll(async () => {
    for (const d of databases) await ctx?.admin.query(`drop database if exists ${d} with (force)`);
    await ctx?.admin.query(`drop role if exists ${owner}`);
    store?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    await ctx?.close();
  });

  it('restores rows, money and every stored secret, also when the owner is not a superuser', async () => {
    const made = await backup(source());
    expect(made).toMatchObject({ ok: true });
    const first = latest();
    const back = await restore(first, asOwner(databases[0]));
    expect(back.out).toContain('RESTORE PROVEN');
    expect(back.ok).toBe(true);
    expect(Number(/secrets opened: (\d+)/.exec(back.out)?.[1])).toBeGreaterThanOrEqual(4);
    expect(back.out).toMatch(/not opened: 0/);

    // Again from the restored copy, now reading as an owner that row security applies to.
    await new Promise((r) => setTimeout(r, 1100));
    expect(await backup(asOwner(databases[0]))).toMatchObject({ ok: true });
    expect(latest()).not.toBe(first);
    expect((await restore(latest(), asOwner(databases[1]))).out).toContain('RESTORE PROVEN');
  });

  it('refuses a used database, a wrong key and a damaged copy', async () => {
    const name = latest();
    expect(await restore(name, asOwner(databases[0]))).toMatchObject({ ok: false, out: expect.stringContaining('already holds') });
    expect(await restore(name, asOwner(databases[2]), { BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64') })).toMatchObject({ ok: false });
    const bad = readFileSync(path.join(dir, `${name}.dump.gpg`));
    bad[Math.floor(bad.length / 2)] ^= 0xff;
    writeFileSync(path.join(dir, 'damaged.dump.gpg'), bad);
    writeFileSync(path.join(dir, 'damaged.json.gpg'), readFileSync(path.join(dir, `${name}.json.gpg`)));
    expect(await restore('damaged', asOwner(databases[2]))).toMatchObject({ ok: false });

    const wrong = await restore(name, asOwner(databases[2]), { DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
    expect(wrong).toMatchObject({ ok: false, out: expect.stringContaining('cannot be opened') });
    expect(wrong.out).not.toContain('RESTORE PROVEN');
  });

  it('uploads only encrypted files and tells the monitor last; a failed run tells it nothing', async () => {
    const at = `http://host.docker.internal:${(store.address() as AddressInfo).port}`;
    const live = { NODE_ENV: 'production', BACKUP_S3_BUCKET: 'copies', BACKUP_S3_ACCESS_KEY_ID: 'test', BACKUP_S3_SECRET_ACCESS_KEY: 'test', BACKUP_S3_ENDPOINT: at, BACKUP_S3_REGION: 'us-east-1', BACKUP_PING_URL: `${at}/ping` };
    expect(await backup(source(), live)).toMatchObject({ ok: true });
    const puts = received.filter((r) => r.method === 'PUT');
    expect(puts.map((p) => /db-backups\/daily\/netport-\w+\.(dump|json)\.gpg/.exec(p.url)?.[1]).filter(Boolean)).toEqual(['dump', 'json']);
    for (const p of puts) for (const plain of ['PGDMP', 'takenAt', 'tenants']) expect(p.body.includes(plain)).toBe(false);
    expect(received.at(-1)?.url).toBe('/ping');

    received.length = 0;
    expect(await backup(source(), { ...live, BACKUP_ENCRYPTION_KEY: '' })).toMatchObject({ ok: false });
    expect(await backup(source(), { ...live, BACKUP_S3_BUCKET: '' })).toMatchObject({ ok: false });
    expect(await backup(asOwner(databases[3]), live)).toMatchObject({ ok: false });
    expect(received).toEqual([]);
  });
});
