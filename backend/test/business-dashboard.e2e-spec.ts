import { hashPassword } from '../src/auth/passwords';
import { BusinessDashboardService } from '../src/platform/business-dashboard.service';
import { auth, createCustomer, createTestContext, nextTotp, PASSWORD, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/**
 * 10 Feb 2040, noon in Nairobi: December is the last month with every bill made. Years away, because the
 * figures are about every ISP and earlier test files leave theirs in the same database. */
const NOW = new Date('2040-02-10T09:00:00Z');

describe("NetPort's own business figures (e2e)", () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let c: TenantFixture;
  let n = 0;
  let before: { left: number; notRecorded: number; noCounts: number };

  beforeAll(async () => {
    ctx = await createTestContext();
    await ctx.admin.query(`update platform_invoices set status = 'void' where status <> 'void'`);
    const others = await overview();
    before = { left: others.leaving.left, notRecorded: others.leaving.notRecorded, noCounts: others.usage.noCounts };
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    c = await setupTenant(ctx);
    for (const [t, joined] of [[a, '2039-09-30T21:30:00Z'], [b, '2039-11-03T09:00:00Z'], [c, '2040-02-05T09:00:00Z']] as const) {
      await ctx.admin.query(`update tenants set created_at = $2 where id = $1`, [t.tenantId, joined]);
    }
  });
  afterAll(async () => {
    await ctx.admin.query(`update platform_invoices set status = 'void' where tenant_id = any($1)`, [[a.tenantId, b.tenantId, c.tenantId]]);
    await ctx.close();
  });

  const q = async (sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows;
  /** `start` is a Nairobi date; monthly bills run to the same day next month. */
  const invoice = async (t: TenantFixture, o: { start?: string; end?: string; kes: number; status?: string; credit?: number; kind?: string; due?: string }) => {
    const basis = o.start ? { periodLabel: o.start, periodName: o.start, ...(o.credit ? { creditAppliedKes: o.credit, grossKes: o.kes + o.credit } : {}) } : o.kind ? { kind: o.kind } : null;
    const [r] = await q(
      `insert into platform_invoices (tenant_id, number, amount_kes, status, billing_basis, period_start, period_end, due_at) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [t.tenantId, `T-${++n}-${uniq('')}`, o.kes, o.status ?? 'paid', basis, o.start ? `${o.start}T00:00:00+03:00` : null, o.end ? `${o.end}T00:00:00+03:00` : null, o.due ?? '2040-03-01T00:00:00Z'],
    );
    return r.id as string;
  };
  const overview = () => ctx.app.get(BusinessDashboardService).overview(NOW);

  it('agrees with the invoices to the shilling', async () => {
    // The 1st at 00:00 in Nairobi is still the month before in UTC.
    await invoice(a, { start: '2039-10-01', end: '2039-11-01', kes: 1000 });
    await invoice(a, { start: '2039-11-01', end: '2039-12-01', kes: 1501 });
    await invoice(a, { start: '2039-12-01', end: '2040-01-01', kes: 700, credit: 500 });
    await invoice(a, { start: '2040-01-01', end: '2040-02-01', kes: 1300, status: 'draft' });
    await invoice(b, { start: '2039-11-15', end: '2039-12-15', kes: 333 });
    await invoice(b, { start: '2039-11-15', end: '2039-12-15', kes: 99_999, status: 'void' });
    await invoice(b, { kes: 5000, kind: 'advance' });
    await invoice(b, { kes: 250 });

    const d = await overview();
    const by = Object.fromEntries(d.recurring.months.map((m) => [m.month, m]));
    expect(d.recurring.lastCompleteMonth).toBe('2039-12');
    expect(by['2039-10']).toMatchObject({ newKes: 1000, endKes: 1000, complete: true });
    expect(by['2039-11']).toMatchObject({ startKes: 1000, newKes: 333, grownKes: 501, endKes: 1834, paying: 2 });
    // KES 500 paid ahead is part of December's income.
    expect(by['2039-12']).toMatchObject({ shrunkKes: 301, lostKes: 333, endKes: 1200, lostIsps: 1 });
    expect(by['2040-01']).toMatchObject({ endKes: 1300, complete: false });

    const [all] = await q(`select sum(amount_kes)::int as kes from platform_invoices where status <> 'void'`);
    const inv = d.recurring.invoices;
    expect(inv.totalKes).toBe(all.kes);
    expect(inv.monthlyKes + inv.paidAheadKes + inv.otherKes).toBe(inv.totalKes);
    expect(d.recurring.months.reduce((s, m) => s + m.endKes, 0)).toBe(inv.monthlyKes + inv.paidAheadUsedKes);
    expect(inv).toMatchObject({ paidAheadUsedKes: 500, paidAheadKes: 5000, otherKes: 250, draftKes: 1300 });

    // By month of joining: the same money, split another way. a joined on 1 October, 00:30 in Nairobi.
    expect(d.cohorts.reduce((s, x) => s + x.kes, 0)).toBe(inv.monthlyKes + inv.paidAheadUsedKes);
    expect(d.cohorts.find((x) => x.month === '2039-10')).toMatchObject({ isps: 1, kes: 5001, lastMonthKes: 1200, stillPaying: 1 });
    expect(d.cohorts.find((x) => x.month === '2039-11')).toMatchObject({ isps: 1, kes: 333, stillPaying: 0 });
  });

  it('a changed draft stays right', async () => {
    const id = await invoice(b, { start: '2039-12-15', end: '2040-01-15', kes: 400, credit: 100, status: 'draft' });
    await q(`update platform_invoices set amount_kes = 350 where id = $1`, [id]);
    const d = await overview();
    expect(d.recurring.months.find((m) => m.month === '2039-12')!.endKes).toBe(1200 + 450);
    await q(`update platform_invoices set status = 'void' where id = $1`, [id]);
  });

  it('sorts unpaid bills by age, adding up to all of them', async () => {
    for (const [due, kes] of [['2040-02-10T20:00:00Z', 10], ['2040-02-09T20:59:00Z', 20], ['2040-01-20T09:00:00Z', 40], ['2039-12-20T09:00:00Z', 80], ['2039-10-01T09:00:00Z', 160]] as const) await invoice(b, { kes, due, status: kes === 20 ? 'open' : 'overdue' });
    const { unpaid } = await overview();
    expect(unpaid.ages).toEqual([
      { age: 'not_due', kes: 10, bills: 1 },
      { age: '1_7', kes: 20, bills: 1 },
      { age: '8_30', kes: 40, bills: 1 },
      { age: '31_60', kes: 80, bills: 1 },
      { age: 'over_60', kes: 160, bills: 1 },
    ]);
    const [all] = await q(`select sum(amount_kes)::int as kes from platform_invoices where status in ('open', 'overdue')`);
    expect(unpaid.totalKes).toBe(all.kes);
    expect(unpaid.late).toEqual([expect.objectContaining({ tenantId: b.tenantId, kes: 300, days: 132 })]);
  });

  it('sets income against the real SMS and AI cost of the same days', async () => {
    // a's latest bill covers January. Messages outside it do not count.
    const sms = (at: string, cost: number | null, charged: number, status = 'sent') =>
      q(`insert into message_delivery_logs (tenant_id, channel, to_masked, segments, status, cost_kes, charged_cents, created_at) values ($1, 'sms', '07xx', 1, $2, $3, $4, $5)`, [a.tenantId, status, cost, charged, at]);
    await sms('2039-12-31T20:59:59Z', 50, 100);
    await sms('2039-12-31T21:00:00Z', 0.35, 60);
    await sms('2040-01-20T09:00:00Z', 0.4, 60);
    await sms('2040-01-21T09:00:00Z', null, 60);
    await sms('2040-01-22T09:00:00Z', null, 0, 'failed');
    await sms('2040-01-31T21:00:00Z', 50, 100);
    const ledger = (direction: string, reason: string, cents: number | null, kes: number) =>
      q(`insert into tenant_message_ledger (tenant_id, direction, reason, segments, kes_amount, balance_after, amount_cents, created_at) values ($1, $2, $3, 1, $4, 0, $5, '2040-01-20T09:00:00Z')`, [a.tenantId, direction, reason, kes, cents]);
    await ledger('debit', 'lifecycle', 120, 1.2);
    await ledger('debit', 'lifecycle', null, 0.6); // from before the balance was money
    await ledger('credit', 'refund', 60, 0.6);
    await ledger('credit', 'topup', 100_000, 1000);
    await ledger('debit', 'adjustment', 5000, 50);
    const ai = (credits: number, micro: number) => q(`insert into assistant_ledger (tenant_id, reason, credits, balance_after, cost_micro_usd, created_at) values ($1, 'usage', $2, 0, $3, '2040-01-20T09:00:00Z')`, [a.tenantId, credits, micro]);
    await ai(-3000, 100_000);
    await ai(0, 9_000_000); // their own key: NetPort pays nothing

    const { costs } = await overview();
    const row = costs.isps.find((x) => x.tenantId === a.tenantId)!;
    expect(row).toMatchObject({
      income: { billKes: 1300, smsKes: 1.2, aiKes: 30 },
      cost: { smsKes: 0.75, aiKes: Math.round(0.1 * costs.kesPerUsd * 100) / 100 },
      smsSent: 3,
      smsCostUnknown: 1,
    });
    expect(row.leftKes).toBeCloseTo(row.incomeKes - row.costKes, 2);
    expect(costs.notRecorded).toEqual(['whatsapp', 'server']);
  });

  it('shows where new ISPs stop, and who is close to a limit or shrinking', async () => {
    const customer = await createCustomer(ctx, a, a.planId);
    await q(`insert into nas_devices (tenant_id, name, host, api_username, api_password_enc, last_heartbeat_at) values ($1, 'R', '10.0.0.1', 'x', 'x', now())`, [a.tenantId]);
    await q(`insert into nas_devices (tenant_id, name, host, api_username, api_password_enc) values ($1, 'R', '10.0.0.1', 'x', 'x')`, [b.tenantId]);
    await q(`insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, paid_at) values ($1, $2, 'cash', 'manual', 'success', 100, 100, now())`, [a.tenantId, customer.id]);
    await q(`insert into tenant_usage_daily (tenant_id, day, active_subscribers, routers) values ($1, '2040-02-10', 80, 2), ($1, '2040-01-10', 100, 2), ($2, '2040-02-10', 9, 1)`, [a.tenantId, b.tenantId]);
    await q(`update tenants set status = 'active', entitlement_overrides = '{"limits":{"routers":2,"customers":1000}}' where id = $1`, [a.tenantId]);

    const d = await overview();
    const step = (s: string) => d.trials.steps.find((x) => x.step === s)!;
    expect(step('signed_up').isps).toBe(3);
    expect(step('payment').isps).toBe(1);
    // b added a router that never checked in; c joined five days ago and is still starting.
    expect(step('router')).toMatchObject({ isps: 1, stoppedBefore: 1 });
    expect(d.trials.starting).toBe(1);
    expect(d.trials.stuck.map((s) => [s.tenantId, s.next])).toEqual(expect.arrayContaining([[b.tenantId, 'router'], [a.tenantId, 'paid_netport']]));
    expect(d.usage.nearLimit).toEqual(expect.arrayContaining([expect.objectContaining({ tenantId: a.tenantId, what: 'routers', used: 2, limit: 2, state: 'blocked' })]));
    expect(d.usage.falling).toEqual([expect.objectContaining({ tenantId: a.tenantId, now: 80, before: 100, percent: -20 })]);
    expect(d.usage).toMatchObject({ noCounts: before.noCounts + 1, tooNew: 1 });
    // Totals only: nothing about the customer.
    expect(JSON.stringify(d)).not.toContain(customer.phone);
    expect(JSON.stringify(d)).not.toContain(customer.id);
  });

  it('says when a reason for leaving is not recorded', async () => {
    await q(`update tenants set status = 'cancelled', suspended_reason = null where id = $1`, [b.tenantId]);
    await q(`update tenants set status = 'purge_scheduled', suspended_reason = 'Bill not paid (test)' where id = $1`, [c.tenantId]);
    const { leaving } = await overview();
    expect(leaving).toMatchObject({ left: before.left + 2, notRecorded: before.notRecorded + 1 });
    expect(leaving.pauseReasons).toContainEqual({ reason: 'Bill not paid (test)', isps: 1 });
    await q(`update tenants set status = 'active', suspended_reason = null where id = any($1)`, [[b.tenantId, c.tenantId]]);
  });

  it('is for the NetPort team only', async () => {
    for (const role of ['owner', 'viewer']) {
      const email = `${uniq(role)}@netport.test`;
      await q(`insert into platform_users (email, full_name, password_hash, role) values ($1, 'Team', $2, $3)`, [email, await hashPassword(PASSWORD), role]);
      const login = await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200);
      const challenge = login.body.challenge as string;
      const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200);
      const done = await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret as string) }).expect(200);
      const res = await ctx.http().get('/platform/business').set(auth(done.body.accessToken as string));
      expect({ role, status: res.status }).toEqual({ role, status: 200 });
      expect(Object.keys(res.body)).toEqual(expect.arrayContaining(['recurring', 'trials', 'costs', 'usage', 'unpaid', 'leaving', 'cohorts']));
    }
    const customer = await createCustomer(ctx, a, a.planId);
    await ctx.http().get('/platform/business').set(auth(a.ownerToken)).expect(403);
    await ctx.http().get('/platform/business').set(auth(await subscriberLogin(ctx, a, customer.phone))).expect(403);
    await ctx.http().get('/platform/business').expect(401);
  });
});
