#!/usr/bin/env node
/**
 * Restores an encrypted copy into an EMPTY database and proves that it is usable:
 * same rows and money for every ISP, and every stored password and key opens.
 *
 *   node scripts/restore-db.mjs <folder>/netport-<time>Z
 *
 * RESTORE_DATABASE_URL   an empty database, never the live one (refused when it holds any table)
 * BACKUP_ENCRYPTION_KEY  opens the copy
 * DATA_ENCRYPTION_KEY    the SAVED copy of the key, not the one read from the hosting company
 *
 * Exit code 0 only when every check passes. Prints numbers, never a secret.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backupKey, checkSecrets, connect, decryptFile, differences, run, SYSTEM_SCOPE, totals } from './db-tools.mjs';

async function main() {
  const base = process.argv[2]?.replace(/\.(dump|json)(\.gpg)?$/, '');
  const url = process.env.RESTORE_DATABASE_URL;
  if (!base || !url) throw new Error('Usage: RESTORE_DATABASE_URL=… node scripts/restore-db.mjs <folder>/netport-<time>Z');
  const backup = backupKey();
  const dataKey = Buffer.from(process.env.DATA_ENCRYPTION_KEY ?? '', 'base64');
  if (dataKey.length !== 32) throw new Error('DATA_ENCRYPTION_KEY is missing or is not a 32-byte key.');

  const dir = mkdtempSync(path.join(tmpdir(), 'restore-'));
  try {
    const db = await connect(url);
    try {
      const { n } = (await db.query(`select count(*)::int n from pg_tables where schemaname not in ('pg_catalog', 'information_schema')`)).rows[0];
      if (n) throw new Error(`That database already holds ${n} tables. Restore only into an empty one.`);
      const [dump, json] = [path.join(dir, 'dump'), path.join(dir, 'json')];
      await decryptFile(`${base}.dump.gpg`, dump, backup);
      await decryptFile(`${base}.json.gpg`, json, backup);
      const before = JSON.parse(readFileSync(json, 'utf8'));
      const hash = createHash('sha256');
      await pipeline(createReadStream(dump), hash);
      if (hash.digest('hex') !== before.sha256) throw new Error('The copy is damaged: its checksum differs.');

      const started = Date.now();
      // Access rights are not restored: scripts/app-db-role.js gives them to the API's own user.
      await run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${url}`, dump], { env: { PGOPTIONS: SYSTEM_SCOPE } });
      console.log(`Restored the copy of ${before.takenAt} in ${Math.round((Date.now() - started) / 1000)} s.`);

      const problems = differences(before, await totals(db));
      const secrets = await checkSecrets(db, dataKey);
      problems.push(...secrets.problems);
      if (!secrets.opened) problems.push('No stored password or key was opened, so the encryption key is not proven.');
      // Proves that the check above can fail.
      if ((await checkSecrets(db, randomBytes(32))).opened) problems.push('A wrong key also opened stored values: the check is not reliable.');
      console.log(`ISPs: ${before.isps.length}. Tables: ${Object.keys(before.counts).length}. Stored secrets opened: ${secrets.opened} (${secrets.isps.size} ISPs), not opened: ${secrets.failed}.`);
      if (problems.length) throw new Error(`the restored data is not right:\n- ${problems.join('\n- ')}`);
      console.log('RESTORE PROVEN: rows, money and stored secrets all match.');
    } finally {
      await db.end().catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`RESTORE FAILED: ${err.message}`);
  process.exit(1);
});
