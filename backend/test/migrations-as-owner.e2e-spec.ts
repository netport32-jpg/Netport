import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { runMigrations } from '../src/database/migrate';

/**
 * The live database belongs to an ordinary role, not to a superuser as in the other tests. Some
 * statements work only for a superuser, so every migration is run here the way Render runs it.
 */
const id = randomBytes(4).toString('hex');
const name = `netport_test_owner_${id}`;
const password = randomBytes(16).toString('hex');
const as = (user?: string, db = name) => {
  const u = new URL(process.env.MIGRATION_DATABASE_URL!);
  u.pathname = `/${db}`;
  if (user) Object.assign(u, { username: user, password });
  return u.toString();
};
const on = async <T>(url: string, fn: (c: Client) => Promise<T>) => {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
};

beforeAll(() =>
  on(as(undefined, 'postgres'), async (c) => {
    await c.query(`create role ${name} login nosuperuser nobypassrls password '${password}'`);
    await c.query(`create database ${name} owner ${name}`);
  }),
);
afterAll(() =>
  on(as(undefined, 'postgres'), async (c) => {
    await c.query(`drop database if exists ${name} with (force)`);
    await c.query(`drop role if exists ${name}`);
  }),
);

it('runs every migration as an ordinary owner, and the activity log clean-up works there', async () => {
  await runMigrations(as(name));
  // Running them a second time changes nothing.
  await runMigrations(as(name));
  await on(as(name), async (c) => {
    expect((await c.query(`select rolsuper from pg_roles where rolname = current_user`)).rows[0].rolsuper).toBe(false);
    await c.query(`select set_config('app.bypass_rls', 'on', false)`);
    await c.query(`insert into audit_logs (scope, actor_type, actor_name, action, target_type, created_at)
      values ('platform', 'system', 'T', 'old', 'x', now() - interval '3 years'), ('platform', 'system', 'T', 'new', 'x', now())`);
    await c.query(`select set_config('app.bypass_rls', '', false)`);
    const clean = async () => (await c.query(`select erase_old_activity(100) as n, current_setting('app.bypass_rls', true) as bypass, current_setting('app.old_activity', true) as old`)).rows[0];
    expect((await clean()).n).toBe(0); // the rule is off
    await c.query(`begin; select set_config('app.bypass_rls', 'on', true); insert into record_rules (key, enabled, changed_by_name) values ('activity_log', true, 'T'); commit`);
    expect((await clean()).n).toBe(1);
    // It leaves no door open behind it.
    const after = (await c.query(`begin; select 1`), await c.query(`select erase_old_activity(100)`), await c.query(`select current_setting('app.bypass_rls', true) as b, current_setting('app.old_activity', true) as o`));
    expect(after.rows[0]).toEqual({ b: '', o: '' });
    await c.query('rollback');
    await c.query(`select set_config('app.bypass_rls', 'on', false)`);
    expect((await c.query(`select action from audit_logs`)).rows).toEqual([{ action: 'new' }]);
  });
}, 120_000);
