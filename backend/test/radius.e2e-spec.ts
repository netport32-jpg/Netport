import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { AccessProcessor } from '../src/network/access.processor';
import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };

/** FreeRADIUS rlm_rest `body = json` encoding. */
const rad = (attrs: Record<string, string | number>) =>
  Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { type: typeof v === 'number' ? 'integer' : 'string', value: [v] }]));

describe('RADIUS decision service (FreeRADIUS rlm_rest contract)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let disconnect: jest.SpyInstance;
  let coa: jest.SpyInstance;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    // Many customers get credit in one day here; the daily staff limit has its own tests.
    await ctx.http().put('/approvals/credit-limit').set(auth(a.ownerToken)).send({ limitKes: 1_000_000 }).expect(200);
    b = await setupTenant(ctx);
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    disconnect = jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    coa = jest.spyOn(ctx.app.get(HubClient), 'coa').mockResolvedValue({ acked: true });
  });

  /** Runs every queued access command for a customer through the worker. */
  async function drainAccess(t: TenantFixture, customerId: string) {
    const { rows } = await ctx.admin.query(`select id, action from access_commands where customer_id = $1 and status = 'queued' order by created_at`, [customerId]);
    for (const r of rows) await ctx.app.get(AccessProcessor).execute(t.tenantId, r.id);
    return rows.map((r) => r.action as string);
  }
  afterAll(async () => ctx?.close());

  /** RADIUS-mode router + active PPPoE subscriber with a known password. */
  async function provision(t: TenantFixture, username: string, opts: { active?: boolean } = {}) {
    const router = await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201);
    const c = await createCustomer(ctx, t, t.planId);
    if (opts.active !== false) {
      await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: t.planPrice, note: 'cash' }).expect(201);
    }
    const sa = await ctx
      .http()
      .post('/network/service-accounts')
      .set(auth(t.ownerToken))
      .send({ customerId: c.id, nasId: router.body.router.id, type: 'pppoe', username, password: 'S3cret-pw' })
      .expect(201);
    expect(sa.body.password).toEqual({ configured: true });
    expect(JSON.stringify(sa.body)).not.toContain('S3cret-pw');
    return { nasIp: router.body.router.tunnelIp as string, nasId: router.body.router.id as string, customer: c, accountId: sa.body.id as string };
  }

  /** Unwraps rlm_rest `{value, do_xlat, op}` objects; asserts nothing is ever xlat-expanded. */
  const plain = (body: Record<string, { value: unknown; do_xlat: boolean }>) =>
    Object.fromEntries(
      Object.entries(body).map(([k, v]) => {
        expect(v.do_xlat).toBe(false);
        return [k, v.value];
      }),
    ) as Record<string, any>;
  const authorize = async (attrs: Record<string, string | number>) => ({
    body: plain((await ctx.http().post('/radius/authorize').set(HUB).send(rad(attrs)).expect(200)).body),
  });
  const account = (attrs: Record<string, string | number>) => ctx.http().post('/radius/accounting').set(HUB).send(rad(attrs)).expect(204);

  it('requires the hub token', async () => {
    await ctx.http().post('/radius/authorize').send(rad({ 'User-Name': 'x' })).expect(401);
    await ctx.http().post('/radius/authorize').set({ Authorization: 'Bearer wrong' }).send(rad({ 'User-Name': 'x' })).expect(401);
  });

  it('serves the per-router secret for dynamic clients, and 404 for unknown sources', async () => {
    const p = await provision(a, `ppp-${Date.now()}-c`);
    const res = { body: plain((await ctx.http().get('/radius/client').query({ ip: p.nasIp }).set(HUB).expect(200)).body) };
    expect(res.body['control:FreeRADIUS-Client-IP-Address']).toBe(p.nasIp);
    expect(res.body['control:FreeRADIUS-Client-Secret']).toMatch(/^[A-Za-z0-9]{32}$/);
    await ctx.http().get('/radius/client').query({ ip: '10.99.99.99' }).set(HUB).expect(404);
  });

  it('accepts an active subscriber, enforces the device limit from live sessions, and records usage', async () => {
    const user = `ppp-${Date.now()}-a`;
    const p = await provision(a, user);

    const ok = await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user });
    expect(ok.body).toMatchObject({ 'control:Cleartext-Password': 'S3cret-pw', 'reply:Mikrotik-Rate-Limit': '10M/10M', 'reply:Acct-Interim-Interval': 300 });
    expect(ok.body['reply:Session-Timeout']).toBeGreaterThan(80_000);

    const session = { 'NAS-IP-Address': p.nasIp, 'User-Name': user, 'Acct-Session-Id': '81a00001', 'Framed-IP-Address': '10.20.0.7', 'Calling-Station-Id': 'aa-bb-cc-dd-ee-01' };
    await account({ ...session, 'Acct-Status-Type': 'Start' });

    const second = await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user });
    expect(second.body['control:Auth-Type']).toBe('Reject');
    expect(second.body['reply:Reply-Message']).toMatch(/Device limit reached/);

    // Interim updates move counters forward only; a stale duplicate cannot rewind them.
    await account({ ...session, 'Acct-Status-Type': 'Interim-Update', 'Acct-Session-Time': 600, 'Acct-Input-Octets': 5_000, 'Acct-Output-Octets': 100, 'Acct-Output-Gigawords': 1 });
    await account({ ...session, 'Acct-Status-Type': 'Interim-Update', 'Acct-Session-Time': 300, 'Acct-Input-Octets': 10, 'Acct-Output-Octets': 10 });
    await account({ ...session, 'Acct-Status-Type': 'Stop', 'Acct-Session-Time': 900, 'Acct-Input-Octets': 6_000, 'Acct-Output-Octets': 200, 'Acct-Output-Gigawords': 1, 'Acct-Terminate-Cause': 'User-Request' });

    const { rows } = await ctx.admin.query('select * from radius_sessions where nas_id = $1', [p.nasId]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ customer_id: p.customer.id, session_seconds: 900, framed_ip: '10.20.0.7', calling_station_id: 'AA:BB:CC:DD:EE:01', terminate_cause: 'User-Request' });
    expect(Number(rows[0].input_bytes)).toBe(6_000);
    expect(Number(rows[0].output_bytes)).toBe(2 ** 32 + 200);
    expect(rows[0].stopped_at).not.toBeNull();

    // Session closed: the device slot is free again.
    expect((await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user })).body['control:Cleartext-Password']).toBe('S3cret-pw');
  });

  it('takes session updates in batches: same rules as one by one, and a router only reaches its own sessions', async () => {
    const pa = await provision(a, `ppp-${Date.now()}-ba`);
    const pb = await provision(b, `ppp-${Date.now()}-bb`);
    const of = (p: { nasIp: string }, user: string, sid: string, kind: string, secs: number, down: number) =>
      rad({ 'NAS-IP-Address': p.nasIp, 'User-Name': user, 'Acct-Session-Id': sid, 'Acct-Status-Type': kind, 'Acct-Session-Time': secs, 'Acct-Input-Octets': 5, 'Acct-Output-Octets': down, 'Acct-Output-Gigawords': 1 });
    await ctx.http().post('/radius/accounting').set(HUB).send(of(pa, 'x', 'same-id', 'Start', 0, 0)).expect(204);
    await ctx.http().post('/radius/accounting').set(HUB).send(of(pb, 'y', 'same-id', 'Start', 0, 0)).expect(204);
    const send = (events: unknown[]) => ctx.http().post('/radius/accounting/batch').set(HUB).send({ events });
    const res = await send([
      { attrs: of(pa, 'x', 'same-id', 'Interim-Update', 600, 700) },
      { attrs: of(pa, 'x', 'first-seen', 'Interim-Update', 60, 50) }, // its Start was lost
      { attrs: of({ nasIp: '10.99.99.1' }, 'x', 'same-id', 'Interim-Update', 9_999, 9_999) },
    ]).expect(200);
    expect(res.body).toEqual({ updated: 1, single: 2 });
    await send([{ attrs: of(pa, 'x', 'same-id', 'Interim-Update', 300, 10) }]).expect(200); // late duplicate
    const rows = (await ctx.admin.query(`select nas_id, acct_session_id sid, session_seconds secs, output_bytes::text down from radius_sessions where nas_id = any($1) order by sid, secs`, [[pa.nasId, pb.nasId]])).rows;
    expect(rows).toEqual([
      { nas_id: pa.nasId, sid: 'first-seen', secs: 60, down: String(2 ** 32 + 50) },
      { nas_id: pb.nasId, sid: 'same-id', secs: 0, down: String(2 ** 32) },
      { nas_id: pa.nasId, sid: 'same-id', secs: 600, down: String(2 ** 32 + 700) },
    ]);
    await ctx.http().post('/radius/accounting/batch').send({ events: [{ attrs: {} }] }).expect(401);
  });

  it('walls an expired PPPoE subscriber (pay page only) instead of refusing them', async () => {
    const user = `ppp-${Date.now()}-e`;
    const p = await provision(a, user, { active: false });
    const res = await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user });
    expect(res.body).toMatchObject({ 'control:Cleartext-Password': 'S3cret-pw', 'reply:Mikrotik-Group': 'np-expired', 'reply:Session-Timeout': 3600 });
  });

  it("never answers for another ISP's subscriber, even with the same username", async () => {
    const user = `shared-${Date.now()}`;
    const pa = await provision(a, user);
    await provision(b, user);
    // B's account is invisible through A's router: A's own account answers.
    const viaA = await authorize({ 'NAS-IP-Address': pa.nasIp, 'User-Name': user });
    expect(viaA.body['control:Cleartext-Password']).toBe('S3cret-pw');
    // A username that exists only at B is unknown via A's router.
    const onlyB = `only-b-${Date.now()}`;
    await provision(b, onlyB);
    expect((await authorize({ 'NAS-IP-Address': pa.nasIp, 'User-Name': onlyB })).body['control:Auth-Type']).toBe('Reject');
    // Unknown router address.
    expect((await authorize({ 'NAS-IP-Address': '10.99.0.1', 'User-Name': user })).body['control:Auth-Type']).toBe('Reject');
  });

  it('suspending a RADIUS-mode account disconnects the session through the hub', async () => {
    const user = `ppp-${Date.now()}-s`;
    const p = await provision(a, user);
    await ctx.http().post(`/network/service-accounts/${p.accountId}/suspend`).set(auth(a.ownerToken)).expect(201);
    const { rows } = await ctx.admin.query(`select id from access_commands where target_id = $1 and action = 'suspend'`, [p.accountId]);
    await ctx.app.get(AccessProcessor).execute(a.tenantId, rows[0].id);
    expect(disconnect).toHaveBeenCalledWith(expect.objectContaining({ tunnelIp: p.nasIp, username: user }));
    const cmd = await ctx.admin.query('select status, result from access_commands where id = $1', [rows[0].id]);
    expect(cmd.rows[0]).toMatchObject({ status: 'applied', result: { via: 'radius_disconnect', acked: true } });
    // Next login lands in the walled garden.
    expect((await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user })).body['reply:Mikrotik-Group']).toBe('np-expired');
  });

  it('full loop: expiry tick walls the subscriber, paying restores full speed, an upgrade is a CoA (no drop)', async () => {
    const user = `ppp-${Date.now()}-loop`;
    const p = await provision(a, user);
    // Midday in Nairobi (outside quiet hours), three days after the paid period ended.
    const noon = new Date();
    noon.setUTCHours(9, 0, 0, 0);
    await ctx.admin.query(`update subscriptions set expires_at = $2 where customer_id = $1`, [p.customer.id, new Date(noon.getTime() - 3 * 86_400_000)]);

    disconnect.mockClear();
    const summary = await ctx.app.get(BillingCycleProcessor).runTenant(a.tenantId, noon);
    expect(summary.expired).toBeGreaterThanOrEqual(1);
    expect(await drainAccess(a, p.customer.id)).toContain('suspend');
    expect(disconnect).toHaveBeenCalledWith(expect.objectContaining({ tunnelIp: p.nasIp, username: user }));
    expect((await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user })).body['reply:Mikrotik-Group']).toBe('np-expired');

    // Pays (cash at the office here; M-Pesa takes the same extendSubscription path).
    await ctx.http().post(`/customers/${p.customer.id}/credit`).set(auth(a.ownerToken)).send({ amount: a.planPrice, note: 'cash' }).expect(201);
    expect(await drainAccess(a, p.customer.id)).toContain('restore');
    const back = await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user });
    expect(back.body['reply:Mikrotik-Rate-Limit']).toBe('10M/10M');
    expect(back.body['reply:Mikrotik-Group']).toBeUndefined();

    // Package speed changes while online: CoA with the new rate, the session is not dropped.
    await ctx.admin.query(`update plans set speed_mbps = 20, upload_mbps = 5 where id = $1`, [a.planId]);
    await ctx.admin.query(
      `insert into access_commands (tenant_id, customer_id, target_type, target_id, action, idempotency_key, requested_by_type) values ($1, $2, 'service_account', $3, 'set_profile', $4, 'system')`,
      [a.tenantId, p.customer.id, p.accountId, `test-coa-${user}`],
    );
    disconnect.mockClear();
    await drainAccess(a, p.customer.id);
    expect(coa).toHaveBeenCalledWith(expect.objectContaining({ username: user, rateLimit: '5M/20M' })); // rx/tx from the router: subscriber upload first
    expect(disconnect).not.toHaveBeenCalled();
    const cmd = await ctx.admin.query(`select result from access_commands where idempotency_key = $1`, [`test-coa-${user}`]);
    expect(cmd.rows[0].result).toMatchObject({ via: 'radius_coa', acked: true });
    await ctx.admin.query(`update plans set speed_mbps = 10, upload_mbps = null where id = $1`, [a.planId]);
  });

  it('falls back to a disconnect when the router refuses the CoA', async () => {
    const user = `ppp-${Date.now()}-nak`;
    const p = await provision(a, user);
    coa.mockResolvedValueOnce({ acked: false });
    disconnect.mockClear();
    await ctx.admin.query(
      `insert into access_commands (tenant_id, customer_id, target_type, target_id, action, idempotency_key, requested_by_type) values ($1, $2, 'service_account', $3, 'set_profile', $4, 'system')`,
      [a.tenantId, p.customer.id, p.accountId, `test-nak-${user}`],
    );
    await drainAccess(a, p.customer.id);
    expect(disconnect).toHaveBeenCalledWith(expect.objectContaining({ username: user }));
  });

  it('data cap: sends the remaining volume, then the reduced FUP speed once it is used up', async () => {
    const plan = await ctx
      .http()
      .post('/plans')
      .set(auth(a.ownerToken))
      .send({ name: `Capped ${Date.now()}`, speedMbps: 20, price: 2000, dataCapMb: 100, fupMbps: 2 })
      .expect(201);
    const user = `ppp-${Date.now()}-cap`;
    const p = await provision(a, user);
    await ctx.admin.query(`update subscriptions set plan_id = $2 where customer_id = $1`, [p.customer.id, plan.body.id]);

    const fresh = await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user });
    expect(fresh.body['reply:Mikrotik-Rate-Limit']).toBe('20M/20M');
    expect(fresh.body['reply:Mikrotik-Total-Limit']).toBe(100 * 1_048_576);

    const session = { 'NAS-IP-Address': p.nasIp, 'User-Name': user, 'Acct-Session-Id': `cap-${Date.now()}` };
    await account({ ...session, 'Acct-Status-Type': 'Start' });
    await account({ ...session, 'Acct-Status-Type': 'Stop', 'Acct-Session-Time': 60, 'Acct-Input-Octets': 60 * 1_048_576, 'Acct-Output-Octets': 50 * 1_048_576 });

    const capped = await authorize({ 'NAS-IP-Address': p.nasIp, 'User-Name': user });
    expect(capped.body['reply:Mikrotik-Rate-Limit']).toBe('2M/2M');
    expect(capped.body['reply:Mikrotik-Total-Limit']).toBeUndefined();
  });
});
