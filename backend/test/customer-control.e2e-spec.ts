import { HubClient } from '../src/network/hub.client';
import {
  auth,
  createCustomer,
  createTestContext,
  enrollTotp,
  inviteStaff,
  PASSWORD,
  setupTenant,
  type TenantFixture,
  type TestContext,
} from './helpers';

const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };
const rad = (attrs: Record<string, string | number>) =>
  Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { type: typeof v === 'number' ? 'integer' : 'string', value: [v] }]));

jest.setTimeout(120_000);

/** MASTER_PLAN §23 customer control and §7 Today / Queue. */
describe('Customer control and Today (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let disconnect: jest.SpyInstance;
  let cs: { id: string; token: string; email: string };
  let cs2: { id: string; token: string; email: string };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    disconnect = jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    cs = await inviteStaff(ctx, a, 'customer_service');
    cs2 = await inviteStaff(ctx, a, 'customer_service');
  });
  afterAll(() => ctx.close());

  /** RADIUS router + PPPoE customer with a live session. */
  async function provision(t: TenantFixture, opts: { paid?: boolean } = {}) {
    const router = await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201);
    const c = await createCustomer(ctx, t, t.planId);
    if (opts.paid !== false) await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: t.planPrice, note: 'cash' }).expect(201);
    const username = `ppp-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
    const sa = await ctx
      .http()
      .post('/network/service-accounts')
      .set(auth(t.ownerToken))
      .send({ customerId: c.id, nasId: router.body.router.id, type: 'pppoe', username, password: 'Initial-pw1' })
      .expect(201);
    return { customer: c, accountId: sa.body.id as string, username, nasIp: router.body.router.tunnelIp as string };
  }
  const expiry = async (customerId: string) =>
    (await ctx.admin.query(`select expires_at, status from subscriptions where customer_id = $1`, [customerId])).rows[0] as { expires_at: Date; status: string };

  it('gives time within the role limit at once, and sends bigger extensions to a second person', async () => {
    const p = await provision(a);
    const before = (await expiry(p.customer.id)).expires_at;

    const small = await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 2, unit: 'days', reason: 'outage' }).expect(200);
    expect(small.body).toMatchObject({ status: 'applied', seconds: 2 * 86_400, reconnected: false });
    expect((await expiry(p.customer.id)).expires_at.getTime()).toBe(before.getTime() + 2 * 86_400_000);
    const ext = await ctx.admin.query(`select reason, seconds, created_by_id from service_extensions where customer_id = $1`, [p.customer.id]);
    expect(ext.rows).toEqual([{ reason: 'outage', seconds: 172800, created_by_id: cs.id }]);

    // Reason is required; customer service can't give 10 days alone.
    await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 1, unit: 'days' }).expect(400);
    const big = await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 10, unit: 'days', reason: 'goodwill', note: 'VIP' }).expect(200);
    expect(big.body.status).toBe('pending_approval');
    const dup = await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 9, unit: 'days', reason: 'goodwill' });
    expect(dup.body.error).toBe('APPROVAL_PENDING');

    const self = await ctx.http().post(`/approvals/${big.body.approvalId}/approve`).set(auth(cs.token)).send({});
    expect(self.body.error).toBe('MAKER_CHECKER');
    const peer = await ctx.http().post(`/approvals/${big.body.approvalId}/approve`).set(auth(cs2.token)).send({});
    expect(peer.body.error).toBe('APPROVAL_LIMIT');

    const list = await ctx.http().get('/approvals').set(auth(a.ownerToken)).expect(200);
    expect(list.body.data[0]).toMatchObject({ id: big.body.approvalId, duration: '10 days', reason: 'goodwill', note: 'VIP', requestedBy: 'Staff Member' });
    const today = await ctx.http().get('/dashboard/today').set(auth(a.ownerToken)).expect(200);
    expect(today.body.approvals.waiting).toBe(1);

    const ok = await ctx.http().post(`/approvals/${big.body.approvalId}/approve`).set(auth(a.ownerToken)).send({ note: 'fine' }).expect(200);
    expect(ok.body.status).toBe('approved');
    expect((await expiry(p.customer.id)).expires_at.getTime()).toBe(before.getTime() + 12 * 86_400_000);
    await ctx.http().post(`/approvals/${big.body.approvalId}/approve`).set(auth(a.ownerToken)).send({}).expect(409);

    // Reject and cancel paths.
    const r2 = await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 20, unit: 'days', reason: 'promo' }).expect(200);
    await ctx.http().post(`/approvals/${r2.body.approvalId}/reject`).set(auth(a.ownerToken)).send({ note: 'no' }).expect(200);
    const r3 = await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 20, unit: 'days', reason: 'promo' }).expect(200);
    await ctx.http().post(`/approvals/${r3.body.approvalId}/cancel`).set(auth(cs2.token)).expect(404);
    await ctx.http().post(`/approvals/${r3.body.approvalId}/cancel`).set(auth(cs.token)).expect(200);

    // Another ISP can't see or act on it.
    await ctx.http().post(`/approvals/${big.body.approvalId}/approve`).set(auth(b.ownerToken)).send({}).expect(404);
    await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(b.ownerToken)).send({ amount: 1, unit: 'days', reason: 'outage' }).expect(404);
  });

  it('reconnects a lapsed customer when given time', async () => {
    const p = await provision(a, { paid: false });
    const res = await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(a.ownerToken)).send({ amount: 6, unit: 'hours', reason: 'goodwill' }).expect(200);
    expect(res.body.reconnected).toBe(true);
    expect((await expiry(p.customer.id)).status).toBe('active');
    const cmd = await ctx.admin.query(`select action from access_commands where customer_id = $1 order by created_at desc limit 1`, [p.customer.id]);
    expect(cmd.rows[0].action).toBe('restore');
    const acct = await ctx.admin.query(`select status from service_accounts where id = $1`, [p.accountId]);
    expect(acct.rows[0].status).toBe('active');
  });

  it('reveals a service password only with permission, a second factor and a reason, and logs it', async () => {
    const p = await provision(a);
    await ctx.http().post(`/service-accounts/${p.accountId}/reveal`).set(auth(cs.token)).send({ reason: 'customer setup' }).expect(403);

    const tech = await inviteStaff(ctx, a, 'tech_support');
    const blocked = await ctx.http().post(`/service-accounts/${p.accountId}/reveal`).set(auth(tech.token)).send({ reason: 'customer setup' });
    expect(blocked.body.error).toBe('STEP_UP_REQUIRED');
    await enrollTotp(ctx, tech.token, tech.email);
    await ctx.http().post(`/service-accounts/${p.accountId}/reveal`).set(auth(tech.token)).send({ reason: 'no' }).expect(400);
    const shown = await ctx.http().post(`/service-accounts/${p.accountId}/reveal`).set(auth(tech.token)).send({ reason: 'Router reset at site' }).expect(200);
    expect(shown.body).toEqual({ username: p.username, password: 'Initial-pw1' });
    const log = await ctx.admin.query(`select actor_id, metadata from audit_logs where action = 'credentials.reveal' and target_id = $1`, [p.accountId]);
    expect(log.rows[0].actor_id).toBe(tech.id);
    expect(log.rows[0].metadata).toMatchObject({ reason: 'Router reset at site', username: p.username });
    expect(JSON.stringify(log.rows[0].metadata)).not.toContain('Initial-pw1');

    // Regenerate (shown once) and end the live session.
    await ctx.http().post('/radius/accounting').set(HUB).send(rad({ 'NAS-IP-Address': p.nasIp, 'User-Name': p.username, 'Acct-Session-Id': 'cc000001', 'Acct-Status-Type': 'Start' })).expect(204);
    disconnect.mockClear();
    const regen = await ctx.http().post(`/service-accounts/${p.accountId}/password`).set(auth(tech.token)).send({ disconnect: true }).expect(200);
    expect(regen.body.generatedPassword).toBeTruthy();
    expect(regen.body.sessionsEnded).toBe(1);
    expect(disconnect).toHaveBeenCalledWith(expect.objectContaining({ username: p.username }));
    const again = await ctx.http().post(`/service-accounts/${p.accountId}/reveal`).set(auth(tech.token)).send({ reason: 'check new password' }).expect(200);
    expect(again.body.password).toBe(regen.body.generatedPassword);
    await ctx.http().post(`/service-accounts/${p.accountId}/password`).set(auth(tech.token)).send({ password: 'has space' }).expect(400);
  });

  it('sends a temporary portal password the staff never see, and makes the customer change it', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const res = await ctx.http().post(`/customers/${c.id}/portal-password`).set(auth(cs.token)).send({ mode: 'temporary' });
    expect(res.status).toBe(403); // customers.edit needed
    const ok = await ctx.http().post(`/customers/${c.id}/portal-password`).set(auth(a.ownerToken)).send({ mode: 'temporary' }).expect(200);
    expect(ok.body).toEqual({ sent: true, channel: 'sms' });
    expect(JSON.stringify(ok.body)).not.toMatch(/password is/);
    const sms = ctx.sms.sent.filter((m) => m.to === c.phone).at(-1)!;
    const temp = sms.message.match(/password is ([a-z0-9]+)/)![1];

    const login = await ctx.http().post('/auth/subscriber/login').set('X-Tenant-Slug', a.slug).send({ identifier: c.phone, password: temp }).expect(200);
    expect(login.body.mustChangePassword).toBe(true);
    const blocked = await ctx.http().get('/me').set(auth(login.body.accessToken));
    expect(blocked.body.error).toBe('PASSWORD_CHANGE_REQUIRED');
    await ctx.http().post('/auth/password/change').set(auth(login.body.accessToken)).send({ currentPassword: temp, newPassword: PASSWORD }).expect(200);
    await ctx.http().get('/me').set(auth(login.body.accessToken)).expect(200);

    const link = await ctx.http().post(`/customers/${c.id}/portal-password`).set(auth(a.ownerToken)).send({ mode: 'link' }).expect(200);
    expect(link.body.sent).toBe(true);
  });

  it('shows sessions, kicks a live one, and keeps one timeline', async () => {
    const p = await provision(a);
    const session = { 'NAS-IP-Address': p.nasIp, 'User-Name': p.username, 'Acct-Session-Id': 'dd000001', 'Framed-IP-Address': '10.77.0.9', 'Calling-Station-Id': 'aa-bb-cc-dd-ee-77' };
    await ctx.http().post('/radius/accounting').set(HUB).send(rad({ ...session, 'Acct-Status-Type': 'Start' })).expect(204);

    const list = await ctx.http().get(`/customers/${p.customer.id}/sessions`).set(auth(a.ownerToken)).expect(200);
    expect(list.body.data[0]).toMatchObject({ live: true, framedIp: '10.77.0.9', mac: 'AA:BB:CC:DD:EE:77' });
    await ctx.http().post(`/customers/${p.customer.id}/sessions/${list.body.data[0].id}/kick`).set(auth(cs.token)).expect(403);
    disconnect.mockClear();
    const kicked = await ctx.http().post(`/customers/${p.customer.id}/sessions/${list.body.data[0].id}/kick`).set(auth(a.ownerToken)).expect(200);
    expect(kicked.body.acked).toBe(true);
    expect(disconnect).toHaveBeenCalledTimes(1);

    await ctx.http().post(`/customers/${p.customer.id}/extend`).set(auth(cs.token)).send({ amount: 1, unit: 'days', reason: 'outage', note: 'Fibre cut' }).expect(200);
    const feed = await ctx.http().get(`/customers/${p.customer.id}/timeline`).set(auth(cs.token)).expect(200);
    const kinds = new Set(feed.body.data.map((i: { kind: string }) => i.kind));
    for (const k of ['session', 'change', 'invoice']) expect(kinds).toContain(k);
    const extendItem = feed.body.data.find((i: { title: string }) => i.title === 'customer.extend');
    expect(extendItem).toMatchObject({ actor: 'Staff Member', detail: 'outage · Fibre cut' });
    const onlySessions = await ctx.http().get(`/customers/${p.customer.id}/timeline?kinds=session`).set(auth(cs.token)).expect(200);
    expect(onlySessions.body.data.every((i: { kind: string }) => i.kind === 'session')).toBe(true);
    await ctx.http().get(`/customers/${p.customer.id}/timeline`).set(auth(b.ownerToken)).expect(404);
  });

  it('builds Today from live data, gated by what the viewer may see', async () => {
    const p = await provision(a);
    await ctx.http().post('/radius/accounting').set(HUB).send(rad({ 'NAS-IP-Address': p.nasIp, 'User-Name': p.username, 'Acct-Session-Id': 'ee000001', 'Framed-IP-Address': '10.88.0.4', 'Calling-Station-Id': '00:11:22:33:44:55', 'Acct-Status-Type': 'Start' })).expect(204);

    const owner = await ctx.http().get('/dashboard/today').set(auth(a.ownerToken)).expect(200);
    expect(owner.body.setup).toMatchObject({ paybillVerified: true, routerConnected: false, packageReady: true });
    expect(owner.body.online.pppoe).toBeGreaterThanOrEqual(1);
    expect(owner.body.online.last24h).toHaveLength(24);
    expect(owner.body.network.routersTotal).toBeGreaterThanOrEqual(1);
    expect(owner.body.money).toHaveProperty('today');
    expect(owner.body.security).toHaveProperty('staffWithoutMfa');

    const agent = await ctx.http().get('/dashboard/today').set(auth(cs.token)).expect(200);
    expect(agent.body.money).toBeUndefined();
    expect(agent.body.online).toBeUndefined();
    expect(agent.body.support).toBeDefined();
    expect(agent.body.renewals.canRemind).toBe(false);

    // Global search: phone, account, IP, MAC, username.
    const byPhone = await ctx.http().get('/search').query({ q: p.customer.phone }).set(auth(cs.token)).expect(200);
    expect(byPhone.body.data[0]).toMatchObject({ customerId: p.customer.id, matched: 'Phone' });
    const byAccount = await ctx.http().get('/search').query({ q: p.customer.accountNumber }).set(auth(cs.token)).expect(200);
    expect(byAccount.body.data[0].matched).toBe('Account number');
    const byIp = await ctx.http().get('/search').query({ q: '10.88.0.4' }).set(auth(cs.token)).expect(200);
    expect(byIp.body.data[0]).toMatchObject({ customerId: p.customer.id, matched: 'IP address' });
    const byMac = await ctx.http().get('/search').query({ q: '00-11-22-33-44-55' }).set(auth(cs.token)).expect(200);
    expect(byMac.body.data[0]).toMatchObject({ customerId: p.customer.id, matched: 'Device MAC' });
    const byUser = await ctx.http().get('/search').query({ q: p.username }).set(auth(cs.token)).expect(200);
    expect(byUser.body.data[0].matched).toBe('Username');
    const otherIsp = await ctx.http().get('/search').query({ q: p.customer.phone }).set(auth(b.ownerToken)).expect(200);
    expect(otherIsp.body.data).toHaveLength(0);
  });

  it('finds the M-Pesa code, lists paid-but-offline customers, and estimates a renewal nudge before sending it', async () => {
    const p = await provision(a, { paid: false });
    await ctx.admin.query(
      `insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, provider_receipt, paid_at, phone)
       values ($1, $2, 'mpesa', 'c2b', 'success', $3, $3, 'TLK1ABC2DE', now() - interval '5 minutes', $4)`,
      [a.tenantId, p.customer.id, a.planPrice, p.customer.phone],
    );
    await ctx.admin.query(`update subscriptions set status = 'active', expires_at = now() + interval '30 days' where customer_id = $1`, [p.customer.id]);
    const byCode = await ctx.http().get('/search').query({ q: 'tlk1abc2de' }).set(auth(cs.token)).expect(200);
    expect(byCode.body.data[0]).toMatchObject({ type: 'payment', customerId: p.customer.id, matched: 'M-Pesa code' });
    const offline = await ctx.http().get('/dashboard/paid-not-online').set(auth(cs.token)).expect(200);
    expect(offline.body.data.map((r: { customerId: string }) => r.customerId)).toContain(p.customer.id);

    // Expiring today: move one subscription to tonight.
    await ctx.admin.query(`update subscriptions set expires_at = now() + interval '20 minutes' where customer_id = $1`, [p.customer.id]);
    const est = await ctx.http().get('/dashboard/renewals/remind-estimate').query({ window: 'today' }).set(auth(a.ownerToken)).expect(200);
    expect(est.body.recipients).toBeGreaterThanOrEqual(1);
    expect(est.body.segmentsEach).toBeGreaterThanOrEqual(1);
    expect(typeof est.body.sample).toBe('string');
    const first = await ctx.http().post('/dashboard/renewals/remind').set(auth(a.ownerToken)).send({ window: 'today' }).expect(200);
    const second = await ctx.http().post('/dashboard/renewals/remind').set(auth(a.ownerToken)).send({ window: 'today' }).expect(200);
    // Pressing twice never sends twice.
    expect(second.body.sent).toBe(0);
    expect(first.body.sent + first.body.skipped).toBe(est.body.recipients);
    await ctx.http().post('/dashboard/renewals/remind').set(auth(cs.token)).send({ window: 'today' }).expect(403);
  });
});
