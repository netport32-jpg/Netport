import { DarajaClient, MockDarajaClient } from '../src/payments/mpesa/daraja.client';
import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

/** Per-router payment routing (MASTER_PLAN §4.7): customer → router → site → tenant default. */
describe('Payment routing', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let daraja: MockDarajaClient;
  let towerPaybill: { id: string; shortcode: string };
  let partnerTill: { id: string; shortcode: string };
  let site: string;
  let routerAtSite: string;
  let otherRouter: string;

  const account = async (t: TenantFixture, body: Record<string, unknown>) => {
    const res = await ctx
      .http()
      .post('/tenant/collection-accounts')
      .set(auth(t.ownerToken))
      .send({ collectionMode: 'stk_live', credentialMode: 'tenant_app', environment: 'sandbox', consumerKey: 'ck-test-key', consumerSecret: 'cs-test-secret', passkey: 'pk-test-passkey', ...body })
      .expect(201);
    return { id: res.body.id as string, shortcode: body.shortcode as string };
  };
  const router = async (t: TenantFixture, name: string, siteId: string | null) =>
    (await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name, role: 'pppoe', siteId }).expect(201)).body.router.id as string;
  const route = (t: TenantFixture, target: string, id: string, collectionAccountId: string | null) =>
    ctx.http().put('/payments/routes').set(auth(t.ownerToken)).send({ target, id, collectionAccountId });

  /** A subscriber served from `nasId` (PPPoE account there); returns their login token. */
  async function subscriberOn(t: TenantFixture, nasId: string) {
    const c = await createCustomer(ctx, t, t.planId);
    await ctx
      .http()
      .post('/network/service-accounts')
      .set(auth(t.ownerToken))
      .send({ customerId: c.id, nasId, type: 'pppoe', username: `u${Date.now()}${Math.floor(Math.random() * 1e6)}` })
      .expect(201);
    return { customer: c, token: await subscriberLogin(ctx, t, c.phone) };
  }
  const stk = async (token: string, extra: Record<string, unknown> = {}) => {
    const res = await ctx
      .http()
      .post('/payments/initiate')
      .set(auth(token))
      .send({ idempotencyKey: `k-${Date.now()}-${Math.random()}`, amount: 100, ...extra })
      .expect(201);
    return { payment: res.body, push: daraja.pushes.at(-1)! };
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    daraja = ctx.app.get(DarajaClient);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    towerPaybill = await account(a, { type: 'paybill', shortcode: '600111', displayName: 'Tower partner paybill' });
    partnerTill = await account(a, { type: 'till', shortcode: '700222', tillNumber: '700223', displayName: 'Landlord till' });
    site = (await ctx.http().post('/network/sites').set(auth(a.ownerToken)).send({ name: 'Roysambu POP' }).expect(201)).body.id;
    routerAtSite = await router(a, 'Roysambu core', site);
    otherRouter = await router(a, 'Kasarani core', null);
  });
  afterAll(async () => ctx?.close());

  it('falls back to the default account, and attributes the payment to the subscriber router', async () => {
    const { token } = await subscriberOn(a, otherRouter);
    const { payment, push } = await stk(token);
    expect(push.businessShortCode).toBe(a.shortcode);
    const { rows } = await ctx.admin.query('select nas_id, route_source from payments where id = $1', [payment.id]);
    expect(rows[0]).toEqual({ nas_id: otherRouter, route_source: 'default' });
  });

  it('site → router → customer overrides each win in turn, and clearing falls back', async () => {
    const { customer, token } = await subscriberOn(a, routerAtSite);

    await route(a, 'site', site, towerPaybill.id).expect(200);
    expect((await stk(token)).push.businessShortCode).toBe('600111');
    // The Paybill shown to the subscriber matches where STK goes.
    const instr = await ctx.http().get('/me/payment-instructions').set(auth(token)).expect(200);
    expect(instr.body.mpesa).toMatchObject({ paybill: '600111', displayName: 'Tower partner paybill' });

    await route(a, 'router', routerAtSite, partnerTill.id).expect(200);
    const till = await stk(token);
    expect(till.push).toMatchObject({ businessShortCode: '700222', partyB: '700223', transactionType: 'CustomerBuyGoodsOnline' });

    await route(a, 'customer', customer.id, towerPaybill.id).expect(200);
    const viaCustomer = await stk(token);
    expect(viaCustomer.push.businessShortCode).toBe('600111');
    expect((await ctx.admin.query('select route_source from payments where id = $1', [viaCustomer.payment.id])).rows[0].route_source).toBe('customer');

    await route(a, 'customer', customer.id, null).expect(200);
    await route(a, 'router', routerAtSite, null).expect(200);
    expect((await stk(token)).push.businessShortCode).toBe('600111'); // site again
  });

  it('an inactive account is skipped (next rule applies) and cannot be newly routed to', async () => {
    const spare = await account(a, { type: 'paybill', shortcode: '600999', displayName: 'Spare' });
    const r = await router(a, 'Spare router', null);
    await route(a, 'router', r, spare.id).expect(200);
    const off = await ctx.http().patch(`/tenant/collection-accounts/${spare.id}`).set(auth(a.ownerToken)).send({ isActive: false }).expect(200);
    // Regression: a partial update must not reset fields it didn't send (zod defaults).
    expect(off.body).toMatchObject({ isActive: false, collectionMode: 'stk_live', environment: 'sandbox' });
    const { token } = await subscriberOn(a, r);
    expect((await stk(token)).push.businessShortCode).toBe(a.shortcode);
    const res = await route(a, 'router', r, spare.id).expect(422);
    expect(res.body.error).toBe('COLLECTION_ACCOUNT_INACTIVE');
  });

  it('hotspot purchases name the router explicitly; an unknown or foreign router is refused', async () => {
    const c = await createCustomer(ctx, a, a.planId); // no service account yet: a fresh hotspot buyer
    const token = await subscriberLogin(ctx, a, c.phone);
    expect((await stk(token, { nasId: routerAtSite })).push.businessShortCode).toBe('600111');
    const foreign = await router(b, 'B core', null);
    const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: `k-${Date.now()}`, amount: 100, nasId: foreign }).expect(404);
    expect(res.body.error).toBe('NAS_NOT_FOUND');
  });

  it("an ISP cannot route to another ISP's account or edit another ISP's routers", async () => {
    const bAccount = await account(b, { type: 'paybill', shortcode: '611000', displayName: 'B paybill' });
    expect((await route(a, 'router', otherRouter, bAccount.id).expect(404)).body.error).toBe('COLLECTION_ACCOUNT_NOT_FOUND');
    const bRouter = await router(b, 'B router', null);
    expect((await route(a, 'router', bRouter, towerPaybill.id).expect(404)).body.error).toBe('ROUTE_TARGET_NOT_FOUND');
    const table = await ctx.http().get('/payments/routes').set(auth(a.ownerToken)).expect(200);
    expect(table.body.routers.map((r: { id: string }) => r.id)).not.toContain(bRouter);
    expect(table.body.accounts.map((x: { id: string }) => x.id)).not.toContain(bAccount.id);
  });

  it('collections split by account, router and site', async () => {
    // Confirm two payments through the STK callback path, one per router.
    const viaSite = await subscriberOn(a, routerAtSite);
    const viaOther = await subscriberOn(a, otherRouter);
    for (const [s, amount] of [[viaSite, 300], [viaOther, 200]] as const) {
      const { payment } = await stk(s.token, { amount });
      const { rows } = await ctx.admin.query('select checkout_request_id from payments where id = $1', [payment.id]);
      await ctx.admin.query(`update payments set status = 'success', amount_received = amount, paid_at = now() where checkout_request_id = $1`, [rows[0].checkout_request_id]);
    }
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const get = (groupBy: string) => ctx.http().get('/payments/collections').query({ groupBy, from: today, to: today }).set(auth(a.ownerToken)).expect(200);

    const byRouter = (await get('router')).body;
    expect(byRouter.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: routerAtSite, label: 'Roysambu core', received: 300, count: 1 }),
      expect.objectContaining({ key: otherRouter, label: 'Kasarani core', received: 200, count: 1 }),
    ]));
    const bySite = (await get('site')).body;
    expect(bySite.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: site, label: 'Roysambu POP', received: 300 }),
      expect.objectContaining({ key: null, label: 'Not linked to a router', received: 200 }),
    ]));
    const byAccount = (await get('account')).body;
    expect(byAccount.total).toBe(500);
    expect(byAccount.rows.find((r: { key: string }) => r.key === towerPaybill.id).received).toBe(300);

    // Tenant B sees none of it.
    const other = await ctx.http().get('/payments/collections').query({ groupBy: 'router', from: today, to: today }).set(auth(b.ownerToken)).expect(200);
    expect(other.body.total).toBe(0);
  });
});
