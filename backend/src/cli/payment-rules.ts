/**
 * node dist/cli/payment-rules.js report                          reads only
 * node dist/cli/payment-rules.js set <isp-slug> off|compare|on   how possible repeats are treated for one ISP
 *
 * The report lists for each ISP the setting, old repeated payments that income reports used to
 * count, payments the "compare" setting noted as possible repeats, and payments held now.
 */
import 'dotenv/config';
import { Pool, type PoolClient } from 'pg';

async function report(db: PoolClient): Promise<void> {
  const { rows } = await db.query(`
    select t.slug as isp, coalesce(r.repeat_check, 'off') as setting,
      (select count(*)::int from payments p where p.tenant_id = t.id and p.status = 'success' and p.raw ? 'duplicateOf') as old_repeats,
      (select coalesce(sum(coalesce(p.amount_received, p.amount)), 0)::int from payments p where p.tenant_id = t.id and p.status = 'success' and p.raw ? 'duplicateOf') as counted_twice_kes,
      (select count(*)::int from payment_events e where e.tenant_id = t.id and e.type = 'would_hold') as would_hold,
      (select count(*)::int from payments p where p.tenant_id = t.id and p.status = 'pending_approval' and p.held_against_id is not null) as held_now
    from tenants t left join payment_rules r on r.tenant_id = t.id
    where t.deleted_at is null order by 4 desc, 1`);
  console.table(rows);
}

async function set(db: PoolClient, slug: string | undefined, mode: string | undefined): Promise<void> {
  if (!slug || !mode || !['off', 'compare', 'on'].includes(mode)) throw new Error('usage: payment-rules.js set <isp-slug> off|compare|on');
  const { rowCount } = await db.query(
    `insert into payment_rules (tenant_id, repeat_check) select id, $2 from tenants where slug = $1
     on conflict (tenant_id) do update set repeat_check = excluded.repeat_check, updated_at = now()`,
    [slug, mode],
  );
  if (!rowCount) throw new Error(`No ISP with the slug ${slug}`);
  console.log(`${slug}: possible repeats are now "${mode}"`);
}

async function main(): Promise<void> {
  const [command, slug, mode] = process.argv.slice(2);
  if (command !== 'report' && command !== 'set') throw new Error('usage: payment-rules.js report | set <isp-slug> off|compare|on');
  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
  const ssl = ['true', '1', 'yes'].includes(process.env.DATABASE_SSL ?? '') ? { rejectUnauthorized: false } : undefined; // security-check: the database is on a private network and signs its own certificate
  const pool = new Pool({ connectionString, ssl, max: 1, connectionTimeoutMillis: 10_000 });
  const db = await pool.connect();
  try {
    await db.query(command === 'report' ? 'begin read only' : 'begin');
    await db.query(`select set_config('app.bypass_rls', 'on', true)`);
    await (command === 'report' ? report(db) : set(db, slug, mode));
    await db.query('commit');
  } finally {
    db.release();
    await pool.end();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
