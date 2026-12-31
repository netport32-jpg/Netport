import type { Pool, PoolClient } from 'pg';
import { fingerprint, parseFingerprints } from './staging';

/**
 * A staging database carries a mark, written once while it was still empty (`staging.js prepare`).
 * The live database has no mark, so staging cannot run on it, whatever its address is called. A
 * marked database holding a copy of live data is recognised by its first owner account.
 */
const MARK = 'netport:staging';
type Queryable = Pick<Pool | PoolClient, 'query'>;

export async function isMarked(db: Queryable): Promise<boolean> {
  const { rows } = await db.query<{ mark: string | null }>("select shobj_description(oid, 'pg_database') as mark from pg_database where datname = current_database()");
  return rows[0]?.mark === MARK;
}

async function tableExists(db: Queryable, name: string): Promise<boolean> {
  return !!(await db.query<{ t: string | null }>('select to_regclass($1)::text as t', [`public.${name}`])).rows[0].t;
}

/** Sent as one text, both statements share one transaction, and the setting ends with it. */
async function acrossIsps<T>(db: Queryable, select: string): Promise<T[]> {
  const results = (await db.query(`select set_config('app.bypass_rls', 'on', true); ${select}`)) as unknown as { rows: T[] }[];
  return results[1].rows;
}

/** One-way fingerprint of the data itself: it stays the same in every copy of the database. */
export async function dataFingerprint(db: Queryable): Promise<string | null> {
  if (!(await tableExists(db, 'platform_users'))) return null;
  const rows = await acrossIsps<{ id: string }>(db, 'select id::text from platform_users order by created_at, id limit 1');
  return rows[0] ? fingerprint(rows[0].id) : null;
}

export async function assertStagingDatabase(db: Queryable, liveFingerprints: string | undefined): Promise<void> {
  if (!(await isMarked(db))) throw new Error('This database is not marked as a staging database. Run "node dist/cli/staging.js prepare" on an empty one.');
  const data = await dataFingerprint(db);
  if (data && parseFingerprints(liveFingerprints).get('DATA') === data) throw new Error('This database holds a copy of the live data. Staging uses invented data only.');
}

/** Marks an empty database. One with an ISP in it is refused: it is not a new staging database. */
export async function markStagingDatabase(db: Queryable): Promise<'marked' | 'already'> {
  if (await isMarked(db)) return 'already';
  if (await tableExists(db, 'tenants')) {
    const rows = await acrossIsps<{ found: boolean }>(db, 'select exists(select 1 from tenants) as found');
    if (rows[0].found || (await dataFingerprint(db))) throw new Error('This database already holds accounts. Only an empty database can become a staging database.');
  }
  const { rows } = await db.query<{ name: string }>('select quote_ident(current_database()) as name');
  await db.query(`comment on database ${rows[0].name} is '${MARK}'`);
  return 'marked';
}
