import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

describe('Why am I offline? (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let nas: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    const r = await ctx.http().post('/network/routers').set(auth(a.ownerToken)).send({ name: 'Secret mast router', role: 'pppoe', mode: 'radius' }).expect(201);
    nas = r.body.router.id as string;
    await ctx.admin.query(`update nas_devices set last_heartbeat_at = now() where id = $1`, [nas]);
  });
  afterAll(() => ctx.close());

  const q = (sql: string, args: unknown[]) => ctx.admin.query(sql, args);
  const paid = async () => {
    const c = await createCustomer(ctx, a, a.planId);
    await q(`update subscriptions set status = 'active', started_at = now() - interval '5 days', expires_at = now() + interval '20 days' where customer_id = $1`, [c.id]);
    await q(`update customers set status = 'active' where id = $1`, [c.id]);
    const { rows } = await q(`insert into service_accounts (tenant_id, customer_id, nas_id, type, username) values ($1, $2, $3, 'pppoe', $4) returning id`, [a.tenantId, c.id, nas, `u${c.id.slice(0, 8)}`]);
    return { ...c, account: rows[0].id as string, token: await subscriberLogin(ctx, a, c.phone) };
  };
  const session = (customerId: string, account: string, updated: string, stopped: string | null) =>
    q(
      `insert into radius_sessions (tenant_id, nas_id, service_account_id, customer_id, acct_session_id, username, framed_ip, started_at, updated_at, stopped_at, terminate_cause)
       values ($1, $2, $3, $4, gen_random_uuid()::text, 'u', '10.9.8.7', now() - interval '2 days', now() - $5::interval, now() - $6::interval, case when $6 is null then null else 'Lost-Carrier' end)`,
      [a.tenantId, nas, account, customerId, updated, stopped],
    );
  const mine = async (token: string) => (await ctx.http().get('/me/connection-check').set(auth(token)).expect(200)).body;

  it('follows one customer through the causes, from real records', async () => {
    const c = await paid();
    const up = jest.spyOn(process, 'uptime').mockReturnValue(60);
    expect(await mine(c.token)).toMatchObject({ cause: 'unknown', checkedAt: expect.any(String) });
    await session(c.id, c.account, '40 minutes', '40 minutes');
    expect((await mine(c.token)).cause).toBe('own_equipment');
    await session(c.id, c.account, '1 minute', null);
    expect((await mine(c.token)).cause).toBe('online');

    await q(`update radius_sessions set stopped_at = now() - interval '5 minutes', terminate_cause = 'Lost-Carrier' where customer_id = $1 and stopped_at is null`, [c.id]);
    await q(`update nas_devices set last_heartbeat_at = now() - interval '20 minutes' where id = $1`, [nas]);
    expect((await mine(c.token)).cause).toBe('unknown'); // this server has only just started
    up.mockReturnValue(86_400);
    expect((await mine(c.token)).cause).toBe('isp_unreachable');
    up.mockRestore();
    await q(`update nas_devices set last_heartbeat_at = now() where id = $1`, [nas]);

    const inc = await ctx.http().post('/incidents').set(auth(a.ownerToken)).send({ title: 'Mast down', nasIds: [nas] });
    if (inc.status === 201) {
      await ctx.http().patch(`/incidents/${inc.body.id}`).set(auth(a.ownerToken)).send({ status: 'confirmed' }).expect(200);
      await q(`insert into incident_affected (tenant_id, incident_id, customer_id) values ($1, $2, $3) on conflict do nothing`, [a.tenantId, inc.body.id, c.id]);
      expect(await mine(c.token)).toMatchObject({ cause: 'outage', step: 'wait' });
      await ctx.http().patch(`/incidents/${inc.body.id}`).set(auth(a.ownerToken)).send({ status: 'resolved' }).expect(200);
    } else throw new Error(`incident: ${inc.status} ${JSON.stringify(inc.body)}`);

    const command = (status: string, key: string, action = 'restore') =>
      q(`insert into access_commands (tenant_id, customer_id, target_type, target_id, action, status, idempotency_key, requested_by_type) values ($1, $2, 'service_account', $3, $4, $5, $6, 'system')`, [a.tenantId, c.id, c.account, action, status, key]);
    await command('queued', `k1-${c.id}`);
    expect(await mine(c.token)).toMatchObject({ cause: 'connecting', step: 'wait' });
    await q(`update access_commands set status = 'failed' where customer_id = $1`, [c.id]);
    expect(await mine(c.token)).toMatchObject({ cause: 'connecting', step: 'support' });
    // A later order that worked makes the old failure history.
    await command('applied', `k2-${c.id}`);
    expect((await mine(c.token)).cause).toBe('own_equipment');

    await q(`update subscriptions set expires_at = now() - interval '1 hour' where customer_id = $1`, [c.id]);
    expect(await mine(c.token)).toMatchObject({ cause: 'payment_needed', step: 'pay' });
    await q(`insert into payments (tenant_id, customer_id, provider, method, status, amount, claimed_reference) values ($1, $2, 'mpesa', 'manual', 'pending_approval', 1000, 'SECRETCODE')`, [a.tenantId, c.id]);
    expect((await mine(c.token)).cause).toBe('payment_checking');
    await q(`update customers set status = 'suspended', suspension_reason = 'abuse', suspension_note = 'Torrents for the whole street' where id = $1`, [c.id]);
    // Blocked customers are signed out; staff still see the reason.
    await ctx.http().get('/me/connection-check').set(auth(c.token)).expect(401);
    const s = (await ctx.http().get(`/customers/${c.id}/connection-check`).set(auth(a.ownerToken)).expect(200)).body;
    expect(s).toMatchObject({ cause: 'suspended', step: 'support' });
    // What staff wrote down is theirs.
    expect(JSON.stringify(s)).not.toMatch(/Torrents|SECRETCODE|Secret mast|10\.9\.8\.7/);
  });

  it('counts data the way the sign-in check does', async () => {
    const c = await paid();
    await session(c.id, c.account, '40 minutes', '40 minutes');
    await q(`update plans set data_cap_mb = 100 where id = $1`, [a.planId]);
    await q(`update radius_sessions set input_bytes = 104857600 where customer_id = $1`, [c.id]);
    expect((await mine(c.token)).cause).toBe('data_used');
    await q(`update plans set fup_mbps = 1 where id = $1`, [a.planId]);
    expect((await mine(c.token)).cause).toBe('own_equipment');
    await q(`update plans set data_cap_mb = null, fup_mbps = null where id = $1`, [a.planId]);
  });

  it('gives staff the same answer, and nobody else anything', async () => {
    const c = await paid();
    await session(c.id, c.account, '1 minute', null);
    const cs = await inviteStaff(ctx, a, 'customer_service');
    const staff = (await ctx.http().get(`/customers/${c.id}/connection-check`).set(auth(cs.token)).expect(200)).body;
    expect(staff).toMatchObject({ cause: 'online', title: (await mine(c.token)).title });
    expect(JSON.stringify(staff)).not.toContain('Secret mast');
    await ctx.http().get(`/customers/${c.id}/connection-check`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().get(`/customers/${c.id}/connection-check`).set(auth(c.token)).expect(403);
    await ctx.http().get('/me/connection-check').set(auth(cs.token)).expect(403);
    await ctx.http().get('/me/connection-check').expect(401);
    await ctx.http().delete(`/customers/${c.id}`).set(auth(a.ownerToken)).expect(200);
    await ctx.http().get(`/customers/${c.id}/connection-check`).set(auth(a.ownerToken)).expect(404);
  });
});
