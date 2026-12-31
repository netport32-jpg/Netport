#!/usr/bin/env node
/**
 * Runs the database changes of a release on a restored copy, the way a release does, and proves that
 * nothing else changed. Started by restore-test.ps1 -ReleaseTest, after "RESTORE PROVEN".
 *
 * RELEASE_TEST_DATABASE_URL  the restored copy, as its owner. Never the live database.
 *
 * Prints totals only: no names, numbers, codes or keys. Exit code 0 only when every check passes.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { connect, differences, totals } from './db-tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = path.join(here, '../drizzle');
const url = process.env.RELEASE_TEST_DATABASE_URL;
const password = randomBytes(24).toString('hex');
const problems = [];
const check = (ok, text) => {
  console.log(`  ${ok ? 'OK  ' : 'BAD '} ${text}`);
  if (!ok) problems.push(text);
};
const kes = (n) => `KES ${Number(n).toLocaleString('en-US')}`;

/** What 0047 changes in rows that exist: the typed code of claims that were never credited. */
const TYPED_CODES = `method in ('claim','manual') and credited_at is null and status in ('pending_approval','failed','cancelled','expired') and provider_receipt is not null`;
const IGNORE = { payments: ['provider_receipt', 'updated_at'] };

async function columnsOf(db) {
  const { rows } = await db.query(`select table_name t, array_agg(column_name::text) c from information_schema.columns join pg_tables on tablename = table_name and schemaname = table_schema where table_schema = 'public' group by 1`);
  return new Map(rows.map((r) => [r.t, r.c.filter((c) => !IGNORE[r.t]?.includes(c))]));
}

/** One number for each table's contents, over the columns it had before. */
async function contents(db, columns, tables) {
  const out = new Map();
  for (const t of tables) {
    const list = columns.get(t).map((c) => `x."${c}"`).join(', ');
    const { rows } = await db.query(`select coalesce(sum(hashtextextended(row(${list})::text, 0)::numeric), 0)::text h from public."${t}" x`);
    out.set(t, rows[0].h);
  }
  return out;
}

const balances = async (db) =>
  (await db.query(`select coalesce(sum(hashtextextended(customer_id::text || ':' || total, 0)::numeric), 0)::text h, count(*)::int n from (select customer_id, sum(amount)::text total from customer_credits group by 1) b`)).rows[0];

function ensureRole() {
  const r = spawnSync('node', [path.join(here, 'app-db-role.js'), 'ensure'], { env: { ...process.env, MIGRATION_DATABASE_URL: url, APP_DB_PASSWORD: password }, encoding: 'utf8' });
  if (r.status) throw new Error(`the API's database user could not be prepared: ${r.stderr.trim()}`);
}

async function runChanges() {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const warnings = [];
  pool.on('connect', (c) => c.on('notice', (n) => n.severity === 'WARNING' && warnings.push(n.message)));
  const started = Date.now();
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
  return { seconds: (Date.now() - started) / 1000, warnings };
}

