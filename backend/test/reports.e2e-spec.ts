import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** Reports → Business and Team performance, and rating a staff member by their review code. */
describe('Reports (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let ownerId: string;
  let code: string;

  const today = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  const daysAgo = (n: number) => new Date(Date.now() + 3 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    const { rows } = await ctx.admin.query<{ id: string; review_code: string }>(`select id, review_code from staff_users where lower(email) = lower($1)`, [a.ownerEmail]);
    ownerId = rows[0].id;
    code = rows[0].review_code;
  });
  afterAll(() => ctx.close());

  it('gives every staff member a short review code', () => {
    expect(code).toMatch(/^[0-9A-F]{6}$/);
  });

  it('adds up money for the range, compares it with the period before, and keeps ISPs apart', async () => {
    const c1 = await createCustomer(ctx, a, a.planId);
    const c2 = await createCustomer(ctx, a, a.planId);
    const pay = (customerId: string, amount: number, when: string, provider = 'mpesa', status = 'success') =>
      ctx.admin.query(
        `insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, credited_at)
         values ($1, $2, $3, 'c2b', $5, $4, $4, now() - $6::interval)`,
        [a.tenantId, customerId, provider, amount, status, when],
      );
    await pay(c1.id, 1500, '1 hour');
    await pay(c2.id, 500, '2 days', 'bank');
    // Failed attempts and account credit are not money in.
    await pay(c2.id, 900, '1 hour', 'mpesa', 'failed');
    await pay(c2.id, 700, '1 hour', 'credit');
    // Last week's money lands in the comparison period, not this one.
    await ctx.admin.query(
      `insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, credited_at)
       values ($1, $2, 'mpesa', 'c2b', 'success', 1000, 1000, now() - interval '10 days')`,
      [a.tenantId, c1.id],
    );

    const res = await ctx.http().get('/analytics/business').query({ from: daysAgo(6), to: today() }).set(auth(a.ownerToken)).expect(200);
    expect(res.body.money).toMatchObject({ revenue: 2000, previous: 1000, change: 100, payments: 2, payers: 2, arpu: 1000 });
    expect(res.body.customers.new).toBeGreaterThanOrEqual(2);
    expect(res.body.series).toHaveLength(7);
    expect(res.body.series.reduce((n: number, x: { revenue: number }) => n + x.revenue, 0)).toBe(2000);
    expect(res.body.range.bucket).toBe('day');

    const other = await ctx.http().get('/analytics/business').query({ from: daysAgo(6), to: today() }).set(auth(b.ownerToken)).expect(200);
    expect(other.body.money.revenue).toBe(0);
  });

  it('refuses back-to-front or very long ranges', async () => {
    await ctx.http().get('/analytics/business').query({ from: today(), to: daysAgo(3) }).set(auth(a.ownerToken)).expect(400);
    await ctx.http().get('/analytics/business').query({ from: '2020-01-01', to: today() }).set(auth(a.ownerToken)).expect(400);
    await ctx.http().get('/analytics/team').query({ from: 'yesterday', to: today() }).set(auth(a.ownerToken)).expect(400);
  });

  it('lets a customer rate the person who helped them by code, once a week, and counts it for that person', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const token = await subscriberLogin(ctx, a, c.phone);
    const who = await ctx.http().get(`/me/staff/${code.toLowerCase()}`).set(auth(token)).expect(200);
    expect(who.body).toEqual({ code, name: 'Owner', department: 'Management' });
    await ctx.http().get('/me/staff/ZZZZZZ').set(auth(token)).expect(404);

    // Resolved tickets and finished jobs count for whoever did them, and only a rating from someone they served counts.
    await ctx.admin.query(
      `insert into tickets (tenant_id, customer_id, subject, description, status, assigned_to_id, created_at, resolved_at, sla_due_at)
       values ($1, $2, 'Slow', 'Slow at night', 'resolved', $3, now() - interval '5 hours', now() - interval '1 hour', now())`,
      [a.tenantId, c.id, ownerId],
    );
    await ctx.http().post('/me/feedback').set(auth(token)).send({ subjectType: 'staff', staffCode: code, rating: 5, comment: 'Fixed it in minutes' }).expect(201);
    expect((await ctx.http().post('/me/feedback').set(auth(token)).send({ subjectType: 'staff', staffCode: code, rating: 1 }).expect(409)).body.error).toBe('ALREADY_RATED');

    // A customer of another ISP can't find this ISP's staff.
    const cb = await createCustomer(ctx, b, b.planId);
    const tb = await subscriberLogin(ctx, b, cb.phone);
    await ctx.http().get(`/me/staff/${code}`).set(auth(tb)).expect(404);

    await ctx.admin.query(
      `insert into jobs (tenant_id, number, type, status, title, customer_id, assignee_id, completed_at)
       values ($1, 9001, 'install', 'done', 'New install', $2, $3, now())`,
      [a.tenantId, c.id, ownerId],
    );

    const team = await ctx.http().get('/analytics/team').query({ from: daysAgo(29), to: today() }).set(auth(a.ownerToken)).expect(200);
    const me = team.body.members.find((m: { id: string }) => m.id === ownerId);
    expect(me).toMatchObject({ ticketsResolved: 1, jobsDone: 1, installs: 1, rating: 5, ratings: 1, withinSla: 100, reviewCode: code });
    expect(me.score).toBe(3);
    expect(me.comments[0]).toMatchObject({ rating: 5, comment: 'Fixed it in minutes' });
    expect(team.body.standout).toMatchObject({ id: ownerId });

    const biz = await ctx.http().get('/analytics/business').query({ from: daysAgo(6), to: today() }).set(auth(a.ownerToken)).expect(200);
    expect(biz.body.support).toMatchObject({ resolved: 1, avgResolutionHours: 4, withinSla: 100, rating: 5, ratings: 1 });
  });
});
