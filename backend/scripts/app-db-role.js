/* eslint-disable */
// Runtime database role for hosts that can't paste a second connection string (Render via Blueprint).
//
//   node scripts/app-db-role.js ensure            create/refresh netport_app (NOBYPASSRLS) + grants
//   node scripts/app-db-role.js run dist/main.js  set DATABASE_URL to netport_app, then start the entry
//
// Needs MIGRATION_DATABASE_URL (owner) and APP_DB_PASSWORD. If DATABASE_URL is already set, `run`
// leaves it alone, so pasting a URL by hand (docs/DEPLOYMENT.md) still wins.
'use strict';
const path = require('node:path');
const { Client } = require('pg');

const ROLE = 'netport_app';

function ownerUrl() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required');
  return url;
}

function password() {
  const pw = process.env.APP_DB_PASSWORD;
  if (!pw || pw.length < 16) throw new Error('APP_DB_PASSWORD (16+ characters) is required');
  return pw;
}

function ssl() {
  return ['true', '1', 'yes'].includes(process.env.DATABASE_SSL ?? '') ? { rejectUnauthorized: false } : undefined;
}

async function ensure() {
  const client = new Client({ connectionString: ownerUrl(), ssl: ssl() });
  await client.connect();
  try {
    const pw = client.escapeLiteral(password());
    const { rows } = await client.query('select rolsuper, rolbypassrls from pg_roles where rolname = $1', [ROLE]);
    const verb = rows.length ? 'ALTER' : 'CREATE';
    if (rows.length) {
      // Postgres 16: a non-superuser owner may change the password of a role it created, but not its
      // SUPERUSER/BYPASSRLS attributes (not even to false), so only check those here.
      if (rows[0].rolsuper || rows[0].rolbypassrls) throw new Error(`${ROLE} bypasses row-level security`);
      await client.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD ${pw}`);
    } else {
      await client.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD ${pw} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
    }
    const db = client.escapeIdentifier((await client.query('select current_database() as d')).rows[0].d);
    for (const sql of [
      `GRANT CONNECT ON DATABASE ${db} TO ${ROLE}`,
      `GRANT USAGE ON SCHEMA public TO ${ROLE}`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`,
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLE}`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${ROLE}`,
    ]) {
      await client.query(sql);
    }
    // Money records are facts: the app may only add them, and may not remove payments or bills.
    // Triggers refuse it too (migrations 0047 and 0058); the GRANT above gives the rights back each time.
    const only = {
      'UPDATE, DELETE': ['payment_decisions', 'customer_credits', 'payment_events', 'audit_logs', 'tenant_message_ledger', 'assistant_ledger', 'service_extensions', 'tax_stage_log'],
      DELETE: ['payments', 'invoices', 'reversal_requests', 'mpesa_callbacks', 'platform_invoices', 'platform_payments'],
    };
    // Before migration 0058 has run, the old rights stay as they were.
    const fixed = (await client.query(`select to_regprocedure('public.money_record_fixed()') as f`)).rows[0].f;
    for (const [rights, tables] of Object.entries(only)) {
      for (const t of fixed ? tables : ['payment_decisions'].filter((x) => tables.includes(x))) {
        if (!(await client.query('select to_regclass($1) as t', [`public.${t}`])).rows[0].t) continue;
        // Somebody switched the protection of this table off in an emergency: a release leaves it off.
        const off = await client.query(`select 1 from pg_trigger where tgrelid = to_regclass($1) and tgname in ('money_record_fixed', 'money_record_kept') and tgenabled = 'D'`, [`public.${t}`]);
        if (!off.rows.length) await client.query(`REVOKE ${rights} ON ${t} FROM ${ROLE}`);
      }
    }
    // The one way old activity-log lines are removed (migration 0062). Nobody else may run it.
    if ((await client.query(`select to_regprocedure('public.erase_old_activity(integer)') as f`)).rows[0].f) {
      await client.query(`GRANT EXECUTE ON FUNCTION erase_old_activity(integer) TO ${ROLE}`);
    }
    console.log(`${verb === 'CREATE' ? 'Created' : 'Refreshed'} role ${ROLE}.`);
  } finally {
    await client.end();
  }
}

function run(entry) {
  if (!entry) throw new Error('usage: app-db-role.js run <entry.js>');
  if (!process.env.DATABASE_URL) {
    const url = new URL(ownerUrl());
    url.username = ROLE;
    url.password = encodeURIComponent(password());
    process.env.DATABASE_URL = url.toString();
  }
  require(path.resolve(process.cwd(), entry));
}

const [mode, entry] = process.argv.slice(2);
if (mode === 'ensure') {
  ensure().catch((err) => {
    console.error('app-db-role ensure failed:', err.message);
    process.exit(1);
  });
} else if (mode === 'run') {
  run(entry);
} else {
  console.error('usage: app-db-role.js ensure | run <entry.js>');
  process.exit(1);
}
