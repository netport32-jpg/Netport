#!/usr/bin/env node
/**
 * Cross-platform wrapper around scripts/backup-db.sh for Render cron / local ops.
 * Requires `pg_dump` on PATH. Optional AWS CLI when S3_* env vars are set.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(dir, 'backup-db.sh');

const isWin = process.platform === 'win32';
const result = isWin
  ? spawnSync('bash', [script], { stdio: 'inherit', env: process.env })
  : spawnSync('bash', [script], { stdio: 'inherit', env: process.env });

if (result.error) {
  console.error(result.error.message);
  console.error('Install bash + pg_dump (and aws CLI for S3 uploads). See docs/DEPLOYMENT.md.');
  process.exit(1);
}
process.exit(result.status ?? 1);
