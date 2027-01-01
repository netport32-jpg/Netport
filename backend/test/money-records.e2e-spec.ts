import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { env } from '../src/config/env';
import { PlatformLifecycleService } from '../src/platform/platform-lifecycle.service';
import { RecycleService } from '../src/workspace/recycle.service';
import { auth, createCustomer, createTestContext, nextPhone, receipt, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(180_000);

/** Lines that never change, and rows that change status but are never removed. */
const NEVER_CHANGE = ['customer_credits', 'payment_events', 'audit_logs', 'tenant_message_ledger', 'assistant_ledger', 'service_extensions'];
const NEVER_REMOVED = ['payments', 'invoices', 'reversal_requests', 'mpesa_callbacks', 'platform_invoices', 'platform_payments'];

describe('Money records only grow (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  /** The application's own database user, exactly as the server signs in. */
  let app: Pool;
  const q = async <T = Record<string, any>>(text: string, v: unknown[] = []) => (await ctx.admin.query(text, v)).rows as T[];
  const asApp = async <T>(scope: { isp?: string; all?: boolean }, fn: (c: PoolClient) => Promise<T>): Promise<T> => {
    const c = await app.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.bypass_rls', $1, true), set_config('app.tenant_id', $2, true)`, [scope.all ? 'on' : '', scope.isp ?? '']);
      const r = await fn(c);
      await c.query('commit');
      return r;
    } catch (err) {
      await c.query('rollback');
      throw err;
    } finally {
      c.release();
    }
  };
  /** One row in every protected table, for one ISP. */
  const fill = async (t: TenantFixture) => {
    const c = await createCustomer(ctx, t, t.planId);
    const [p] = await q(`insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, credited_at, paid_at, provider_receipt) values ($1, $2, 'mpesa', 'c2b', 'success', 700, 700, now(), now(), $3) returning id`, [t.tenantId, c.id, receipt()]);
    await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id) values ($1, $2, 700, 'payment', $3)`, [t.tenantId, c.id, p.id]);
    await q(`insert into payment_events (tenant_id, payment_id, type) values ($1, $2, 'credited')`, [t.tenantId, p.id]);
    await q(`insert into reversal_requests (tenant_id, payment_id, amount, reason) values ($1, $2, 10, 'test')`, [t.tenantId, p.id]);
    await q(`insert into mpesa_callbacks (tenant_id, kind, payload) values ($1, 'c2b_confirmation', '{}')`, [t.tenantId]);
    await q(`insert into assistant_ledger (tenant_id, reason, credits, balance_after) values ($1, 'topup', 5, 5)`, [t.tenantId]);
    const [s] = await q(`select id from subscriptions where customer_id = $1`, [c.id]);
    await q(`insert into service_extensions (tenant_id, customer_id, subscription_id, to_expires_at, seconds, reason) values ($1, $2, $3, now(), 60, 'goodwill')`, [t.tenantId, c.id, s.id]);
    const [pi] = await q(`insert into platform_invoices (tenant_id, number, amount_kes, status, due_at) values ($1, $2, 100, 'open', now()) returning id`, [t.tenantId, uniq('NPX-')]);
    await q(`insert into platform_payments (tenant_id, invoice_id, kind, amount_kes, method, provider, status) values ($1, $2, 'saas', 100, 'manual', 'manual', 'success')`, [t.tenantId, pi.id]);
    await q(`insert into invoices (tenant_id, customer_id, number, kind, subtotal, amount, period_days, description, due_at) values ($1, $2, $3, 'manual', 100, 100, 0, 'x', now())`, [t.tenantId, c.id, uniq('INV-')]);
    return { ...c, paymentId: p.id as string };
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    [a, b] = [await setupTenant(ctx), await setupTenant(ctx)];
    app = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  });
  afterAll(async () => {
    await app.end();
    await ctx.close();
  });

  describe('as the application', () => {
    beforeAll(() => fill(a));

    it('signs in as a user that is neither the owner nor above the rules', async () => {
      const r = await asApp({ all: true }, (c) => c.query(`select session_user as u, (select rolsuper or rolbypassrls from pg_roles where rolname = session_user) as strong, (select tableowner from pg_tables where tablename = 'customer_credits') as owner`));
      expect(r.rows[0]).toMatchObject({ u: 'netport_app', strong: false });
      expect(r.rows[0].owner).not.toBe('netport_app');
    });

    it.each(NEVER_CHANGE)('%s: cannot be changed or deleted', async (table) => {
      const before = (await q(`select count(*)::int n from ${table} where tenant_id = $1`, [a.tenantId]))[0].n;
      expect(before).toBeGreaterThan(0);
      await expect(asApp({ isp: a.tenantId }, (c) => c.query(`update ${table} set created_at = now()`))).rejects.toThrow(/permission denied/);
      await expect(asApp({ isp: a.tenantId }, (c) => c.query(`delete from ${table}`))).rejects.toThrow(/permission denied/);
      expect((await q(`select count(*)::int n from ${table} where tenant_id = $1`, [a.tenantId]))[0].n).toBe(before);
    });

    it.each(NEVER_REMOVED)('%s: cannot be deleted', async (table) => {
      await expect(asApp({ isp: a.tenantId }, (c) => c.query(`delete from ${table}`))).rejects.toThrow(/permission denied/);
    });

    it('is refused even if someone gives the rights back', async () => {
      await q(`grant update, delete on ${NEVER_CHANGE.join(', ')} to netport_app`);
      await q(`grant delete on ${NEVER_REMOVED.join(', ')} to netport_app`);
      try {
        for (const t of NEVER_CHANGE) {
          await expect(asApp({ isp: a.tenantId }, (c) => c.query(`update ${t} set created_at = now()`))).rejects.toThrow(`${t} cannot be changed`);
          await expect(asApp({ isp: a.tenantId }, (c) => c.query(`delete from ${t}`))).rejects.toThrow(`${t} cannot be deleted`);
          // The words that open the maintenance path do nothing for the application.
          await expect(asApp({ isp: a.tenantId }, (c) => c.query(`select set_config('app.records_unlock', 'please', true), set_config('app.erase_isp', '${a.tenantId}', true)`).then(() => c.query(`delete from ${t}`)))).rejects.toThrow('cannot be deleted');
        }
        for (const t of NEVER_REMOVED) await expect(asApp({ isp: a.tenantId }, (c) => c.query(`delete from ${t}`))).rejects.toThrow(`${t} cannot be deleted`);
      } finally {
        await q(`revoke update, delete on ${NEVER_CHANGE.join(', ')} from netport_app`);
        await q(`revoke delete on ${NEVER_REMOVED.join(', ')} from netport_app`);
      }
    });

    it('cannot remove the lines by deleting the customer or the ISP they belong to', async () => {
      const c = await fill(a);
      await expect(asApp({ isp: a.tenantId }, (x) => x.query('delete from customers where id = $1', [c.id]))).rejects.toThrow('cannot be deleted');
      await expect(asApp({ all: true }, (x) => x.query('delete from tenants where id = $1', [a.tenantId]))).rejects.toThrow('only by the erase job');
      expect(await q('select 1 from customer_credits where customer_id = $1', [c.id])).toHaveLength(1);
    });

    it('can still add lines and move a payment on', async () => {
      const c = await fill(a);
      await asApp({ isp: a.tenantId }, async (x) => {
        await x.query(`insert into customer_credits (tenant_id, customer_id, amount, kind, note) values ($1, $2, -700, 'adjustment', 'correction')`, [a.tenantId, c.id]);
        await x.query(`update payments set status = 'reversed' where id = $1`, [c.paymentId]);
      });
      expect((await q('select sum(amount)::int s from customer_credits where customer_id = $1', [c.id]))[0].s).toBe(0);
    });
  });

  it('the database owner must say why, and can', async () => {
    const c = await fill(a);
    await expect(q('update customer_credits set note = $2 where customer_id = $1', [c.id, 'x'])).rejects.toThrow('cannot be changed');
    const x = await ctx.admin.connect();
    try {
      await x.query('begin');
      await x.query(`select set_config('app.records_unlock', 'court order', true)`);
      expect((await x.query('update customer_credits set note = $2 where customer_id = $1', [c.id, 'fixed by hand'])).rowCount).toBe(1);
      await x.query('commit');
    } finally {
      x.release();
    }
    await expect(q('delete from customer_credits where customer_id = $1', [c.id])).rejects.toThrow('cannot be deleted');
  });

  it('erasing a deleted customer keeps the money and removes the person from it', async () => {
    const phone = nextPhone();
    const c = await createCustomer(ctx, a);
    const code = receipt();
    const [p] = await q(`insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, credited_at, provider_receipt, checkout_request_id) values ($1, $2, 'mpesa', 'stk', 'success', 900, 900, now(), $3, $4) returning id`, [a.tenantId, c.id, code, uniq('ws_')]);
    await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id) values ($1, $2, 900, 'payment', $3)`, [a.tenantId, c.id, p.id]);
    await q(`insert into mpesa_callbacks (tenant_id, kind, trans_id, payload) values ($1, 'c2b_confirmation', $2, $3)`, [a.tenantId, code, { TransID: code, TransAmount: '900', MSISDN: phone, FirstName: 'WANJIKU' }]);
    await q(`insert into mpesa_callbacks (tenant_id, kind, checkout_request_id, payload) select $1, 'stk', checkout_request_id, $3 from payments where id = $2`, [a.tenantId, p.id, { Body: { stkCallback: { ResultCode: 0, CallbackMetadata: { Item: [{ Name: 'Amount', Value: 900 }, { Name: 'PhoneNumber', Value: Number(phone) }] } } } }]);
    await q(`update customers set deleted_at = now() - interval '31 days' where id = $1`, [c.id]);
    await ctx.app.get(RecycleService).eraseExpired();
    expect((await q('select full_name from customers where id = $1', [c.id]))[0].full_name).toBe('Erased customer');
    expect((await q('select sum(amount)::int s from customer_credits where customer_id = $1', [c.id]))[0].s).toBe(900);
    const calls = JSON.stringify(await q('select payload from mpesa_callbacks where trans_id = $1 or checkout_request_id = (select checkout_request_id from payments where id = $2)', [code, p.id]));
    expect(calls).toContain(code);
    expect(calls).toContain('900');
    expect(calls).not.toContain(phone);
    expect(calls).not.toContain('WANJIKU');
  });

  describe('undoing an import (the one normal action that removes such lines)', () => {
    const importOne = async () => {
      const phone = nextPhone();
      const run = await ctx.http().post('/imports').set(auth(a.ownerToken)).send({ target: 'customers', headers: ['Name', 'Phone', 'Balance'], rows: [['Opening Person', phone, '350']], mapping: { columns: { fullName: 'Name', phone: 'Phone', balance: 'Balance' } } }).expect(201);
      const [c] = await q('select id from customers where phone = $1', [phone]);
      expect((await q('select amount from customer_credits where customer_id = $1', [c.id])).map((r) => r.amount)).toEqual([350]);
      return { runId: run.body.id as string, customerId: c.id as string };
    };

    it('removes what the file said they had, and writes each line down', async () => {
      const { runId, customerId } = await importOne();
      const undo = await ctx.http().post(`/imports/${runId}/undo`).set(auth(a.ownerToken)).expect(200);
      expect(undo.body.removed).toBe(1);
      expect(await q('select 1 from customers where id = $1', [customerId])).toHaveLength(0);
      const log = await q(`select metadata from audit_logs where tenant_id = $1 and action = 'records.import_line_removed' and target_id = $2`, [a.tenantId, customerId]);
      expect(log.map((l) => l.metadata)).toEqual([expect.objectContaining({ table: 'customer_credits', amount: 350, kind: 'adjustment' })]);
    });

    it('keeps a customer who got credit from staff since', async () => {
      const { runId, customerId } = await importOne();
      await ctx.http().post(`/customers/${customerId}/credit`).set(auth(a.ownerToken)).send({ amount: 20, note: 'goodwill' }).expect(201);
      const undo = await ctx.http().post(`/imports/${runId}/undo`).set(auth(a.ownerToken)).expect(200);
      expect(undo.body).toMatchObject({ removed: 0, kept: [{ id: customerId, reason: 'has credit since' }] });
    });

    it('is refused by the database a day later and for real payments, whatever the code does', async () => {
      const { runId, customerId } = await importOne();
      await q(`update import_runs set created_at = now() - interval '26 hours' where id = $1`, [runId]);
      await expect(asApp({ isp: a.tenantId }, (c) => c.query('delete from customers where id = $1', [customerId]))).rejects.toThrow('cannot be deleted');
      const second = await importOne();
      const [p] = await q(`insert into payments (tenant_id, customer_id, provider, method, status, amount) values ($1, $2, 'mpesa', 'c2b', 'success', 50) returning id`, [a.tenantId, second.customerId]);
      await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id) values ($1, $2, 50, 'payment', $3)`, [a.tenantId, second.customerId, p.id]);
      await expect(asApp({ isp: a.tenantId }, (c) => c.query('delete from customers where id = $1', [second.customerId]))).rejects.toThrow('cannot be deleted');
    });
  });

  it('erasing a whole ISP is possible, through the erase job only, and is written down', async () => {
    const gone = await setupTenant(ctx);
    await fill(gone);
    await q(`update tenants set deleted_at = now() - interval '40 days', scheduled_purge_at = now() - interval '1 day', status = 'cancelled' where id = $1`, [gone.tenantId]);
    const was = env.TENANT_ERASURE_ENABLED;
    env.TENANT_ERASURE_ENABLED = true;
    try {
      expect((await ctx.app.get(PlatformLifecycleService).purgeDueTenants()).ids).toContain(gone.tenantId);
    } finally {
      env.TENANT_ERASURE_ENABLED = was;
    }
    expect(await q('select 1 from customer_credits where tenant_id = $1', [gone.tenantId])).toHaveLength(0);
    const log = await q(`select actor_name, tenant_id, metadata from audit_logs where action = 'isp.removed' and target_id = $1`, [gone.tenantId]);
    expect(log).toEqual([{ actor_name: 'netport_app', tenant_id: null, metadata: expect.objectContaining({ slug: gone.slug }) }]);
  });

  describe('money of one ISP never points at a customer of another', () => {
    it('is refused for payments, credit, bills, packages and history, even for work across all ISPs', async () => {
      const [mine, theirs] = [await fill(a), await fill(b)];
      const sub = (await q('select id from subscriptions where customer_id = $1', [theirs.id]))[0].id;
      const all = (text: string, v: unknown[]) => asApp({ all: true }, (c) => c.query(text, v));
      const refused = /does not belong to this ISP/;
      await expect(all(`insert into payments (tenant_id, customer_id, provider, method, amount) values ($1, $2, 'mpesa', 'c2b', 5)`, [a.tenantId, theirs.id])).rejects.toThrow(refused);
      await expect(all(`insert into customer_credits (tenant_id, customer_id, amount, kind) values ($1, $2, 5, 'adjustment')`, [a.tenantId, theirs.id])).rejects.toThrow(refused);
      await expect(all(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id) values ($1, $2, 5, 'transfer', $3)`, [a.tenantId, mine.id, theirs.paymentId])).rejects.toThrow(refused);
      await expect(all(`insert into invoices (tenant_id, customer_id, number, kind, subtotal, amount, period_days, description, due_at) values ($1, $2, $3, 'manual', 1, 1, 0, 'x', now())`, [a.tenantId, theirs.id, uniq('X-')])).rejects.toThrow(refused);
      await expect(all(`insert into invoices (tenant_id, customer_id, subscription_id, number, kind, subtotal, amount, period_days, description, due_at) values ($1, $2, $4, $3, 'manual', 1, 1, 0, 'x', now())`, [a.tenantId, mine.id, uniq('X-'), sub])).rejects.toThrow(refused);
      await expect(all(`insert into payment_events (tenant_id, payment_id, type) values ($1, $2, 'x')`, [a.tenantId, theirs.paymentId])).rejects.toThrow(refused);
      await expect(all(`insert into reversal_requests (tenant_id, payment_id, amount, reason) values ($1, $2, 1, 'x')`, [a.tenantId, theirs.paymentId])).rejects.toThrow(refused);
      await expect(all('update payments set customer_id = $2 where id = $1', [mine.paymentId, theirs.id])).rejects.toThrow(refused);
      await expect(all('update subscriptions set plan_id = $2 where customer_id = $1', [mine.id, b.planId])).rejects.toThrow(refused);
      await expect(all('update payments set tenant_id = $2 where id = $1', [mine.paymentId, b.tenantId])).rejects.toThrow(refused);
    });

    it('is refused for a signed-in ISP that guesses another ISP’s ids, and normal changes still work', async () => {
      const [mine, other, theirs] = [await fill(a), await createCustomer(ctx, a), await fill(b)];
      await expect(asApp({ isp: a.tenantId }, (c) => c.query(`insert into customer_credits (tenant_id, customer_id, amount, kind) values ($1, $2, 5, 'adjustment')`, [a.tenantId, theirs.id]))).rejects.toThrow(/does not belong to this ISP/);
      await asApp({ isp: a.tenantId }, (c) => c.query('update payments set customer_id = $2 where id = $1', [mine.paymentId, other.id]));
      await expect(asApp({ isp: a.tenantId }, (c) => c.query('update payments set customer_id = $2 where id = $1', [mine.paymentId, randomUUID()]))).rejects.toThrow(/does not belong to this ISP/);
    });
  });
});
