import { Pool } from 'pg';

/**
 * Tenant isolation invariant: every table with a tenant_id column has row-level security
 * enabled AND forced, with a policy. A new table without RLS fails CI here, before it can
 * leak one ISP's rows to another.
 */
describe('Row-level security coverage', () => {
  let admin: Pool;
  beforeAll(() => {
    admin = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 1 });
  });
  afterAll(async () => admin?.end());

  it('every tenant-scoped table enforces RLS with a policy', async () => {
    const { rows } = await admin.query<{ table: string; rls: boolean; force: boolean; policies: number }>(`
      select c.relname as table, c.relrowsecurity as rls, c.relforcerowsecurity as force,
             (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
      where c.relkind in ('r', 'p')
        and exists (select 1 from information_schema.columns col
                    where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'tenant_id')
      order by 1`);
    expect(rows.length).toBeGreaterThan(20);
    const unprotected = rows.filter((r) => !r.rls || !r.force || r.policies === 0).map((r) => r.table);
    expect(unprotected).toEqual([]);
  });

  it('policies on required tenant columns can use an index', async () => {
    const { rows } = await admin.query<{ table: string }>(`
      select c.relname as table from pg_policy p
      join pg_class c on c.oid = p.polrelid
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and a.attnotnull
      where pg_get_expr(p.polqual, p.polrelid) like '%app_rls_bypass() OR%'`);
    // Write new policies as: tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()
    expect(rows.map((r) => r.table)).toEqual([]);
  });

  it('shows one ISP its own rows, system work every row, and no scope no rows', async () => {
    const app = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    const seen = async (setting?: [string, string]) => {
      const c = await app.connect();
      try {
        await c.query('begin');
        if (setting) await c.query('select set_config($1, $2, true)', setting);
        const { rows } = await c.query<{ t: string }>('select distinct tenant_id t from tenant_settings order by 1');
        await c.query('rollback');
        return rows.map((r) => r.t);
      } finally {
        c.release();
      }
    };
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const { rows } = await admin.query<{ id: string }>(`with b as (select set_config('app.bypass_rls', 'on', false)) insert into tenants (slug, name, owner_name, owner_email, owner_phone) select 'rls-' || gen_random_uuid(), 'RLS ${n}', 'Test', 'rls@test.invalid', '254700000000' from b returning id`);
      ids.push(rows[0].id);
      await admin.query("insert into tenant_settings (tenant_id, account_prefix) values ($1, 'RLS') on conflict do nothing", [rows[0].id]);
    }
    expect(await seen()).toEqual([]);
    expect(await seen(['app.tenant_id', ids[0]])).toEqual([ids[0]]);
    expect(await seen(['app.bypass_rls', 'on'])).toEqual(expect.arrayContaining(ids));
    await admin.query('delete from tenants where id = any($1)', [ids]);
    await admin.query(`select set_config('app.bypass_rls', '', false)`);
    await app.end();
  });

  it('the runtime role cannot bypass RLS', async () => {
    const { rows } = await admin.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      `select rolbypassrls, rolsuper from pg_roles where rolname = current_setting('app.runtime_role', true) or rolname = 'netport_app' limit 1`,
    );
    expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });
});
