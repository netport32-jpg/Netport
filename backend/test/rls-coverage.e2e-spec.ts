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

  it('the runtime role cannot bypass RLS', async () => {
    const { rows } = await admin.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      `select rolbypassrls, rolsuper from pg_roles where rolname = current_setting('app.runtime_role', true) or rolname = 'netport_app' limit 1`,
    );
    expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });
});
