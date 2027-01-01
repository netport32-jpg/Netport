/**
 * node dist/cli/money-rules.js affected   who the full price, reward and offer rules touch at release
 * node dist/cli/money-rules.js balances   money received compared with credit and invoices
 *
 * Both only read, in one read-only transaction, and are safe on the live database. They print the
 * ISP's short name, counts, KES and record ids: never a customer's name or phone number. They work
 * before and after migration 0057.
 */
import 'dotenv/config';
import { Pool, type PoolClient } from 'pg';

const LISTED = 200;

/** Every customer with what they have, what is asked, and whether their service is running. */
const PEOPLE = `
  with credit as (select customer_id, sum(amount)::bigint as kes from customer_credits group by 1),
  asked as (select customer_id, sum(amount)::bigint as kes, bool_or(plan_id is not null) as for_package from invoices where status = 'open' group by 1),
  people as (
    select c.tenant_id, coalesce(credit.kes, 0) as credit, asked.kes as asked, asked.for_package, p.price, p.kind,
      (s.status = 'paused' or (s.status = 'active' and s.expires_at > now())) as running
    from customers c left join credit on credit.customer_id = c.id left join asked on asked.customer_id = c.id
      left join subscriptions s on s.customer_id = c.id left join plans p on p.id = s.plan_id
    where c.deleted_at is null)`;

async function affected(db: PoolClient): Promise<void> {
  const people = await db.query(`${PEOPLE}
    select t.slug as isp,
      count(*) filter (where credit > 0 and for_package and credit < asked)::int as part_paid_invoices,
      coalesce(sum(credit) filter (where credit > 0 and for_package and credit < asked), 0)::bigint as part_paid_kes,
      coalesce(sum(asked - credit) filter (where credit > 0 and for_package and credit < asked), 0)::bigint as left_to_pay_kes,
      count(*) filter (where credit > 0 and asked is null and not coalesce(running, false) and credit < price)::int as offline_part_paid,
      count(*) filter (where credit > 0)::int as with_credit,
      coalesce(sum(credit) filter (where credit > 0), 0)::bigint as credit_kes,
      count(*) filter (where credit < 0)::int as below_zero,
      coalesce(sum(credit) filter (where credit < 0), 0)::bigint as below_zero_kes
    from tenants t join people on people.tenant_id = t.id where t.deleted_at is null group by 1 order by 1`);
  console.log('Part payments and credit. All of it stays on the customer’s account.');
  console.table(people.rows);

  const upgrades = await db.query(`
    with credit as (select customer_id, sum(amount)::bigint as kes from customer_credits group by 1)
    select t.slug as isp, count(*)::int as unpaid_upgrades,
      count(*) filter (where s.expires_at <= now() and s.status <> 'paused')::int as period_over,
      coalesce(sum(i.amount) filter (where s.expires_at <= now() and s.status <> 'paused'), 0)::bigint as asked_before_kes,
      coalesce(sum(p.price) filter (where s.expires_at <= now() and s.status <> 'paused'), 0)::bigint as full_price_kes,
      coalesce(sum(greatest(credit.kes, 0)) filter (where s.expires_at <= now() and s.status <> 'paused'), 0)::bigint as their_credit_kes
    from invoices i join tenants t on t.id = i.tenant_id join subscriptions s on s.id = i.subscription_id join plans p on p.id = i.plan_id
      left join credit on credit.customer_id = i.customer_id
    where i.status = 'open' and i.change_mode in ('upgrade_now', 'restart_now') and t.deleted_at is null group by 1 order by 1`);
  console.log('Package changes priced for the time that was left. Once that time is over the full price is asked.');
  console.table(upgrades.rows);

  // to_jsonb: the column give_after does not exist before the migration.
  const rewards = await db.query(`
    select t.slug as isp,
      count(*) filter (where r.given_at is null and r.status in ('pending','available') and to_jsonb(r)->>'give_after' is null)::int as old_not_given,
      coalesce(sum(r.reward_value) filter (where r.given_at is null and r.status in ('pending','available') and to_jsonb(r)->>'give_after' is null and r.reward_type = 'credit'), 0)::bigint as old_not_given_kes,
      count(*) filter (where r.given_at is null and r.status in ('pending','available') and to_jsonb(r)->>'give_after' is not null)::int as waiting,
      count(*) filter (where r.given_at is not null)::int as given,
      (coalesce(sum((to_jsonb(r)->>'recover_cents')::bigint), 0) / 100.0)::float8 as to_recover_kes
    from referral_rewards r join tenants t on t.id = r.tenant_id where t.deleted_at is null group by 1 order by 1`);
  console.log('Friend rewards. Old ones are left exactly as they are.');
  console.table(rewards.rows);
}

