import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { DatabaseService } from '../src/database/database.service';
import { PaymentsProcessor } from '../src/payments/payments.processor';
import { PaymentsService } from '../src/payments/payments.service';
import { RetentionService } from '../src/platform/retention.service';
import { isUnavailable } from '../src/common/http-exception.filter';
import {
  auth,
  createCustomer,
  createTestContext,
  receipt,
  setupTenant,
  stkCallback,
  subscriberLogin,
  uniq,
  type TenantFixture,
  type TestContext,
} from './helpers';

/** What must hold when something breaks: lost callbacks, a database restart, parallel guessing. */
describe('Failure and recovery', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx, { planPrice: 1500 });
    b = await setupTenant(ctx, { planPrice: 1500 });
  });
  afterAll(async () => ctx?.close());

  it('a big ISP with a payment outage keeps everyone online, and every renewal is still invoiced', async () => {
    const big = await setupTenant(ctx, { planPrice: 1000 });
    const noon = new Date();
    noon.setUTCHours(9, 0, 0, 0);
    // 10,000 paid up; 2,600 past their time (21%, and more than one page of work); 2,300 due tomorrow.
    await ctx.admin.query(
      `with c as (
         insert into customers (tenant_id, account_number, full_name, phone, status, password_hash)
         select $1, 'B' || g, 'Big ' || g, '2547' || lpad((90000000 + g)::text, 8, '0'), 'active', 'x' from generate_series(1, 12600) g returning id, account_number)
       insert into subscriptions (tenant_id, customer_id, plan_id, status, auto_renew, expires_at)
       select $1, id, $2, 'active', substr(account_number, 2)::int between 2601 and 4900,
         $3::timestamptz + case when substr(account_number, 2)::int <= 2600 then interval '-5 days'
           when substr(account_number, 2)::int <= 4900 then interval '20 hours' else interval '20 days' end from c`,
      [big.tenantId, big.planId, noon],
    );
    const cycle = ctx.app.get(BillingCycleProcessor);
    const first = await cycle.runTenant(big.tenantId, noon);
    expect(first).toMatchObject({ paused: true, expired: 0, invoices: 2000 });
    expect((await cycle.runTenant(big.tenantId, noon)).invoices).toBe(300);
    const again = await cycle.runTenant(big.tenantId, noon);
    expect(again).toMatchObject({ invoices: 0, reminders: 0 });
    const count = async (q: string) => Number((await ctx.admin.query(q, [big.tenantId])).rows[0].n);
    expect(await count(`select count(*) n from subscriptions where tenant_id = $1 and status = 'active'`)).toBe(12600);
    expect(await count(`select count(*) n from notifications where tenant_id = $1 and dedupe_key like 'expiry:%:1d'`)).toBe(2300);
  }, 300_000);

  async function startStk() {
    const customer = await createCustomer(ctx, a, a.planId);
    const token = await subscriberLogin(ctx, a, customer.phone);
    const res = await ctx
      .http()
      .post('/payments/initiate')
      .set(auth(token))
      .send({ idempotencyKey: uniq('idem-'), planId: a.planId })
      .expect(201);
    return {
      customer,
      token,
      paymentId: res.body.id as string,
      checkoutRequestId: ctx.daraja.pushes.at(-1)!.checkoutRequestId,
    };
  }
  const age = (paymentId: string, minutes: number) =>
    ctx.admin.query(
      `update payments set created_at = now() - make_interval(mins => $2) where id = $1`,
      [paymentId, minutes],
    );
  const credits = async (paymentId: string) =>
    (
      await ctx.admin.query(
        'select amount from customer_credits where payment_id = $1',
        [paymentId],
      )
    ).rows;
  const payment = async (id: string) =>
    (
      await ctx.admin.query(
        'select status, provider_receipt from payments where id = $1',
        [id],
      )
    ).rows[0];

  it('a paid prompt whose callback never came is credited from the status query, once', async () => {
    const s = await startStk();
    ctx.daraja.queryResults.set(s.checkoutRequestId, {
      resultCode: '0',
      resultDesc: 'Processed',
    });
    const payments = ctx.app.get(PaymentsService);

    expect(await payments.queryStk(a.tenantId, s.paymentId)).toBe('pending');
    expect((await payment(s.paymentId)).status).toBe('processing');

    await age(s.paymentId, 2);
    expect(await payments.queryStk(a.tenantId, s.paymentId)).toBe('final');
    expect((await payment(s.paymentId)).status).toBe('success');
    expect(await credits(s.paymentId)).toHaveLength(1);

    // The callback turns up late: no second credit, but its M-Pesa code is kept.
    const code = receipt();
    await ctx
      .http()
      .post(`/webhooks/lnm/stk/${a.webhookToken}`)
      .send(
        stkCallback(s.checkoutRequestId, {
          amount: a.planPrice,
          receipt: code,
          phone: s.customer.phone,
        }),
      )
      .expect(200);
    expect(await credits(s.paymentId)).toHaveLength(1);
    expect((await payment(s.paymentId)).provider_receipt).toBe(code);
  });

  it('a Paybill confirmation after a status-query credit does not credit again', async () => {
    const s = await startStk();
    const push = ctx.daraja.pushes.at(-1)!;
    ctx.daraja.queryResults.set(s.checkoutRequestId, {
      resultCode: '0',
      resultDesc: 'Processed',
    });
    await age(s.paymentId, 2);
    await ctx.app.get(PaymentsService).queryStk(a.tenantId, s.paymentId);
    const code = receipt();
    const { rows: acc } = await ctx.admin.query(
      'select shortcode from tenant_collection_accounts where tenant_id = $1 limit 1',
      [a.tenantId],
    );
    const confirm = {
      TransactionType: 'Pay Bill',
      TransID: code,
      TransTime: '20261123101500',
      TransAmount: String(a.planPrice),
      BusinessShortCode: acc[0].shortcode,
      BillRefNumber: push.accountReference,
      MSISDN: s.customer.phone,
      FirstName: 'JANE',
    };
    for (let i = 0; i < 2; i++)
      await ctx
        .http()
        .post(`/webhooks/lnm/c2b/${a.webhookToken}/confirm`)
        .send(confirm)
        .expect(200);
    const { rows } = await ctx.admin.query(
      'select count(*)::int n from customer_credits where customer_id = $1 and amount > 0',
      [s.customer.id],
    );
    expect(rows[0].n).toBe(1);
    const { rows: pays } = await ctx.admin.query(
      'select status, provider_receipt from payments where customer_id = $1',
      [s.customer.id],
    );
    expect(pays).toEqual([{ status: 'success', provider_receipt: code }]);
  });

  it('a prompt that expired while M-Pesa was down is credited when M-Pesa answers again', async () => {
    const s = await startStk();
    await ctx.admin.query(
      `update payments set expires_at = now() - interval '30 minutes', created_at = now() - interval '46 minutes' where id = $1`,
      [s.paymentId],
    );
    await ctx.app.get(PaymentsProcessor).sweep();
    expect((await payment(s.paymentId)).status).toBe('expired');

    ctx.daraja.queryResults.set(s.checkoutRequestId, {
      resultCode: '0',
      resultDesc: 'Processed',
    });
    await ctx.admin.query(
      `update payments set updated_at = now() - interval '25 minutes' where id = $1`,
      [s.paymentId],
    );
    await ctx.app.get(PaymentsProcessor).sweep();
    expect((await payment(s.paymentId)).status).toBe('success');
    expect(await credits(s.paymentId)).toHaveLength(1);
  });

  it('a stored callback that failed half-way is processed by the next sweep, once', async () => {
    const s = await startStk();
    const body = stkCallback(s.checkoutRequestId, {
      amount: a.planPrice,
      receipt: receipt(),
      phone: s.customer.phone,
    });
    const { rows } = await ctx.admin.query(
      `insert into mpesa_callbacks (tenant_id, account_id, kind, checkout_request_id, payload, result, error, created_at)
       select $1, id, 'stk', $2, $3, 'error', 'database went away', now() - interval '5 minutes' from tenant_collection_accounts where tenant_id = $1 limit 1 returning id`,
      [a.tenantId, s.checkoutRequestId, JSON.stringify(body)],
    );
    const r = await ctx.app.get(PaymentsProcessor).sweep();
    expect(r.recovered).toBeGreaterThanOrEqual(1);
    await ctx.app.get(PaymentsProcessor).sweep();
    expect((await payment(s.paymentId)).status).toBe('success');
    expect(await credits(s.paymentId)).toHaveLength(1);
    const log = await ctx.admin.query(
      'select result, attempts from mpesa_callbacks where id = $1',
      [rows[0].id],
    );
    expect(log.rows[0]).toEqual({ result: 'accepted', attempts: 2 });
  });

  it('wrong passwords sent at the same moment all count towards the lockout', async () => {
    const email = (
      await ctx.admin.query(
        'select email from staff_users where tenant_id = $1 limit 1',
        [b.tenantId],
      )
    ).rows[0].email as string;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        ctx
          .http()
          .post('/auth/staff/login')
          .set('X-Tenant-Slug', b.slug)
          .send({ email, password: 'wrong-password-123' }),
      ),
    );
    const { rows } = await ctx.admin.query(
      `select count(*) filter (where action <> 'security.login_blocked')::int tried, count(*)::int n from audit_logs
       where metadata->>'email' = $1 and action in ('security.login_failed', 'security.account_locked', 'security.login_blocked')`,
      [email],
    );
    expect(rows[0]).toEqual({ tried: 5, n: 8 });
  });

  it('code guesses sent at the same moment cannot exceed the allowed tries', async () => {
    const customer = await createCustomer(ctx, a, a.planId);
    await ctx
      .http()
      .post('/auth/otp/request')
      .set('X-Tenant-Slug', a.slug)
      .send({ identifier: customer.phone })
      .expect(200);
    const right = await ctx.sms.codeFor(customer.phone);
    const wrong = right === '000000' ? '111111' : '000000';
    await Promise.all(
      Array.from({ length: 10 }, () =>
        ctx
          .http()
          .post('/auth/otp/verify')
          .set('X-Tenant-Slug', a.slug)
          .send({ identifier: customer.phone, code: wrong }),
      ),
    );
    const { rows } = await ctx.admin.query(
      'select attempts, max_attempts from otp_codes where customer_id = $1',
      [customer.id],
    );
    expect(rows[0].attempts).toBe(rows[0].max_attempts);
    await ctx
      .http()
      .post('/auth/otp/verify')
      .set('X-Tenant-Slug', a.slug)
      .send({ identifier: customer.phone, code: right })
      .expect(400);
  });

  it('survives the database dropping every connection', async () => {
    const root = new Pool({
      connectionString: process.env.MIGRATION_DATABASE_URL,
      max: 1,
    });
    await ctx.http().get('/ready').expect(200);
    await root.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and application_name = 'netport-api'`,
    );
    await root.end();
    // More requests than the pool has connections: none may be lost for good.
    for (let i = 0; i < 12; i++) await ctx.http().get('/ready');
    await ctx.http().get('/ready').expect(200);
  });

  it('a failed transaction gives its connection back, and a bad scope never reaches SQL', async () => {
    const db = ctx.app.get(DatabaseService);
    for (let i = 0; i < 12; i++)
      await expect(
        db.asSystem((tx) => tx.execute(sql`select 1/0`)),
      ).rejects.toThrow();
    await expect(
      db.withTenant("x'; drop table tenants; --", (tx) =>
        tx.execute(sql`select 1`),
      ),
    ).rejects.toThrow('Invalid tenant id');
    expect(db.pool.idleCount).toBe(db.pool.totalCount);
  });

  it('a query that runs too long is cut off and reported as "try again"', async () => {
    const db = ctx.app.get(DatabaseService);
    const err = await db
      .asSystem(async (tx) => {
        await tx.execute(sql`set local statement_timeout = 50`);
        await tx.execute(sql`select pg_sleep(2)`);
      })
      .catch((e: unknown) => e);
    expect(isUnavailable(err)).toBe(true);
  });

  it('retention removes expired codes and keeps current ones', async () => {
    const customer = await createCustomer(ctx, a, a.planId);
    const add = (days: number) =>
      ctx.admin.query(
        `insert into otp_codes (tenant_id, customer_id, channel, destination, code_hash, expires_at, max_attempts) values ($1, $2, 'sms', 'x', 'h', now() - make_interval(days => $3), 5) returning id`,
        [a.tenantId, customer.id, days],
      );
    const old = (await add(8)).rows[0].id;
    const recent = (await add(1)).rows[0].id;
    await ctx.app.get(RetentionService).run();
    const { rows } = await ctx.admin.query(
      'select id from otp_codes where id = any($1)',
      [[old, recent]],
    );
    expect(rows.map((r) => r.id)).toEqual([recent]);
  });
});