async function main() {
  if (!url) throw new Error('RELEASE_TEST_DATABASE_URL is required');
  const db = await connect(url);
  const one = async (sql) => (await db.query(sql)).rows[0];
  try {
    const applied = Number((await one('select max(created_at) m from drizzle.__drizzle_migrations')).m);
    const all = JSON.parse(readFileSync(path.join(folder, 'meta/_journal.json'), 'utf8')).entries;
    const waiting = all.filter((e) => e.when > applied).map((e) => e.tag);
    if (!waiting.length) throw new Error('this copy already has every change, so there is nothing to test. Use a copy from before the release.');
    console.log(`\nDatabase changes to test: ${waiting.join(', ')}`);

    ensureRole();
    const before = await totals(db);
    const tables = Object.keys(before.counts);
    const columns = await columnsOf(db);
    const was = await contents(db, columns, tables);
    const credit = await balances(db);
    const { n: typed } = await one(`select count(*)::int n from payments where ${TYPED_CODES}`);
    const { n: receipts } = await one('select count(provider_receipt)::int n from payments');

    const run = await runChanges();
    ensureRole();
    console.log(`Applied in ${run.seconds.toFixed(1)} s.\n\nChecks:`);

    const after = await totals(db);
    const now = await contents(db, columns, tables);
    const added = Object.fromEntries(Object.keys(before.counts).map((t) => [t, (after.counts[t] ?? 0) - before.counts[t]]));
    // New rows the changes are meant to add; everything else must be the same.
    const meant = new Set(['payment_events', 'notifications']);
    const changed = tables.filter((t) => was.get(t) !== now.get(t) && !(meant.has(t) && added[t] > 0));
    check(!changed.length, `Existing information unchanged in ${tables.length} tables${changed.length ? `, except: ${changed.join(', ')}` : ''}`);
    check(!differences({ ...before, counts: {} }, { ...after, counts: {} }).length, `Same customers, payments, invoices and credit totals for all ${before.isps.length} ISPs`);
    const credit2 = await balances(db);
    check(credit.h === credit2.h, `Same balance for each of ${credit.n} customers with credit history`);
    check(added.payment_events === typed, `${typed} typed codes marked as "not confirmed", each with a record`);
    const moved = await one('select count(provider_receipt)::int r, count(claimed_reference)::int c from payments');
    check(moved.r + moved.c === receipts && moved.c === typed, `No payment code lost (${receipts} codes)`);
    const keys = await one('select (select count(distinct wg_public_key)::int from nas_devices) routers, (select count(*)::int from router_credentials) made');
    check(keys.routers === keys.made, `${keys.made} router keys recorded`);

    const app = new URL(url);
    app.username = 'netport_app';
    app.password = password;
    const api = new pg.Client({ connectionString: app.toString() });
    await api.connect();
    try {
      const seen = async () => (await api.query('select (select count(*) from customers)::int + (select count(*) from payments)::int + (select count(*) from router_credentials)::int n')).rows[0].n;
      const outside = await seen();
      let right = true;
      for (const { id } of before.isps) {
        await api.query(`select set_config('app.tenant_id', $1, false)`, [id]);
        const { n } = (await db.query('select (select count(*) from customers where tenant_id = $1)::int + (select count(*) from payments where tenant_id = $1)::int + (select count(*) from router_credentials where tenant_id = $1)::int n', [id])).rows[0];
        right &&= (await seen()) === n;
      }
      check(outside === 0 && right, 'Each ISP sees only its own information');
      const rights = (await api.query(`select has_table_privilege('payment_decisions', 'INSERT') add, has_table_privilege('payment_decisions', 'UPDATE') or has_table_privilege('payment_decisions', 'DELETE') change`)).rows[0];
      check(rights.add && !rights.change, 'Payment decisions can be added but never edited');
    } finally {
      await api.end();
    }
    await runChanges();
    check(JSON.stringify((await totals(db)).counts) === JSON.stringify(after.counts), 'Running the changes again does nothing');
    for (const w of run.warnings) console.log(`  NOTE ${w}`);

    console.log('\nTotals for your decisions:');
    const up = await one(`
      select count(*)::int n, coalesce(sum(i.amount), 0)::int asked, coalesce(sum(p.price), 0)::int full_price
      from invoices i join subscriptions s on s.id = i.subscription_id join plans p on p.id = i.plan_id
      where i.status = 'open' and i.change_mode = 'upgrade_now' and s.status <> 'paused' and (s.expires_at is null or s.expires_at <= now()) and p.deleted_at is null and p.is_active`);
    console.log(`  Unpaid upgrades that have lapsed: ${up.n} (asked now ${kes(up.asked)}, full price ${kes(up.full_price)})`);
    const { rows: owed } = await db.query(`select reward_type t, count(*)::int n, sum(reward_value)::int v from referral_rewards where given_at is null and status in ('pending', 'available') group by 1 order by 1`);
    console.log(`  Old rewards still owed: ${owed.length ? '' : 'none'}`);
    const unit = { credit: (v) => `worth ${kes(v)}`, free_days: (v) => `${v} days in all` };
    for (const r of owed) console.log(`    ${r.t}: ${r.n}${unit[r.t] ? `, ${unit[r.t](r.v)}` : ''}`);
    const part = `coalesce((select sum(r.amount) from reversal_requests r where r.payment_id = p.id and r.status in ('approved', 'completed')), 0)`;
    const { rows: months } = await db.query(`
      select to_char(p.paid_at at time zone 'Africa/Nairobi', 'YYYY-MM') m,
        coalesce(sum(coalesce(p.amount_received, p.amount)) filter (where p.status in ('success', 'reversed') and p.provider in ('mpesa', 'paystack', 'bank', 'manual')), 0)::bigint reports,
        coalesce(sum(coalesce(p.amount_received, p.amount)) filter (where p.status = 'success'), 0)::bigint bills,
        coalesce(sum(coalesce(p.amount_received, p.amount) - ${part}) filter (where p.status = 'success' and p.provider not in ('credit', 'voucher') and not coalesce(p.raw ? 'duplicateOf', false)), 0)::bigint income
      from payments p where p.paid_at is not null group by 1 order by 1 desc limit 12`);
    const differ = months.filter((m) => m.reports !== m.income || m.bills !== m.income);
    console.log(`  Months where income figures change: ${differ.length} of ${months.length}`);
    for (const m of differ) console.log(`    ${m.m}: reports ${kes(m.reports)} -> ${kes(m.income)}; amount used for percentage bills ${kes(m.bills)} -> ${kes(m.income)}`);
    const wait = await one(`select count(*)::int n from mpesa_callbacks where result in ('received', 'error') and kind in ('stk', 'c2b_confirmation') and created_at > now() - interval '30 days'`);
    console.log(`  Payment messages from the last 30 days not processed: ${wait.n}${wait.n ? ' (an urgent alert may come at the first start)' : ''}`);
    const sus = await one(`select count(*)::int n from customers where status = 'suspended' and deleted_at is null`);
    console.log(`  Suspended customers without a reason: ${sus.n}`);
    console.log(`  Size of the database: ${(await one('select pg_size_pretty(pg_database_size(current_database())) s')).s}`);

    if (problems.length) throw new Error(`${problems.length} check(s) did not pass`);
    console.log('\nRELEASE TEST PASSED: the database changes work on this copy.');
  } finally {
    await db.end().catch(() => undefined);
  }
}

main().catch((err) => {
  // The query and the detail line can hold a row's values, so only the short message is shown.
  const cause = err.cause ?? err;
  console.error(`\nRELEASE TEST FAILED: ${String(cause.message).split('\n')[0]}${cause.code ? ` (${cause.code}${cause.table ? `, table ${cause.table}` : ''}${cause.constraint ? `, ${cause.constraint}` : ''})` : ''}`);
  process.exit(1);
});