/** Each pair must agree: gap is what the records say minus what the credit lines say. */
const GAPS = `
  select 'payment' as what, p.tenant_id, p.id, coalesce(p.amount_received, 0)::bigint - coalesce((select sum(c.amount) from customer_credits c where c.payment_id = p.id and c.kind = 'payment'), 0)::bigint as gap
    from payments p where p.credited_at is not null
  union all
  select 'credit without a payment', c.tenant_id, c.id, -c.amount::bigint
    from customer_credits c left join payments p on p.id = c.payment_id where c.kind = 'payment' and p.credited_at is null
  union all
  select 'reversal', r.tenant_id, r.id, -r.amount::bigint - coalesce((select sum(c.amount) from customer_credits c where c.reversal_id = r.id), 0)::bigint
    from reversal_requests r where r.status in ('approved', 'completed')
  union all
  select 'invoice', i.tenant_id, i.id, (case when i.status = 'paid' then -i.amount else 0 end)::bigint - coalesce((select sum(c.amount) from customer_credits c where c.invoice_id = i.id and c.kind = 'invoice_settlement'), 0)::bigint
    from invoices i
  union all
  select 'moved money', c.tenant_id, c.decision_id, -sum(c.amount)::bigint from customer_credits c where c.kind = 'transfer' group by 2, 3`;

async function balances(db: PoolClient): Promise<void> {
  const totals = await db.query(`
    select t.slug as isp,
      (select coalesce(sum(p.amount_received), 0)::bigint from payments p where p.tenant_id = t.id and p.credited_at is not null) as received,
      (select coalesce(sum(r.amount), 0)::bigint from reversal_requests r where r.tenant_id = t.id and r.status in ('approved', 'completed')) as reversed,
      coalesce(sum(c.amount) filter (where c.kind not in ('payment', 'reversal', 'invoice_settlement', 'transfer')), 0)::bigint as given_by_isp,
      (select coalesce(sum(i.amount), 0)::bigint from invoices i where i.tenant_id = t.id and i.status = 'paid') as invoices_paid,
      coalesce(sum(c.amount), 0)::bigint as credit_now
    from tenants t left join customer_credits c on c.tenant_id = t.id where t.deleted_at is null group by t.id order by 1`);
  console.log('Received - reversed + given by the ISP - invoices paid should be the credit customers have now (difference 0), in KES.');
  // bigint arrives as text; sums of whole shillings are far below the safe limit.
  console.table(
    totals.rows.map((r: Record<string, string>) => {
      const [received, reversed, given, paid, credit] = [r.received, r.reversed, r.given_by_isp, r.invoices_paid, r.credit_now].map(Number);
      return { isp: r.isp, received, reversed, given_by_isp: given, invoices_paid: paid, credit_now: credit, difference: received - reversed + given - paid - credit };
    }),
  );
  const { rows } = await db.query(`select t.slug as isp, g.what, g.id, g.gap as gap_kes from (${GAPS}) g join tenants t on t.id = g.tenant_id where g.gap <> 0 and t.deleted_at is null order by 1, 2, 3 limit ${LISTED + 1}`);
  if (!rows.length) return console.log('No differences.');
  console.log(rows.length > LISTED ? `The first ${LISTED} records that do not agree (there are more):` : `${rows.length} record(s) that do not agree:`);
  console.table(rows.slice(0, LISTED));
}

async function main(): Promise<void> {
  const report = { affected, balances }[process.argv[2] ?? ''];
  if (!report) throw new Error('usage: money-rules.js affected | balances');
  const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
  const ssl = ['true', '1', 'yes'].includes(process.env.DATABASE_SSL ?? '') ? { rejectUnauthorized: false } : undefined; // security-check: the database is on a private network and signs its own certificate
  const pool = new Pool({ connectionString, ssl, max: 1, connectionTimeoutMillis: 10_000 });
  const db = await pool.connect();
  try {
    // One moment in time for every figure, and never in the way of the live service.
    await db.query('begin isolation level repeatable read read only');
    await db.query(`select set_config('app.bypass_rls', 'on', true), set_config('statement_timeout', '120s', true), set_config('lock_timeout', '5s', true)`);
    await report(db);
    await db.query('rollback');
  } finally {
    db.release();
    await pool.end();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
