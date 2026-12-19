import { encryptSecret, hashToken } from '../src/common/crypto';
import { RouterAdapterFactory } from '../src/network/adapters';
import { ReconcilerService } from '../src/network/reconciler.service';
import { QUEUES } from '../src/queues/queue.service';
import { auth, createCustomer, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

type RouterAccount = { type: 'pppoe' | 'hotspot'; username: string; disabled: boolean; profile: string | null };

/**
 * API-mode routers keep their own secrets; anything that happened while one was unreachable is
 * put right by the reconciler from NetPort's records, never the other way round.
 */
describe('API-mode reconciler', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let nasId: string;
  let onRouter: RouterAccount[];
  const agentToken = `agent-${Date.now()}-reconcile-token`;

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
    await ctx.http().patch(`/plans/${t.planId}`).set(auth(t.ownerToken)).send({ serviceProfile: 'home-10m' }).expect(200);
    const { rows } = await ctx.admin.query(
      `insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, mode, last_seen_at, last_heartbeat_at, agent_token_hash)
       values ($1, 'core', '10.64.0.40', 'api', $2, 'api', now(), now() - interval '1 hour', $3) returning id`,
      [t.tenantId, encryptSecret('router-pw', t.tenantId), hashToken(agentToken)],
    );
    nasId = rows[0].id;
    jest.spyOn(ctx.app.get(RouterAdapterFactory), 'core').mockImplementation(() => ({ listAccounts: () => Promise.resolve(onRouter) }) as never);
  });
  afterAll(async () => ctx?.close());

  async function account(username: string, paid: boolean) {
    const c = await createCustomer(ctx, t, t.planId);
    if (paid) await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: t.planPrice, note: 'cash' }).expect(201);
    const res = await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId, type: 'pppoe', username, password: 'pw123456' }).expect(201);
    // Commands from provisioning are not what this test is about.
    await ctx.admin.query(`delete from access_commands where customer_id = $1`, [c.id]);
    return { customerId: c.id, accountId: res.body.id as string };
  }

  it('queues restore for paid-but-disabled, suspend for lapsed-but-enabled, fixes speed; ignores strangers', async () => {
    const paid = await account('rc-paid', true);
    const lapsed = await account('rc-lapsed', false);
    const slow = await account('rc-slow', true);
    await account('rc-missing', true);
    onRouter = [
      { type: 'pppoe', username: 'rc-paid', disabled: true, profile: 'home-10m' },
      { type: 'pppoe', username: 'rc-lapsed', disabled: false, profile: 'home-10m' },
      { type: 'pppoe', username: 'rc-slow', disabled: false, profile: 'home-5m' },
      { type: 'pppoe', username: 'neighbour-wifi', disabled: false, profile: 'default' },
    ];

    const now = new Date();
    const result = await ctx.app.get(ReconcilerService).reconcile(t.tenantId, nasId, now);
    expect(result).toMatchObject({ queued: { restore: 1, suspend: 1, set_profile: 1 }, missing: 1, unknown: 1 });

    const cmds = await ctx.admin.query(`select target_id, action, requested_by_type from access_commands where tenant_id = $1 order by action`, [t.tenantId]);
    expect(cmds.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target_id: paid.accountId, action: 'restore', requested_by_type: 'system' }),
        expect.objectContaining({ target_id: lapsed.accountId, action: 'suspend' }),
        expect.objectContaining({ target_id: slow.accountId, action: 'set_profile' }),
      ]),
    );

    // Re-running in the same window is a no-op (idempotency keys), not a second round of commands.
    await ctx.app.get(ReconcilerService).reconcile(t.tenantId, nasId, now);
    const again = await ctx.admin.query(`select count(*)::int as n from access_commands where tenant_id = $1`, [t.tenantId]);
    expect(again.rows[0].n).toBe(cmds.rows.length);
  });

  it('an unreachable router is skipped with a reason, nothing is queued', async () => {
    jest.spyOn(ctx.app.get(RouterAdapterFactory), 'core').mockImplementationOnce(() => ({ listAccounts: () => Promise.reject(new Error('Router unreachable: timeout')) }) as never);
    const before = (await ctx.admin.query(`select count(*)::int as n from access_commands where tenant_id = $1`, [t.tenantId])).rows[0].n;
    const result = await ctx.app.get(ReconcilerService).reconcile(t.tenantId, nasId);
    expect(result.error).toMatch(/unreachable/);
    expect((await ctx.admin.query(`select count(*)::int as n from access_commands where tenant_id = $1`, [t.tenantId])).rows[0].n).toBe(before);
  });

  it('a router reporting in after a long gap triggers a reconcile of that router', async () => {
    ctx.queue.take(QUEUES.access);
    await ctx.http().post('/r/heartbeat').set('Authorization', `Bearer ${agentToken}`).send({ cpu: 3 }).expect(201);
    const jobs = ctx.queue.take(QUEUES.access, 'reconcile-nas');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toEqual({ tenantId: t.tenantId, nasId });
  });
});
