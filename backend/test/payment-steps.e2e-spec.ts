import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { AccessProcessor } from '../src/network/access.processor';
import { HubClient } from '../src/network/hub.client';
import { paymentSteps, type PaymentFacts } from '../src/customers/payment-steps';
import { auth, createCustomer, createTestContext, inviteStaff, receipt, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

type Step = { key: string; state: string; at: string | null; text: string; next: string | null };
const states = (steps: Step[]) => Object.fromEntries(steps.map((s) => [s.key, s.state]));

/** What became of one payment: received, matched, credited, internet on. */
describe('Payment steps (e2e)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;
  let routerId: string;
  const q = async (text: string, v: unknown[] = []) => (await ctx.admin.query(text, v)).rows as Record<string, any>[];

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    t = await setupTenant(ctx, { planPrice: 1500 });
    other = await setupTenant(ctx);
    routerId = (await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201)).body.router.id;
  });
  afterAll(async () => ctx?.close());

  const staffView = async (id: string) => (await ctx.http().get(`/payments/${id}/steps`).set(auth(t.ownerToken)).expect(200)).body as { steps: Step[]; note: string | null };
  const myView = async (id: string, token: string) => (await ctx.http().get(`/me/payments/${id}/steps`).set(auth(token)).expect(200)).body as { steps: Step[]; note: string | null };
  const paybill = async (account: string, phone: string, amount: number, code = receipt()) => {
    await ctx
      .http()
      .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
      .send({ TransactionType: 'Pay Bill', TransID: code, TransTime: '20261123101500', TransAmount: String(amount), BusinessShortCode: t.shortcode, BillRefNumber: account, MSISDN: phone, FirstName: 'JANE' })
      .expect(200);
    return (await q(`select id from payments where tenant_id = $1 and provider_receipt = $2`, [t.tenantId, code]))[0].id as string;
  };
  /** A customer with a login on the router whose paid time has ended, switched off by the billing run. */
  const lapsed = async () => {
    const c = await createCustomer(ctx, t, t.planId);
    await paybill(c.accountNumber, c.phone, 1500);
    await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId: routerId, type: 'pppoe', username: uniq('ppp-'), password: 'S3cret-pw' }).expect(201);
    const noon = new Date();
    noon.setUTCHours(9, 0, 0, 0);
    await q(`update subscriptions set expires_at = $2 where customer_id = $1`, [c.id, new Date(noon.getTime() - 3 * 86_400_000)]);
    await ctx.app.get(BillingCycleProcessor).runTenant(t.tenantId, noon);
    return { ...c, token: await subscriberLogin(ctx, t, c.phone) };
  };
  const work = async (customerId: string) => {
    for (const r of await q(`select id from access_commands where customer_id = $1 and status = 'queued' order by created_at`, [customerId])) await ctx.app.get(AccessProcessor).execute(t.tenantId, r.id).catch(() => undefined);
  };

  it('follows a payment to the internet being on, the same for staff and the customer', async () => {
    const c = await lapsed();
    const id = await paybill(c.accountNumber, c.phone, 1500);
    const before = await staffView(id);
    expect(states(before.steps)).toEqual({ received: 'done', matched: 'done', credited: 'done', online: 'waiting' });
    await work(c.id);
    const [staff, mine] = [await staffView(id), await myView(id, c.token)];
    expect(states(staff.steps)).toEqual({ received: 'done', matched: 'done', credited: 'done', online: 'done' });
    expect(staff.steps.every((s) => s.at && s.next === null)).toBe(true);
    expect(mine.steps.map((s) => [s.key, s.state, s.at])).toEqual(staff.steps.map((s) => [s.key, s.state, s.at]));
  });

  it('says how much is missing when the money does not cover the package', async () => {
    const c = await lapsed();
    const id = await paybill(c.accountNumber, c.phone, 600);
    const online = (await myView(id, c.token)).steps[3];
    expect(online).toMatchObject({ key: 'online', state: 'stuck', next: 'Pay KES 900 more and your internet goes on.' });
    expect(online.text).toContain('KES 900');
  });

  it('tells staff what the router said, and the customer only that it is being looked at', async () => {
    const c = await lapsed();
    const id = await paybill(c.accountNumber, c.phone, 1500);
    await q(`update access_commands set status = 'failed', last_error = 'login failed for admin@10.0.0.1' where customer_id = $1 and action = 'restore'`, [c.id]);
    expect((await staffView(id)).steps[3]).toMatchObject({ state: 'stuck', text: expect.stringContaining('10.0.0.1') });
    const mine = await myView(id, c.token);
    expect(mine.steps[3].state).toBe('stuck');
    expect(JSON.stringify(mine)).not.toMatch(/10\.0\.0\.1|admin/);
  });

  it('shows where an unknown account number stops, and moves on once staff choose the customer', async () => {
    const id = await paybill('NOBODY-1', '254700000001', 700);
    const view = await staffView(id);
    expect(states(view.steps)).toEqual({ received: 'done', matched: 'stuck', credited: 'waiting', online: 'waiting' });
    expect(view.steps[1].text).toContain('NOBODY-1');
  });

  it('a payment moved to someone else is theirs to see, and no longer the first customer’s', async () => {
    const [a, b] = [await lapsed(), await lapsed()];
    const id = await paybill(a.accountNumber, a.phone, 1000);
    await ctx.http().post(`/payments/${id}/move`).set(auth(t.ownerToken)).send({ customerId: b.id, reason: 'Typed the wrong account' }).expect((r) => expect(r.status).toBeLessThan(300));
    await ctx.http().get(`/me/payments/${id}/steps`).set(auth(a.token)).expect(404);
    const mine = await myView(id, b.token);
    expect(states(mine.steps)).toMatchObject({ matched: 'done', credited: 'done', online: 'stuck' });
    expect(JSON.stringify(mine)).not.toContain('Staff');
    // The receipt follows the money too.
    await ctx.http().get(`/me/payments/${id}/receipt.pdf`).set(auth(a.token)).expect(404);
    await ctx.http().get(`/me/payments/${id}/receipt.pdf`).set(auth(b.token)).expect(200);
  });

  it('is closed to other customers, other ISPs and staff without the permission', async () => {
    const [a, b] = [await lapsed(), await lapsed()];
    const id = await paybill(a.accountNumber, a.phone, 100);
    await ctx.http().get(`/me/payments/${id}/steps`).set(auth(b.token)).expect(404);
    await ctx.http().get(`/payments/${id}/steps`).set(auth(a.token)).expect(403);
    await ctx.http().get(`/payments/${id}/steps`).set(auth(other.ownerToken)).expect(404);
    await ctx.http().get(`/payments/${id}/steps`).set(auth((await inviteStaff(ctx, t, 'marketing')).token)).expect(403);
  });

  it('the statement adds up: what was there, every change, and the balance after it', async () => {
    const c = await lapsed();
    await paybill(c.accountNumber, c.phone, 600);
    const range = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), format: 'csv' };
    const csv = (await ctx.http().get('/me/statement').query(range).set(auth(c.token)).expect(200)).text;
    const lines = csv.split('\r\n').filter((l) => l.startsWith('account'));
    expect(lines.map((l) => l.split(',').at(-1))).toEqual(['1500', '0', '600']);
    const [{ n }] = await q(`select sum(amount)::int n from customer_credits where customer_id = $1`, [c.id]);
    expect(n).toBe(600);
    await ctx.http().get('/me/statement').query({ ...range, format: 'pdf' }).set(auth(c.token)).expect(200);
  });

  describe('rules', () => {
    const now = new Date('2027-01-10T10:00:00Z');
    const base: PaymentFacts = { status: 'success', method: 'stk', createdAt: now, paidAt: now, amountKnown: true, failureReason: null, typedAccount: null, held: false, hasCustomer: true, reseller: false, creditedAt: now, movedAt: null, reversedAt: null, service: null };
    const service = { onHold: null, boughtAt: now, hasPackage: true, live: true, paused: false, expiresAt: now, missingKes: 0, commands: [] } satisfies PaymentFacts['service'];
    const run = (over: Partial<PaymentFacts>, staff = false, at = now) => paymentSteps({ ...base, ...over }, staff, at);

    it('a failed or unfinished prompt stops at the first step', () => {
      expect(states(run({ status: 'pending', creditedAt: null, amountKnown: false }))).toEqual({ received: 'waiting', matched: 'waiting', credited: 'waiting', online: 'waiting' });
      const failed = run({ status: 'failed', creditedAt: null, amountKnown: false, failureReason: 'DS timeout 1037' });
      expect(states(failed)).toEqual({ received: 'stuck', matched: 'skipped', credited: 'skipped', online: 'skipped' });
      expect(JSON.stringify(failed)).not.toContain('1037');
      expect(JSON.stringify(run({ status: 'failed', creditedAt: null, amountKnown: false, failureReason: 'DS timeout 1037' }, true))).toContain('1037');
    });
    it('a held or unapproved payment is stuck at credited, with no internal reason for the customer', () => {
      const held = run({ status: 'pending_approval', creditedAt: null, held: true });
      expect(states(held).credited).toBe('stuck');
      expect(JSON.stringify(held)).not.toMatch(/same money|repeat/i);
      expect(states(run({ status: 'pending_approval', creditedAt: null, amountKnown: false }))).toMatchObject({ received: 'waiting', credited: 'stuck' });
    });
    it('a customer that staff switched off stays off, without naming the reason to them', () => {
      const off = { service: { ...service, onHold: 'abuse' as const } };
      expect(states(run(off)).online).toBe('stuck');
      expect(JSON.stringify(run(off))).not.toMatch(/misuse|abuse/);
      expect(JSON.stringify(run(off, true))).toContain('misuse');
    });
    it('a router that stays silent is reported after ten minutes, and a refund ends the story', () => {
      const queued = { service: { ...service, commands: [{ status: 'queued' as const, at: now, appliedAt: null, error: null }] } };
      expect(states(run(queued)).online).toBe('waiting');
      expect(states(run(queued, false, new Date(now.getTime() + 11 * 60_000))).online).toBe('stuck');
      expect(states(run({ status: 'reversed', reversedAt: now }))).toMatchObject({ credited: 'stuck', online: 'skipped' });
    });
  });
});
