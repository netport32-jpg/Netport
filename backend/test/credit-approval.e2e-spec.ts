import { randomUUID } from 'node:crypto';
import { auth, createCustomer, createTestContext, inviteStaff, inviteStaffWithRoles, setupTenant, stepUp, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(180_000);

describe('Credit given by hand: a daily limit per person, then a second person (e2e)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;
  type Staff = { id: string; token: string; email: string };
  const q = async <T = Record<string, any>>(text: string, v: unknown[] = []) => (await ctx.admin.query(text, v)).rows as T[];
  const balance = async (id: string) => Number((await q('select coalesce(sum(amount), 0)::int s from customer_credits where customer_id = $1', [id]))[0].s);
  const give = (token: string, customerId: string, amount: number, requestKey?: string) =>
    ctx.http().post(`/customers/${customerId}/credit`).set(auth(token)).send({ amount, note: 'Goodwill credit', ...(requestKey ? { requestKey } : {}) });
  const decide = (token: string, id: string, what: 'approve' | 'reject' | 'cancel') => ctx.http().post(`/approvals/${id}/${what}`).set(auth(token)).send(what === 'cancel' ? undefined : {});
  const logs = async (customerId: string) => (await q<{ action: string }>(`select action from audit_logs where target_id = $1 and action like 'customer.credit%' order by created_at`, [customerId])).map((r) => r.action);
  /** May edit customers and approve payments: what giving credit needs. */
  const clerk = async (isp: TenantFixture, permissions = ['customers.view', 'customers.edit', 'payments.view', 'payments.approve']): Promise<Staff> => {
    const from = (await ctx.http().get('/roles').set(auth(isp.ownerToken)).expect(200)).body.data.find((x: { slug: string }) => x.slug === 'marketing') as { id: string };
    const role = await ctx.http().post('/roles/clone').set(auth(isp.ownerToken)).send({ sourceRoleId: from.id, name: uniq('Role ') }).expect(201);
    await ctx.http().put(`/roles/${role.body.id}/permissions`).set(auth(isp.ownerToken)).send({ permissions }).expect(200);
    return inviteStaffWithRoles(ctx, isp, [role.body.id as string]);
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    [t, other] = [await setupTenant(ctx), await setupTenant(ctx)];
  });
  afterAll(() => ctx.close());

  it('gives up to KES 5,000 a day alone; the next shilling waits and changes nothing', async () => {
    const [me, c, d] = [await clerk(t), await createCustomer(ctx, t), await createCustomer(ctx, t)];
    const first = await give(me.token, c.id, 3000).expect(201);
    expect(first.body).toEqual({ status: 'applied', balance: 3000, settledInvoices: [] });
    // Split over customers: still one person, one day.
    await give(me.token, d.id, 2000).expect(201);
    const over = await give(me.token, d.id, 1).expect(201);
    expect(over.body).toMatchObject({ status: 'pending_approval', approvalId: expect.any(String), message: expect.stringContaining('KES 5,000 a day') });
    expect(await balance(d.id)).toBe(2000);
    const lim = await ctx.http().get('/approvals/credit-limit').set(auth(me.token)).expect(200);
    expect(lim.body).toEqual({ limitKes: 5000, givenTodayKes: 5000, takenTodayKes: 0, canChange: false });
    expect(await logs(d.id)).toEqual(['customer.credit_adjust', 'customer.credit_requested']);
  });

  it('counts per Nairobi day', async () => {
    const [me, c] = [await clerk(t), await createCustomer(ctx, t)];
    await q(
      `insert into customer_credits (tenant_id, customer_id, amount, kind, note, created_by_id, request_key, created_at)
       values ($1, $2, 5000, 'adjustment', 'yesterday', $3, gen_random_uuid(), (date_trunc('day', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi') - interval '1 minute')`,
      [t.tenantId, c.id, me.id],
    );
    expect((await give(me.token, c.id, 5000)).body.status).toBe('applied');
    expect((await give(me.token, c.id, 1)).body.status).toBe('pending_approval');
  });

  it('taking money off is counted apart: it neither makes room to give more nor goes without a limit', async () => {
    const [me, c] = [await clerk(t), await createCustomer(ctx, t)];
    expect((await give(me.token, c.id, 5000)).body.status).toBe('applied');
    expect((await give(me.token, c.id, -4000)).body).toMatchObject({ status: 'applied', balance: 1000 });
    expect((await give(me.token, c.id, 4000)).body.status).toBe('pending_approval');
    const d = await createCustomer(ctx, t);
    expect((await give(me.token, d.id, -1001)).body.status).toBe('pending_approval');
    expect(await balance(d.id)).toBe(0);
  });

  it('holds under requests at the same moment', async () => {
    const me = await clerk(t);
    const people = await Promise.all(Array.from({ length: 8 }, () => createCustomer(ctx, t)));
    const res = await Promise.all(people.map((c) => give(me.token, c.id, 1000)));
    expect(res.filter((r) => r.body.status === 'applied')).toHaveLength(5);
    expect(res.filter((r) => r.body.status === 'pending_approval')).toHaveLength(3);
    expect(Number((await q('select sum(amount)::int s from customer_credits where created_by_id = $1', [me.id]))[0].s)).toBe(5000);
  });

  it('the same click twice, also at the same moment, is one credit or one request', async () => {
    const [me, c] = [await clerk(t), await createCustomer(ctx, t)];
    const key = randomUUID();
    const twice = await Promise.all([give(me.token, c.id, 400, key), give(me.token, c.id, 400, key)]);
    expect(twice.map((r) => [r.status, r.body.status, r.body.balance])).toEqual([[201, 'applied', 400], [201, 'applied', 400]]);
    expect((await give(me.token, c.id, 500, key)).body.error).toBe('REQUEST_KEY_USED');
    const big = randomUUID();
    const [x, y] = await Promise.all([give(me.token, c.id, 9000, big), give(me.token, c.id, 9000, big)]);
    expect([x.body.status, y.body.status]).toEqual(['pending_approval', 'pending_approval']);
    expect(x.body.approvalId).toBe(y.body.approvalId);
    expect((await give(me.token, c.id, 8000)).body.error).toBe('APPROVAL_PENDING');
    expect(await balance(c.id)).toBe(400);
  });

  it('a different person with the right permission approves; twice at once gives it once', async () => {
    const [me, peer, c] = [await clerk(t), await clerk(t), await createCustomer(ctx, t)];
    const { approvalId } = (await give(me.token, c.id, 12_000).expect(201)).body;
    expect((await decide(me.token, approvalId, 'approve').expect(403)).body.error).toBe('MAKER_CHECKER');
    // Extra time only: neither sees nor decides on money.
    const agent = await inviteStaff(ctx, t, 'customer_service');
    expect((await ctx.http().get('/approvals').set(auth(agent.token)).expect(200)).body.data.filter((a: { kind: string }) => a.kind === 'credit')).toEqual([]);
    expect((await decide(agent.token, approvalId, 'approve').expect(403)).body.error).toBe('MISSING_PERMISSION');
    const tech = await inviteStaff(ctx, t, 'tech_support');
    await decide(tech.token, approvalId, 'approve').expect(403);
    await give(agent.token, c.id, 10).expect(403);
    await decide(other.ownerToken, approvalId, 'approve').expect(404);

    const seen = (await ctx.http().get('/approvals').set(auth(peer.token)).expect(200)).body.data.find((a: { id: string }) => a.id === approvalId);
    expect(seen).toMatchObject({ kind: 'credit', amountKes: 12_000, note: 'Goodwill credit', customerId: c.id, requestedById: me.id });
    expect((await ctx.http().get('/workspace/nav-counts').set(auth(peer.token))).body['/admin/approvals'] ?? 1).toBeGreaterThan(0);

    const both = await Promise.all([decide(peer.token, approvalId, 'approve'), decide(t.ownerToken, approvalId, 'approve')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await balance(c.id)).toBe(12_000);
    expect(await q('select created_by_id, approval_id from customer_credits where customer_id = $1', [c.id])).toEqual([{ created_by_id: me.id, approval_id: approvalId }]);
    expect(await logs(c.id)).toEqual(['customer.credit_requested', 'customer.credit_approved']);
    // Approved credit had its second person, so it does not use up the day.
    expect((await give(me.token, c.id, 5000)).body.status).toBe('applied');
  });

  it('reject, cancel and expire give nothing and are written down', async () => {
    const [me, peer, c] = [await clerk(t), await clerk(t), await createCustomer(ctx, t)];
    const ask = async () => (await give(me.token, c.id, 7000).expect(201)).body.approvalId as string;
    const one = await ask();
    expect((await decide(me.token, one, 'reject').expect(403)).body.error).toBe('MAKER_CHECKER');
    await decide(peer.token, one, 'reject').expect(200);
    await decide(peer.token, one, 'approve').expect(409);
    const two = await ask();
    await decide(peer.token, two, 'cancel').expect(404);
    await decide(me.token, two, 'cancel').expect(200);
    const three = await ask();
    await q(`update approval_requests set expires_at = now() - interval '1 minute' where id = $1`, [three]);
    expect((await decide(peer.token, three, 'approve').expect(409)).body.error).toBe('APPROVAL_EXPIRED');
    expect((await q('select status from approval_requests where id = $1', [three]))[0].status).toBe('expired');
    const four = await ask();
    await q(`update approval_requests set expires_at = now() - interval '1 minute' where id = $1`, [four]);
    // An old request nobody decided on does not block a new one.
    await ask();
    expect(await balance(c.id)).toBe(0);
    expect(await logs(c.id)).toEqual(['requested', 'rejected', 'requested', 'cancelled', 'requested', 'expired', 'requested', 'expired', 'requested'].map((x) => `customer.credit_${x}`));
  });

  it('a customer deleted meanwhile gets nothing', async () => {
    const [me, peer, c] = [await clerk(t), await clerk(t), await createCustomer(ctx, t)];
    const { approvalId } = (await give(me.token, c.id, 7000).expect(201)).body;
    await ctx.http().delete(`/customers/${c.id}`).set(auth(t.ownerToken)).expect(200);
    await decide(peer.token, approvalId, 'approve').expect(404);
    expect(await balance(c.id)).toBe(0);
  });

  it('only an owner who works alone approves their own, and only after confirming it is them', async () => {
    const isp = await setupTenant(ctx);
    const c = await createCustomer(ctx, isp);
    const ask = async () => (await give(isp.ownerToken, c.id, 6000).expect(201)).body.approvalId as string;
    const first = await ask();
    await q(`update sessions set step_up_at = null where principal_id = (select id from staff_users where tenant_id = $1 and is_owner)`, [isp.tenantId]);
    expect((await decide(isp.ownerToken, first, 'approve').expect(403)).body.error).toBe('STEP_UP_REQUIRED');
    await stepUp(ctx, isp.ownerToken, isp.ownerEmail);
    await decide(isp.ownerToken, first, 'approve').expect(200);
    expect(await balance(c.id)).toBe(6000);
    const second = await ask();
    await clerk(isp);
    expect((await decide(isp.ownerToken, second, 'approve').expect(403)).body.error).toBe('MAKER_CHECKER');
  });

  it('the owner sets the limit, nobody else, and 0 means every credit needs a second person', async () => {
    const isp = await setupTenant(ctx);
    const [me, c] = [await clerk(isp), await createCustomer(ctx, isp)];
    const set = (token: string, limitKes: unknown) => ctx.http().put('/approvals/credit-limit').set(auth(token)).send({ limitKes });
    await set(me.token, 100_000).expect(403);
    await stepUp(ctx, isp.ownerToken, isp.ownerEmail);
    for (const bad of [-1, 1.5, '12', 1_000_001, null]) await set(isp.ownerToken, bad).expect(400);
    expect((await set(isp.ownerToken, 0).expect(200)).body).toMatchObject({ limitKes: 0, canChange: true });
    expect((await give(me.token, c.id, 1)).body.status).toBe('pending_approval');
    expect((await q(`select metadata from audit_logs where tenant_id = $1 and action = 'settings.credit_limit'`, [isp.tenantId])).map((r) => r.metadata)).toEqual([{ from: 5000, to: 0 }]);
    // The other ISPs keep theirs.
    expect((await ctx.http().get('/approvals/credit-limit').set(auth(t.ownerToken))).body.limitKes).toBe(5000);
  });

  it('the server version before this one cannot approve a credit request as extra time', async () => {
    const [me, c] = [await clerk(t), await createCustomer(ctx, t, t.planId)];
    const { approvalId } = (await give(me.token, c.id, 7000).expect(201)).body;
    const [{ payload }] = await q('select payload from approval_requests where id = $1', [approvalId]);
    // It reads mode and until; a date in the past is refused by its own rule.
    expect(payload).toMatchObject({ mode: 'until' });
    expect(new Date(payload.until as string).getTime()).toBeLessThan(Date.now());
    expect(payload.amount).toBeUndefined();
  });
});
