import { env } from '../src/config/env';
import { PlatformLifecycleService } from '../src/platform/platform-lifecycle.service';
import { PlatformPaymentsService } from '../src/platform/platform-payments.service';
import { auth, createTestContext, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/**
 * One ISP from joining to being billed, by the calendar the owner promised: joins 1 Jan, free
 * until 15 Jan, nothing upfront, first bill 15 Feb, 7 days to pay, paused 3 days later, deleted
 * 30 days after that. The clock is passed in, so every date is exact.
 */
describe('Monthly billing with nothing upfront (e2e)', () => {
  let ctx: TestContext;
  let isp: TenantFixture;
  let idle: TenantFixture;
  const at = (s: string) => new Date(`${s}:00+03:00`);
  const q = async (text: string, v: unknown[] = []) => (await ctx.admin.query(text, v)).rows;
  const tick = (when: string) => ctx.app.get(PlatformLifecycleService).runLifecycleTick(at(when));
  const tenant = async (t: TenantFixture) => (await q(`select * from tenants where id = $1`, [t.tenantId]))[0];
  const bills = (t: TenantFixture) => q(`select * from platform_invoices where tenant_id = $1 order by period_start`, [t.tenantId]);
  const mail = (t: TenantFixture, subject: RegExp) => ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === t.ownerEmail && subject.test(String(j.data.subject)));
  const notice = async () => (await ctx.http().get('/saas-billing/notice').set(auth(isp.ownerToken)).expect(200)).body;

  const erasing = env.TENANT_ERASURE_ENABLED;
  beforeAll(async () => {
    env.TENANT_ERASURE_ENABLED = true;
    ctx = await createTestContext();
    isp = await setupTenant(ctx);
    idle = await setupTenant(ctx);
    // Only these two: the clock below is in the future.
    await q(`update tenants set deleted_at = now() where id <> all($1::uuid[])`, [[isp.tenantId, idle.tenantId]]);
    await q(`update tenants set status = 'trial', created_at = $2, trial_ends_at = $3, billed_through = null where id = any($1::uuid[])`, [[isp.tenantId, idle.tenantId], at('2027-01-01T10:20'), at('2027-01-15T10:20')]);
    const plan = async (kind: string) => (await q(`insert into plans (tenant_id, name, kind, speed_mbps, price) values ($1, $2, $2, 5, 50) returning id`, [isp.tenantId, kind]))[0].id as string;
    const add = (planId: string, tag: string, n: number, from: string, to: string) =>
      q(
        `with c as (insert into customers (tenant_id, account_number, full_name, phone) select $1, $3 || g, 'C ' || g, '2547' || $4 || lpad(g::text, 6, '0') from generate_series(1, $5::int) g returning id)
         insert into subscriptions (tenant_id, customer_id, plan_id, status, started_at, expires_at) select $1, id, $2, 'active', $6, $7 from c`,
        [isp.tenantId, planId, tag, { H: '10', S: '20', L: '30' }[tag], n, at(from), at(to)],
      );
    const [home, spot] = [await plan('pppoe'), await plan('hotspot')];
    await add(home, 'H', 40, '2027-01-20T08:00', '2027-02-20T08:00');
    await add(spot, 'S', 3, '2027-01-20T08:00', '2027-01-21T08:00');
    // Left before the first paid month began.
    await add(home, 'L', 5, '2027-01-02T08:00', '2027-01-10T08:00');
    const sale = (provider: string, kes: number, when: string) =>
      q(
        `insert into payments (tenant_id, customer_id, provider, method, status, amount, paid_at)
         select $1, customer_id, $3, 'stk', 'success', $4, $5 from subscriptions where tenant_id = $1 and plan_id = $2 limit 1`,
        [isp.tenantId, spot, provider, kes, at(when)],
      );
    await sale('mpesa', 50_000, '2027-01-14T12:00'); // still on the trial: free
    await sale('mpesa', 20_000, '2027-01-25T12:00');
    await sale('pesapal', 10_000, '2027-02-01T12:00'); // any online provider counts
    await sale('manual', 9_000, '2027-02-02T12:00'); // cash typed in: not billed
  });
  afterAll(async () => {
    env.TENANT_ERASURE_ENABLED = erasing;
    await ctx.close();
  });

  it('carries on after the trial by itself, with nothing to pay', async () => {
    await tick('2027-01-14T12:00');
    expect((await tenant(isp)).status).toBe('trial');
    await tick('2027-01-15T10:30');
    expect((await tenant(isp)).status).toBe('active');
    expect(mail(isp, /nothing to pay today/)).toHaveLength(1);
    expect(String(mail(isp, /nothing to pay today/)[0].data.text)).toContain('15 February 2027');
    await tick('2027-02-14T23:45');
    expect(await bills(isp)).toHaveLength(0);
  });

  it('bills the month just used on 15 February: once, with an email and a notice in the console', async () => {
    await Promise.all([tick('2027-02-15T00:05'), tick('2027-02-15T00:05')]);
    await tick('2027-02-15T00:20');
    const [bill, ...more] = await bills(isp);
    expect(more).toHaveLength(0);
    // 40 PPPoE x 25 + 3% of 30,000. Nothing from the trial, cash, or customers who had left.
    expect(bill).toMatchObject({ status: 'open', amount_kes: 1900, notes: 'NetPort, 15 Jan to 14 Feb 2027' });
    expect(bill.due_at).toEqual(at('2027-02-22T00:05'));
    const sent = mail(isp, /Your NetPort bill for 15 Jan to 14 Feb 2027: KES 1,900/);
    expect(sent).toHaveLength(1);
    expect(String(sent[0].data.text)).toContain('PPPoE: 40 active customers x KES 25 = KES 1,000');
    expect(await notice()).toMatchObject({ bill: { number: bill.number, amountKes: 1900 }, trial: null });
  });

  it('sends no bill to an ISP that used nothing', async () => {
    expect((await tenant(idle)).status).toBe('active');
    expect(await bills(idle)).toHaveLength(0);
  });

  it('never counts a month again when a customer who had left comes back', async () => {
    await q(`update platform_invoices set status = 'void' where tenant_id = $1`, [isp.tenantId]);
    await q(`update subscriptions set expires_at = $2 where tenant_id = $1 and customer_id in (select id from customers where account_number like 'L%')`, [isp.tenantId, at('2027-03-16T08:00')]);
    await tick('2027-02-16T08:00');
    expect((await bills(isp)).filter((b) => b.status !== 'void')).toHaveLength(0);
    await q(`update platform_invoices set status = 'open' where tenant_id = $1`, [isp.tenantId]);
  });

  it('reminds 2 days before, on the day and once late, then pauses 3 days after the due date', async () => {
    await tick('2027-02-19T09:00');
    expect(mail(isp, /^Reminder/)).toHaveLength(0);
    await tick('2027-02-20T09:00');
    await tick('2027-02-21T09:00');
    expect(mail(isp, /^Reminder/)).toHaveLength(1);
    await tick('2027-02-22T00:01');
    await tick('2027-02-22T18:00');
    expect(mail(isp, /is due today/)).toHaveLength(1);
    expect((await tenant(isp)).status).toBe('past_due');
    await tick('2027-02-23T09:00');
    await tick('2027-02-24T09:00');
    expect(mail(isp, /is late/)).toHaveLength(1);
    expect((await tenant(isp)).status).toBe('past_due');
    await tick('2027-02-25T00:10');
    const t = await tenant(isp);
    expect(t.status).toBe('suspended');
    expect(t.scheduled_purge_at).toEqual(at('2027-03-27T00:10'));
  });

  it('warns a week and a day before deleting; paying brings everything back', async () => {
    await tick('2027-03-19T09:00');
    expect(mail(isp, /One week left|Last notice/)).toHaveLength(0);
    await tick('2027-03-20T09:00');
    expect(mail(isp, /One week left/)).toHaveLength(1);
    await tick('2027-03-26T09:00');
    expect(mail(isp, /Last notice/)).toHaveLength(1);
    const [bill] = await bills(isp);
    await ctx.app.get(PlatformPaymentsService).markInvoicePaid(bill.id as string, 'mpesa', uniq('MP'));
    expect(await tenant(isp)).toMatchObject({ status: 'active', suspended_at: null, scheduled_purge_at: null });
    await tick('2027-03-28T09:00');
    expect((await tenant(isp)).status).toBe('active');
    // The month from 15 February had been waiting while the workspace was paused.
    expect(await notice()).toMatchObject({ bill: { amountKes: 45 * 25 } });
  });
});
