/** Shared by backup-db.mjs and restore-db.mjs. Plain Node, so a restore does not depend on the API's own settings. */
import { spawn } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';

/** Row security is forced on the owner too; this is the setting the API uses for work across ISPs. */
export const SYSTEM_SCOPE = '-c app.bypass_rls=on';

export async function connect(url) {
  const client = new pg.Client({ connectionString: url, options: SYSTEM_SCOPE });
  await client.connect();
  return client;
}

/** Runs a program; `secret` goes in on file descriptor 3, so it never shows in the process list. */
export function run(command, args, { env = {}, secret } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe', ...(secret ? ['pipe'] : [])] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} failed (${code}): ${err.trim()}`))));
    if (secret) {
      child.stdio[3].on('error', () => undefined);
      child.stdio[3].end(`${secret}\n`);
    }
  });
}

const gpgHome = () => mkdtempSync(path.join(tmpdir(), 'gpg-'));
const GPG = ['--batch', '--yes', '--quiet', '--pinentry-mode', 'loopback', '--passphrase-fd', '3'];

/** Standard OpenPGP, so any copy of gpg can open it in ten years: gpg --decrypt file.gpg */
export const encryptFile = (from, to, key) =>
  run('gpg', [...GPG, '--symmetric', '--cipher-algo', 'AES256', '--compress-algo', 'none', '--output', to, from], { env: { GNUPGHOME: gpgHome() }, secret: key });
export const decryptFile = (from, to, key) => run('gpg', [...GPG, '--output', to, '--decrypt', from], { env: { GNUPGHOME: gpgHome() }, secret: key });

export function backupKey() {
  const key = process.env.BACKUP_ENCRYPTION_KEY?.trim() ?? '';
  if (key.length < 32) throw new Error('BACKUP_ENCRYPTION_KEY is required (32 characters or more). Create one with: openssl rand -base64 32');
  if (key === process.env.DATA_ENCRYPTION_KEY?.trim()) throw new Error('BACKUP_ENCRYPTION_KEY must not be the same as DATA_ENCRYPTION_KEY.');
  return key;
}

const ident = (s) => `"${s.replaceAll('"', '""')}"`;

/** Row count of every table, and the money of every ISP. Compared after a restore. */
export async function totals(db) {
  const { rows: tables } = await db.query(`select tablename t from pg_tables where schemaname = 'public' order by 1`);
  const counts = {};
  for (const { t } of tables) counts[t] = Number((await db.query(`select count(*) n from public.${ident(t)}`)).rows[0].n);
  const { rows: isps } = await db.query(`
    select t.id,
      (select count(*) from customers where tenant_id = t.id)::text customers,
      (select count(*) || ':' || coalesce(sum(amount), 0) || ':' || coalesce(sum(amount_received), 0) from payments where tenant_id = t.id) payments,
      (select count(*) || ':' || coalesce(sum(amount), 0) from payments where tenant_id = t.id and credited_at is not null) credited,
      (select count(*) || ':' || coalesce(sum(amount), 0) from invoices where tenant_id = t.id) invoices,
      (select count(*) || ':' || coalesce(sum(amount), 0) from customer_credits where tenant_id = t.id) credit,
      (select count(*) || ':' || coalesce(sum(amount_kes), 0) from platform_payments where tenant_id = t.id) netport_payments
    from tenants t order by t.id`);
  return { counts, isps };
}

export function differences(before, after) {
  const out = [];
  for (const t of new Set([...Object.keys(before.counts), ...Object.keys(after.counts)]))
    if (before.counts[t] !== after.counts[t]) out.push(`${t}: ${before.counts[t] ?? 'missing'} rows in the backup, ${after.counts[t] ?? 'missing'} after restoring`);
  const restored = new Map(after.isps.map((r) => [r.id, r]));
  for (const isp of before.isps) if (JSON.stringify(isp) !== JSON.stringify(restored.get(isp.id))) out.push(`ISP ${isp.id}: totals differ`);
  return out;
}

/** Same format as src/common/crypto.ts: v1.<iv>.<tag>.<text>, AES-256-GCM bound to the ISP. */
export function opens(value, key, contexts) {
  const [version, iv, tag, text] = value.split('.');
  if (version !== 'v1' || !iv || !tag || text === undefined) return false;
  for (const context of [...contexts, null]) {
    try {
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      if (context) d.setAAD(Buffer.from(context, 'utf8'));
      d.setAuthTag(Buffer.from(tag, 'base64url'));
      d.update(Buffer.from(text, 'base64url'));
      d.final();
      return true;
    } catch {
      /* try the next one */
    }
  }
  return false;
}

/** Tries to open every stored secret. Reports numbers only, never a value. */
export async function checkSecrets(db, key) {
  const { rows: columns } = await db.query(`
    select c.table_name t, c.column_name c,
      exists (select 1 from information_schema.columns x where x.table_schema = 'public' and x.table_name = c.table_name and x.column_name = 'tenant_id') scoped
    from information_schema.columns c join information_schema.tables b using (table_schema, table_name)
    where c.table_schema = 'public' and b.table_type = 'BASE TABLE' and c.column_name like '%\\_enc' order by 1, 2`);
  const result = { opened: 0, failed: 0, isps: new Set(), problems: [] };
  for (const { t, c, scoped } of columns) {
    const { rows } = await db.query(`select ${scoped ? 'tenant_id' : 'null'} tenant, ${ident(c)} v from public.${ident(t)} where ${ident(c)} is not null`);
    const bad = rows.filter((r) => !opens(r.v, key, [r.tenant, 'netport:global', 'platform'].filter(Boolean)));
    result.opened += rows.length - bad.length;
    result.failed += bad.length;
    for (const r of rows) if (r.tenant) result.isps.add(r.tenant);
    if (bad.length) result.problems.push(`${t}.${c}: ${bad.length} of ${rows.length} cannot be opened`);
  }
  return result;
}
