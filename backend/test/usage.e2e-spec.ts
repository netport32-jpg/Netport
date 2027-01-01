import { UsageService } from '../src/usage/usage.service';
import { auth, createCustomer, createTestContext, enrollTotp, inviteStaff, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

const GB = 1024 ** 3;

describe('Usage, sessions, statements and receipts (S9, §20)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let nasId: string;
  let customer: { id: string; phone: string; accountNumber: string };
  let token: string;
  let paymentId: string;

  const session = (o: { startedHoursAgo: number; hours: number | null; down: number; up: number; cause?: string; mac?: string }) =>
    ctx.admin.query(
      `insert into radius_sessions (tenant_id, nas_id, customer_id, acct_session_id, username, started_at, updated_at, stopped_at, session_seconds, input_bytes, output_bytes, terminate_cause, calling_station_id)
       values ($1, $2, $3, $4, 'user', now() - make_interval(hours => $5), now(), case when $6::int is null then null else now() - make_interval(hours => $5) + make_interval(hours => $6::int) end, coalesce($6::int, 0) * 3600, $7, $8, $9, $10)`,
      [t.tenantId, nasId, customer.id, `s-${Math.random().toString(36).slice(2)}`, o.startedHoursAgo, o.hours, o.up, o.down, o.cause ?? null, o.mac ?? 'AA:BB:CC:00:11:22'],
    );

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
    const nas = await ctx.admin.query(`insert into nas_devices (tenant_id, name, host, api_username, api_password_enc) values ($1, 'core', '10.0.0.9', 'api', 'x') returning id`, [t.tenantId]);
    nasId = nas.rows[0].id;
    customer = await createCustomer(ctx, t, t.planId);
    token = await subscriberLogin(ctx, t, customer.phone);
    await session({ startedHoursAgo: 50, hours: 5, down: 3 * GB, up: GB / 2, cause: 'Lost-Carrier' });
    await session({ startedHoursAgo: 30, hours: 10, down: 2 * GB, up: GB / 4, cause: 'User-Request', mac: 'AA:BB:CC:00:11:33' });
    await session({ startedHoursAgo: 2, hours: null, down: GB, up: GB / 8 });

    const maker = await inviteStaff(ctx, t, 'accounting');
    const checker = await inviteStaff(ctx, t, 'accounting');
    await enrollTotp(ctx, checker.token, checker.email);
    const manual = await ctx.http().post('/payments/manual').set(auth(maker.token)).send({ customerId: customer.id, amount: t.planPrice, provider: 'bank', reference: 'BANKREF9' }).expect(201);
    await ctx.http().post(`/payments/${manual.body.id}/approve`).set(auth(checker.token)).send({}).expect(201);
    paymentId = manual.body.id;
  });

  afterAll(() => ctx.close());

  it('lists sessions newest first with plain-language disconnect reasons', async () => {
    const r = await ctx.http().get('/me/sessions').set(auth(token)).expect(200);
    expect(r.body.meta.total).toBe(3);
    expect(r.body.data[0].endedAt).toBeNull();
    expect(r.body.data.map((s: { disconnectReason: string | null }) => s.disconnectReason)).toEqual([null, 'Disconnected from your router or device', 'Signal lost']);
    expect(JSON.stringify(r.body)).not.toContain('Lost-Carrier');
  });

  it('shows what is live now', async () => {
    const r = await ctx.http().get('/me/sessions/live').set(auth(token)).expect(200);
    expect(r.body.online).toBe(true);
    expect(r.body.sessions).toHaveLength(1);
  });

  it('charts daily usage in Nairobi days, marked approximate', async () => {
    const r = await ctx.http().get('/me/usage').query({ granularity: 'day' }).set(auth(token)).expect(200);
    expect(r.body.approximate).toBe(true);
    expect(r.body.buckets).toHaveLength(30);
    const total = r.body.buckets.reduce((s: number, b: { downloadBytes: number }) => s + Number(b.downloadBytes), 0);
    expect(total).toBe(6 * GB);
    expect(r.body.devices.length).toBe(2);
  });

  it('exports a statement as CSV and as PDF', async () => {
    const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const to = new Date().toISOString();
    const csv = await ctx.http().get('/me/statement').query({ from, to, format: 'csv' }).set(auth(token)).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment');
    expect(csv.text).toContain('BANKREF9');
    const pdf = await ctx.http().get('/me/statement').query({ from, to, format: 'pdf' }).set(auth(token)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('refuses statements longer than a year', async () => {
    await ctx.http().get('/me/statement').query({ from: '2024-01-01T00:00:00Z', to: '2026-01-01T00:00:00Z', format: 'csv' }).set(auth(token)).expect(422);
  });

  it('issues a receipt PDF only to the payer and their ISP', async () => {
    const mine = await ctx.http().get(`/me/payments/${paymentId}/receipt.pdf`).set(auth(token)).expect(200);
    expect(mine.headers['content-type']).toContain('application/pdf');
    const other = await createCustomer(ctx, t, t.planId);
    const otherToken = await subscriberLogin(ctx, t, other.phone);
    await ctx.http().get(`/me/payments/${paymentId}/receipt.pdf`).set(auth(otherToken)).expect(404);
    await ctx.http().get(`/payments/${paymentId}/receipt.pdf`).set(auth(t.ownerToken)).expect(200);
    const rival = await setupTenant(ctx);
    await ctx.http().get(`/payments/${paymentId}/receipt.pdf`).set(auth(rival.ownerToken)).expect(404);
    await ctx.http().get(`/customers/${customer.id}/usage/sessions`).set(auth(rival.ownerToken)).expect(404);
    await ctx.http().get(`/customers/${customer.id}/usage`).set(auth(rival.ownerToken)).expect(404);
  });

  it('gives staff the same view of a customer', async () => {
    const r = await ctx.http().get(`/customers/${customer.id}/usage/sessions`).set(auth(t.ownerToken)).expect(200);
    expect(r.body.meta.total).toBe(3);
    const chart = await ctx.http().get(`/customers/${customer.id}/usage`).query({ granularity: 'week' }).set(auth(t.ownerToken)).expect(200);
    expect(chart.body.buckets).toHaveLength(12);
  });

  it('rolls old sessions into monthly totals before purging them', async () => {
    await ctx.admin.query(
      `insert into radius_sessions (tenant_id, nas_id, customer_id, acct_session_id, username, started_at, updated_at, stopped_at, session_seconds, input_bytes, output_bytes)
       values ($1, $2, $3, 'ancient-1', 'user', now() - interval '14 months', now() - interval '14 months', now() - interval '14 months' + interval '1 hour', 3600, 100, 5000)`,
      [t.tenantId, nasId, customer.id],
    );
    await ctx.app.get(UsageService).rollupAndPurge();
    const gone = await ctx.admin.query(`select 1 from radius_sessions where acct_session_id = 'ancient-1'`);
    expect(gone.rows).toHaveLength(0);
    const kept = await ctx.admin.query(`select sessions, download_bytes from customer_usage_monthly where customer_id = $1`, [customer.id]);
    expect(kept.rows).toHaveLength(1);
    expect(Number(kept.rows[0].download_bytes)).toBe(5000);
    // Idempotent: a second run changes nothing.
    await ctx.app.get(UsageService).rollupAndPurge();
    const again = await ctx.admin.query(`select sessions from customer_usage_monthly where customer_id = $1`, [customer.id]);
    expect(again.rows[0].sessions).toBe(1);
  });
});
