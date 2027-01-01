import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

const DAY = 86_400_000;

/**
 * Plan changes never lose paid days: upgrades switch now for the prorated difference,
 * downgrades are booked for when the current period ends.
 */
describe('Plan changes (upgrade now, downgrade at period end)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let basicId: string; // 1500 / 30 days = 50/day
  let proId: string; // 3000 / 30 days = 100/day

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: 1500 });
    // Many customers get credit in one day here; the daily staff limit has its own tests.
    await ctx.http().put('/approvals/credit-limit').set(auth(t.ownerToken)).send({ limitKes: 1_000_000 }).expect(200);
    basicId = t.planId;
    await ctx.http().patch(`/plans/${basicId}`).set(auth(t.ownerToken)).send({ serviceProfile: 'basic-10m' }).expect(200);
    const pro = await ctx
      .http()
      .post('/plans')
      .set(auth(t.ownerToken))
      .send({ name: 'Pro 20', speedMbps: 20, price: 3000, billingCycleDays: 30, serviceProfile: 'pro-20m' })
      .expect(201);
    proId = pro.body.id as string;
  });
  afterAll(async () => ctx?.close());

  /** Active customer on `planId` with one PPPoE account on a NAS. */
  async function activeCustomer(planId: string, price: number) {
    const c = await createCustomer(ctx, t, planId);
    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: price, note: 'cash at office' }).expect(201);
    const { rows: nas } = await ctx.admin.query(
      `insert into nas_devices (tenant_id, name, host, api_username, api_password_enc) values ($1, 'core', '10.0.0.1', 'api', 'x') returning id`,
      [t.tenantId],
    );
    await ctx.admin.query(
      `insert into service_accounts (tenant_id, customer_id, nas_id, type, username, profile) values ($1, $2, $3, 'pppoe', $4, 'basic-10m')`,
      [t.tenantId, c.id, nas[0].id, `u${c.accountNumber}`],
    );
    return c;
  }

  const subOf = async (customerId: string) => (await ctx.http().get(`/customers/${customerId}`).set(auth(t.ownerToken)).expect(200)).body.subscription;
  const profileCommands = async (customerId: string) =>
    (await ctx.admin.query(`select id from access_commands where customer_id = $1 and action = 'set_profile'`, [customerId])).rows;
  const balanceOf = async (customerId: string) =>
    Number((await ctx.admin.query('select coalesce(sum(amount),0) as b from customer_credits where customer_id = $1', [customerId])).rows[0].b);

  it('activates a new customer for a full period', async () => {
    const c = await activeCustomer(basicId, 1500);
    const s = await subOf(c.id);
    expect(s.status).toBe('active');
    expect(s.plan.id).toBe(basicId);
    expect((new Date(s.expiresAt).getTime() - Date.now()) / DAY).toBeCloseTo(30, 0);
  });

  it('upgrade: quotes the prorated difference, switches now, keeps the expiry and reprofiles the router', async () => {
    const c = await activeCustomer(basicId, 1500);
    const before = await subOf(c.id);
    const quote = await ctx.http().get(`/customers/${c.id}/plan-change/quote`).query({ planId: proId }).set(auth(t.ownerToken)).expect(200);
    expect(quote.body.mode).toBe('upgrade_now');
    // ~30 days left × (100 − 50)/day ≈ 1500, never more.
    expect(quote.body.amount).toBeGreaterThan(1490);
    expect(quote.body.amount).toBeLessThanOrEqual(1500);

    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: quote.body.amount, note: 'upgrade top-up' }).expect(201);
    const inv = await ctx.http().post(`/customers/${c.id}/subscription`).set(auth(t.ownerToken)).send({ planId: proId }).expect(201);
    expect(inv.body.status).toBe('paid');
    expect(inv.body.amount).toBe(quote.body.amount);

    const after = await subOf(c.id);
    expect(after.plan.id).toBe(proId);
    expect(after.expiresAt).toBe(before.expiresAt);
    expect(after.scheduledChange).toBeNull();
    expect(await profileCommands(c.id)).toHaveLength(1);
  });

  it('downgrade: books the plan for the next period, keeps current speed, and the worker switches it when due', async () => {
    const c = await activeCustomer(proId, 3000);
    const before = await subOf(c.id);
    const quote = await ctx.http().get(`/customers/${c.id}/plan-change/quote`).query({ planId: basicId }).set(auth(t.ownerToken)).expect(200);
    expect(quote.body).toMatchObject({ mode: 'scheduled', amount: 1500, effectiveAt: before.expiresAt });

    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: 1500, note: 'next month' }).expect(201);
    await ctx.http().post(`/customers/${c.id}/subscription`).set(auth(t.ownerToken)).send({ planId: basicId }).expect(201);

    const booked = await subOf(c.id);
    expect(booked.plan.id).toBe(proId); // still on Pro until it ends
    expect(booked.scheduledChange).toMatchObject({ plan: { id: basicId }, effectiveAt: before.expiresAt });
    expect(new Date(booked.expiresAt).getTime() - new Date(before.expiresAt).getTime()).toBe(30 * DAY);
    expect(await profileCommands(c.id)).toHaveLength(0);

    // Only one booked change at a time.
    const again = await ctx.http().post(`/customers/${c.id}/subscription`).set(auth(t.ownerToken)).send({ planId: proId });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('PLAN_CHANGE_PENDING');

    // Time passes: the Pro period ends.
    await ctx.admin.query(`update subscription_changes set effective_at = now() - interval '1 minute' where customer_id = $1 and status = 'scheduled'`, [c.id]);
    const processor = ctx.app.get(BillingCycleProcessor);
    const summary = await processor.runTenant(t.tenantId);
    expect(summary.planChanges).toBe(1);
    await processor.runTenant(t.tenantId); // idempotent
    const switched = await subOf(c.id);
    expect(switched.plan.id).toBe(basicId);
    expect(switched.scheduledChange).toBeNull();
    const history = await ctx.admin.query('select mode, status, applied_at from subscription_changes where customer_id = $1', [c.id]);
    expect(history.rows).toEqual([expect.objectContaining({ mode: 'scheduled', status: 'applied', applied_at: expect.any(Date) })]);
    expect(switched.expiresAt).toBe(booked.expiresAt);
    expect(await profileCommands(c.id)).toHaveLength(1);
  });

  it('cancelling a booked change removes the extra period and returns its price as credit (subscriber self-service)', async () => {
    const c = await activeCustomer(proId, 3000);
    const before = await subOf(c.id);
    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: 1500, note: 'next month' }).expect(201);
    await ctx.http().post(`/customers/${c.id}/subscription`).set(auth(t.ownerToken)).send({ planId: basicId }).expect(201);
    const balanceBooked = await balanceOf(c.id);

    const token = await subscriberLogin(ctx, t, c.phone);
    const mine = await ctx.http().get('/me/subscription').set(auth(token)).expect(200);
    expect(mine.body.subscription.scheduledChange.plan.id).toBe(basicId);

    const res = await ctx.http().post('/me/plan-change/cancel').set(auth(token)).expect(201);
    expect(res.body.refunded).toBe(1500);
    expect(res.body.subscription.scheduledChange).toBeNull();
    expect(res.body.subscription.expiresAt).toBe(before.expiresAt);
    expect(await balanceOf(c.id)).toBe(balanceBooked + 1500);

    await ctx.http().post('/me/plan-change/cancel').set(auth(token)).expect(400);
  });

  it('renewing the same plan while live appends a full period', async () => {
    const c = await activeCustomer(basicId, 1500);
    const before = await subOf(c.id);
    const quote = await ctx.http().get(`/customers/${c.id}/plan-change/quote`).query({ planId: basicId }).set(auth(t.ownerToken)).expect(200);
    expect(quote.body.mode).toBe('renewal');
    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: 1500, note: 'renew early' }).expect(201);
    await ctx.http().post(`/customers/${c.id}/subscription`).set(auth(t.ownerToken)).send({ planId: basicId }).expect(201);
    const after = await subOf(c.id);
    expect(new Date(after.expiresAt).getTime() - new Date(before.expiresAt).getTime()).toBe(30 * DAY);
  });
});
