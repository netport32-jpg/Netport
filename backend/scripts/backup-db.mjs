#!/usr/bin/env node
/**
 * Encrypted copy of the whole database, kept outside the hosting company. See docs/BACKUP_AND_RESTORE.md.
 *
 * - The totals and the dump come from the same moment, so a restore can be checked to the shilling.
 * - Nothing leaves this machine unencrypted, and the encrypted copy is opened again before it counts.
 * - An empty database, a missing key or (in production) missing storage is a failure, never a quiet success.
 * - The storage has its own names (BACKUP_S3_*): S3_BUCKET is the one that serves logos to the public.
 * - BACKUP_PING_URL is called only at the very end: the outside monitor alerts when the call does not come.
 *
 * Needs pg_dump, gpg and aws (backup.Dockerfile has all three).
 */
import { createHash } from 'node:crypto';
import { createReadStream, copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backupKey, connect, decryptFile, encryptFile, run, SYSTEM_SCOPE, totals } from './db-tools.mjs';

const env = process.env;

async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function main() {
  const url = env.MIGRATION_DATABASE_URL || env.DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
  const key = backupKey();
  const s3 = env.BACKUP_S3_BUCKET && env.BACKUP_S3_ACCESS_KEY_ID && env.BACKUP_S3_SECRET_ACCESS_KEY;
  if (!s3 && env.NODE_ENV === 'production') throw new Error('Nowhere to keep the copy. Set BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY.');

  const now = new Date();
  const name = `netport-${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
  const file = (ext) => path.join(dir, `${name}.${ext}`);
  try {
    const db = await connect(url);
    let summary;
    try {
      await db.query('begin isolation level repeatable read read only');
      const snapshot = (await db.query('select pg_export_snapshot() s')).rows[0].s;
      summary = await totals(db);
      if (!summary.isps.length) throw new Error('The database holds no ISPs: not a usable backup.');
      await run('pg_dump', ['--no-owner', '--enable-row-security', '--format=custom', `--snapshot=${snapshot}`, `--file=${file('dump')}`, url], { env: { PGOPTIONS: SYSTEM_SCOPE } });
      await db.query('commit');
    } finally {
      await db.end().catch(() => undefined);
    }

    const checksum = await sha256(file('dump'));
    writeFileSync(file('json'), JSON.stringify({ takenAt: now.toISOString(), sha256: checksum, ...summary }));
    for (const ext of ['dump', 'json']) await encryptFile(file(ext), file(`${ext}.gpg`), key);
    rmSync(file('dump'));
    await decryptFile(file('dump.gpg'), file('check'), key);
    if ((await sha256(file('check'))) !== checksum) throw new Error('The encrypted copy does not match the database dump.');
    rmSync(file('check'));

    // The first copy of each month is kept longer; the storage's own rules delete both kinds.
    const folders = now.getUTCDate() === 1 ? ['daily', 'monthly'] : ['daily'];
    for (const ext of ['dump.gpg', 'json.gpg']) {
      if (!s3) {
        const out = env.BACKUP_DIR || './backups';
        mkdirSync(out, { recursive: true });
        copyFileSync(file(ext), path.join(out, `${name}.${ext}`));
        continue;
      }
      for (const folder of folders)
        await run('aws', ['s3', 'cp', '--only-show-errors', file(ext), `s3://${env.BACKUP_S3_BUCKET}/db-backups/${folder}/${name}.${ext}`, ...(env.BACKUP_S3_ENDPOINT ? ['--endpoint-url', env.BACKUP_S3_ENDPOINT] : [])], {
          env: { AWS_ACCESS_KEY_ID: env.BACKUP_S3_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: env.BACKUP_S3_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION: env.BACKUP_S3_REGION || 'auto' },
        });
    }
    console.log(`Backup ${name}: ${summary.isps.length} ISPs, ${statSync(file('dump.gpg')).size} bytes encrypted, ${s3 ? `uploaded (${folders.join(', ')})` : 'kept on this machine only'}.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (env.BACKUP_PING_URL) {
    const res = await fetch(env.BACKUP_PING_URL, { signal: AbortSignal.timeout(15_000) }).catch((err) => ({ ok: false, status: err.message }));
    if (!res.ok) throw new Error(`The backup is safe, but the monitor could not be told (${res.status}).`);
  }
}

main().catch((err) => {
  console.error(`BACKUP FAILED: ${err.message}`);
  process.exit(1);
});
