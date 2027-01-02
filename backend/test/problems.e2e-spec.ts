import { hashPassword } from '../src/auth/passwords';
import { auth, createCustomer, createTestContext, enrollAtSignIn, PASSWORD, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

describe('Problems at one ISP', () => {
  let ctx: TestContext;
  let root: string;
  const q = async (text: string, values: unknown[] = []) => (await ctx.admin.query(text, values)).rows;
  const problems = async (t: TenantFixture) => (await ctx.http().get(`/platform/tenants/${t.tenantId}/problems`).set(auth(root)).expect(200)).body;
  /** An ISP with two customers and no messages of its own yet. */
  const isp = async () => {
    const t = await setupTenant(ctx);
    const a = await createCustomer(ctx, t, t.planId);
    const b = await createCustomer(ctx, t, t.planId);
    await q(`delete from message_delivery_logs where tenant_id = $1`, [t.tenantId]);
    return { t, a, b };
  };
  const keys = async (t: TenantFixture) => (await problems(t)).problems.map((p: { key: string }) => p.key);
  const sms = (t: TenantFixture, status: string, ago: string, to = '0712***001', error: string | null = null) =>
    q(`insert into message_delivery_logs (tenant_id, channel, message_class, to_masked, status, error, created_at) values ($1, 'sms', 'lifecycle', $2, $3, $4, now() - $5::interval)`, [t.tenantId, to, status, error, ago]);
  const pay = (t: TenantFixture, customerId: string, status: string, ago: string, reason: string | null = null) =>
    q(
      `insert into payments (tenant_id, customer_id, amount, status, provider, method, failure_reason, created_at, paid_at)
       values ($1, $2, 1000, $3, 'mpesa', 'mpesa_stk', $4, now() - $5::interval, case when $3 = 'success' then now() - $5::interval end)`,
      [t.tenantId, customerId, status, reason, ago],
    );

  beforeAll(async () => {
    ctx = await createTestContext();
    const email = `${uniq('root')}@netport.test`;
    await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body;
    root = (await enrollAtSignIn(ctx, challenge, email)).body.accessToken;
  });
  afterAll(() => ctx.close());

  it('groups repeats, puts the worst first, and hides names and raw errors', async () => {
    const { t, a, b } = await isp();
    const other = await setupTenant(ctx);
    expect((await problems(t)).problems).toEqual([]);

    for (const ago of ['3 hours', '2 hours', '1 hour']) await sms(t, 'failed', ago, `0712***${ago[0]}00`, 'secret-key-123 refused');
    await pay(t, a.id, 'success', '5 hours');
    for (const [c, ago] of [[a, '4 hours'], [b, '3 hours'], [b, '2 hours']] as const) await pay(t, c.id, 'failed', ago, 'Invalid credentials secret-key-123');
    const list = (await problems(t)).problems;
    expect(list.map((p: { key: string }) => p.key)).toEqual(['payments.failing', 'sms.failing']);
    expect(list[0]).toMatchObject({ level: 'urgent', times: 3, customers: 2 });
    expect(Date.now() - Date.parse(list[0].since)).toBeGreaterThan(3.9 * 3_600_000);
    expect(list[1]).toMatchObject({ level: 'warning', times: 3, customers: 3 });
    const words = JSON.stringify(list);
    const names = (await q(`select full_name from customers where tenant_id = $1`, [t.tenantId])).map((r) => r.full_name as string);
    for (const hidden of ['secret-key-123', '0712***', ...names]) expect(words).not.toContain(hidden);
    expect(await keys(other)).toEqual([]);

    // The first good one ends it.
    await pay(t, a.id, 'success', '1 minute');
    await sms(t, 'sent', '1 minute');
    expect(await keys(t)).toEqual([]);
  });

  it('still shows it while a third of the day fails, with good ones in between', async () => {
    const { t } = await isp();
    for (let i = 1; i <= 10; i++) await sms(t, 'failed', `${i} hours`);
    for (let i = 1; i <= 20; i++) await sms(t, 'sent', `${i * 30} minutes`);
    expect((await problems(t)).problems).toMatchObject([{ key: 'sms.failing', times: 10 }]);
    for (let i = 1; i <= 20; i++) await sms(t, 'sent', `${i} minutes`);
    expect(await keys(t)).toEqual([]);
  });

  it('does not blame the ISP for a customer who cancels', async () => {
    const { t, a: c } = await isp();
    for (let i = 1; i < 6; i++) await pay(t, c.id, 'failed', `${i} hours`, 'Request cancelled by user');
    await pay(t, c.id, 'failed', '9 hours', 'The balance is insufficient for the transaction');
    expect(await keys(t)).toEqual([]);
  });

  it('sees routers that went quiet, refused commands, an empty balance, waiting work and locked staff', async () => {
    const { t, a: c } = await isp();
    const nas = (await q(
      `insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, onboarding, last_heartbeat_at) values ($1, 'Kasarani mast', '10.0.0.1', 'u', 'x', 'adopted', now() - interval '20 minutes') returning id`,
      [t.tenantId],
    ))[0].id;
    await sms(t, 'skipped_unpaid', '1 hour');
    const command = (status: string, ago: string) =>
      q(
        `insert into access_commands (tenant_id, customer_id, target_type, target_id, action, status, idempotency_key, requested_by_type, created_at) values ($1, $2, 'service_account', $2, 'restore', $3, gen_random_uuid()::text, 'system', now() - $4::interval)`,
        [t.tenantId, c.id, status, ago],
      );
    await command('failed', '2 hours');
    await q(`update staff_users set locked_until = now() + interval '10 minutes' where tenant_id = $1`, [t.tenantId]);
    expect((await keys(t)).sort()).toEqual(['routers.commands', 'routers.offline', 'sign_in.locked', 'sms.balance']);
    expect((await problems(t)).problems.find((p: { key: string }) => p.key === 'routers.offline').title).toBe('1 router is offline: Kasarani mast');

    await command('queued', '30 minutes');
    expect(await keys(t)).toContain('jobs.stuck');
    await q(`update nas_devices set last_heartbeat_at = now() where id = $1`, [nas]);
    await q(`update access_commands set status = 'applied' where tenant_id = $1 and status = 'queued'`, [t.tenantId]);
    await q(`update staff_users set locked_until = null where tenant_id = $1`, [t.tenantId]);
    expect(await keys(t)).toEqual(['sms.balance']);
  });

  it('is for NetPort only', async () => {
    const t = await setupTenant(ctx);
    await ctx.http().get(`/platform/tenants/${t.tenantId}/problems`).set(auth(t.ownerToken)).expect(403);
    await ctx.http().get(`/platform/tenants/${crypto.randomUUID()}/problems`).set(auth(root)).expect(404);
  });
});
