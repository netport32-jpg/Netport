import { AlertsService, type AlertPayload } from '../src/alerts/alerts.service';
import { AuditService } from '../src/audit/audit.service';
import { AccessProcessor, MAX_COMMAND_ATTEMPTS } from '../src/network/access.processor';
import { HubClient } from '../src/network/hub.client';
import { PaymentLedger } from '../src/payments/payment-ledger.service';
import { PaymentsProcessor } from '../src/payments/payments.processor';
import { auth, createCustomer, createTestContext, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** What reaches the people on call: real trouble, once, and nothing for ordinary use. */
describe('Alerts to NetPort (e2e)', () => {
  let ctx: TestContext;
  let isp: TenantFixture;
  let sent: jest.SpyInstance<Promise<void>, [AlertPayload]>;
  const kinds = () => sent.mock.calls.map(([p]) => p.kind);
  const record = async (action: string, times: number) => {
    for (let i = 0; i < times; i++) await ctx.app.get(AuditService).record({ action, targetType: 'staff', tenantId: isp.tenantId });
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    isp = await setupTenant(ctx, { planPrice: 1500 });
    sent = jest.spyOn(ctx.app.get(AlertsService), 'notify').mockResolvedValue(undefined);
  });
  beforeEach(() => sent.mockClear());
  afterAll(async () => ctx?.close());

  it('a busy morning of normal sign-ins is not reported as an attack; wrong passwords are', async () => {
    for (const ok of ['security.login', 'security.step_up', 'security.mfa_enrolled', 'security.recovery_code_used']) await record(ok, 30);
    expect(kinds()).not.toContain('security.burst');
    await record('security.login_failed', 12);
    await record('security.mfa_failed', 8);
    // Counting goes on after the audit row is written.
    await new Promise((done) => setTimeout(done, 100));
    expect(kinds().filter((k) => k === 'security.burst')).toHaveLength(1);
  });

  it('a payment message NetPort stops retrying is reported, with where to find it', async () => {
    const ledger = jest.spyOn(ctx.app.get(PaymentLedger), 'event').mockRejectedValue(new Error('database went away'));
    const code = uniq('TX').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    const { accountNumber } = await createCustomer(ctx, isp, isp.planId);
    const payload = { TransID: code, TransAmount: '1500', BillRefNumber: accountNumber, MSISDN: '254712345678', TransTime: '20270101120000' };
    const add = async (attempts: number) =>
      (
        await ctx.admin.query(
          `insert into mpesa_callbacks (tenant_id, account_id, kind, trans_id, payload, result, attempts, created_at)
           select $1, id, 'c2b_confirmation', $2, $3::jsonb || jsonb_build_object('BusinessShortCode', shortcode), 'error', $4, now() - interval '5 minutes' from tenant_collection_accounts where tenant_id = $1 limit 1 returning id`,
          [isp.tenantId, code, JSON.stringify(payload), attempts],
        )
      ).rows[0].id as string;
    try {
      const early = await add(3);
      await ctx.app.get(PaymentsProcessor).sweep();
      expect(kinds()).not.toContain('payments.callback_abandoned');
      await ctx.admin.query('delete from mpesa_callbacks where id = $1', [early]);

      const last = await add(11);
      await ctx.app.get(PaymentsProcessor).sweep();
      await ctx.app.get(PaymentsProcessor).sweep();
      const calls = sent.mock.calls.map(([p]) => p).filter((p) => p.kind === 'payments.callback_abandoned');
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ severity: 'critical', everyTime: true, metadata: { callbackIds: [last] } });
      expect(JSON.stringify(calls[0])).not.toContain('254712345678');
    } finally {
      ledger.mockRestore();
    }
  });

  it('a paying customer who could not be reconnected is reported; earlier tries and suspensions are not', async () => {
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockRejectedValue(new Error('hub unreachable'));
    const router = await ctx.http().post('/network/routers').set(auth(isp.ownerToken)).send({ name: 'Core', role: 'pppoe', mode: 'radius' }).expect(201);
    const c = await createCustomer(ctx, isp, isp.planId);
    const sa = await ctx
      .http()
      .post('/network/service-accounts')
      .set(auth(isp.ownerToken))
      .send({ customerId: c.id, nasId: router.body.router.id, type: 'pppoe', username: uniq('ppp-'), password: 'S3cret-pw' })
      .expect(201);
    const run = async (action: string, attempts: number) => {
      const { rows } = await ctx.admin.query(
        `insert into access_commands (tenant_id, customer_id, target_type, target_id, action, status, attempts, idempotency_key, requested_by_type, created_at)
         values ($1, $2, 'service_account', $3, $4, 'queued', $5, gen_random_uuid()::text, 'system', clock_timestamp() + interval '1 minute') returning id`,
        [isp.tenantId, c.id, sa.body.id, action, attempts],
      );
      await ctx.app.get(AccessProcessor).execute(isp.tenantId, rows[0].id).catch(() => undefined);
      const [row] = (await ctx.admin.query('select status from access_commands where id = $1', [rows[0].id])).rows;
      await ctx.admin.query('delete from access_commands where id = $1', [rows[0].id]);
      return row.status as string;
    };
    expect(await run('restore', 0)).toBe('queued');
    expect(await run('suspend', MAX_COMMAND_ATTEMPTS - 1)).toBe('failed');
    expect(kinds()).not.toContain('access.restore_failed');
    expect(await run('restore', MAX_COMMAND_ATTEMPTS - 1)).toBe('failed');
    expect(sent.mock.calls.map(([p]) => p).filter((p) => p.kind === 'access.restore_failed')).toEqual([
      expect.objectContaining({ severity: 'critical', tenantId: isp.tenantId }),
    ]);
  });
});
