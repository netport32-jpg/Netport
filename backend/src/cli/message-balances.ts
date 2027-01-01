/**
 * node dist/cli/message-balances.js     reads only
 *
 * Every ISP's message balance as the number of SMS it was and as the money it becomes (or became).
 * Run it before release 0054 and again after: `as_money` must be the same, apart from messages sent
 * in between. `money_now` is empty before the release; afterwards it must equal `as_money` or lie
 * within one SMS above it, because a balance in money is no longer a whole number of SMS.
 */
import 'dotenv/config';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
  const ssl = ['true', '1', 'yes'].includes(process.env.DATABASE_SSL ?? '') ? { rejectUnauthorized: false } : undefined; // security-check: the database is on a private network and signs its own certificate
  const pool = new Pool({ connectionString, ssl, max: 1, connectionTimeoutMillis: 10_000 });
  const db = await pool.connect();
  try {
    await db.query('begin read only');
    await db.query(`select set_config('app.bypass_rls', 'on', true)`);
    // to_jsonb: the same query works before the new columns exist.
    const { rows } = await db.query<{ isp: string; sms: number; price: string; as_money: string; money_now: string | null; not_yet_counted_sms: number | null }>(`
      with b as (select t.slug as isp, m.balance_segments as sms, m.price_kes_per_segment::numeric as price, to_jsonb(m) as j
        from tenant_message_balances m join tenants t on t.id = m.tenant_id)
      select isp, sms, price::text, (ceil(sms * price * 100) / 100)::numeric(14,2)::text as as_money,
        case when j ? 'balance_cents' then ((j->>'balance_cents')::numeric / 100 + ceil((sms - (j->>'converted_segments')::int) * price * 100) / 100)::numeric(14,2)::text end as money_now,
        case when j ? 'converted_segments' then sms - (j->>'converted_segments')::int end as not_yet_counted_sms
      from b order by sms desc, isp`);
    console.table(rows);
    const total = (k: 'as_money' | 'money_now') => rows.reduce((n, r) => n + Math.round(Number(r[k] ?? 0) * 100), 0) / 100;
    console.log(`${rows.length} ISPs, ${rows.reduce((n, r) => n + r.sms, 0)} SMS, KES ${total('as_money').toFixed(2)} as money${rows.some((r) => r.money_now !== null) ? `, KES ${total('money_now').toFixed(2)} now` : ''}`);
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
