import { hashPassword } from '../src/auth/passwords';
import { SmsRouter } from '../src/messaging/gateways/sms-router.service';
import { BusinessDashboardService } from '../src/platform/business-dashboard.service';
import { SaasInvoicingService } from '../src/platform/saas-invoicing.service';
import { auth, createCustomer, createTestContext, enrollAtSignIn, nextPhone, PASSWORD, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

const DAY = 86_400_000;

describe('Demo ISPs', () => {
  let ctx: TestContext;
  let first: string;
  let second: string;
  const q = (text: string, values: unknown[] = []) => ctx.admin.query(text, values);
  const owner = async () => {
    const email = `${uniq('root')}@netport.test`;
    await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body;
    return (await enrollAtSignIn(ctx, challenge, email)).body.accessToken as string;
  };
  const post = (path: string, token = first, body: object = {}) => ctx.http().post(path).set(auth(token)).send(body);
  const mark = (t: TenantFixture, smsNumbers: string[] = [], token = first) => post(`/platform/tenants/${t.tenantId}/demo`, token, { reason: 'For showing NetPort', smsNumbers });
  const get = async (path: string, token = first) => (await ctx.http().get(path).set(auth(token)).expect(200)).body;
  /** Old enough to owe a full month. */
  const aged = async () => {
    const t = await setupTenant(ctx);
    await createCustomer(ctx, t, t.planId);
    await q(`update tenants set status = 'active', created_at = now() - interval '70 days', trial_ends_at = now() - interval '40 days' where id = $1`, [t.tenantId]);
    return t;
  };
  const sms = (t: TenantFixture, to: string, messageClass: 'otp' | 'lifecycle' = 'lifecycle') => ctx.app.get(SmsRouter).send({ tenantId: t.tenantId, to, message: 'Hello', messageClass });

  beforeAll(async () => {
    ctx = await createTestContext();
    first = await owner();
    second = await owner();
  });
  afterAll(() => ctx.close());

  it('leaves every total and gets no bill, but a normal ISP still does', async () => {
    const real = await aged();
    const demo = await aged();
    const before = await get('/platform/metrics');
    expect((await mark(demo).expect(200)).body).toMatchObject({ state: 'marked', tenant: { demoReason: 'For showing NetPort', demoByName: 'Root Person', mrrKes: 0 } });
    const after = await get('/platform/metrics');
    expect(after.tenantsTotal).toBe(before.tenantsTotal - 1);
    expect(after.endCustomersTotal).toBe(before.endCustomersTotal - 1);

    const run = await ctx.app.get(SaasInvoicingService).generateMonthly({ automatic: true });
    expect(run.skipped).toContainEqual(expect.objectContaining({ tenantId: demo.tenantId, reason: 'Demo ISP: never billed' }));
    expect(run.skipped.find((s) => s.tenantId === real.tenantId)?.reason ?? '').not.toMatch(/Demo/);
    await post('/platform/invoices', first, { tenantId: demo.tenantId, amountKes: 500 }).expect(409);
    const board = await ctx.app.get(BusinessDashboardService).overview();
    expect(board.usage.isps).toBe(after.tenantsTotal);

    expect((await ctx.http().get('/public/tenant').set('X-Tenant-Slug', demo.slug).expect(200)).body.tenant.demo).toBe(true);
    expect((await ctx.http().get('/public/tenant').set('X-Tenant-Slug', real.slug).expect(200)).body.tenant.demo).toBe(false);
  });

  it('sends SMS only to the approved phones, sign-in codes too', async () => {
    const t = await setupTenant(ctx);
    const friend = nextPhone();
    const stranger = nextPhone();
    await mark(t, [friend]).expect(200);
    expect(await sms(t, stranger)).toMatchObject({ sent: false, reason: 'demo' });
    expect(await sms(t, stranger, 'otp')).toMatchObject({ sent: false, reason: 'demo' });
    expect((await sms(t, friend)).reason).not.toBe('demo');
    expect((await sms(await setupTenant(ctx), stranger)).reason).not.toBe('demo');
    await ctx.http().put(`/platform/tenants/${t.tenantId}/demo/numbers`).set(auth(first)).send({ smsNumbers: [stranger] }).expect(200);
    expect((await sms(t, friend)).reason).toBe('demo');
    expect((await sms(t, stranger)).reason).not.toBe('demo');
  });

  it('needs a second owner when real money came in, and no unpaid bill', async () => {
    const t = await setupTenant(ctx);
    const c = await createCustomer(ctx, t, t.planId);
    await q(`insert into payments (tenant_id, customer_id, amount, status, provider, method, paid_at) values ($1, $2, 1500, 'success', 'mpesa', 'mpesa_stk', now() - interval '89 days')`, [t.tenantId, c.id]);
    expect((await mark(t).expect(200)).body).toMatchObject({ state: 'waiting', tenant: { demoSince: null, demoRequest: { byName: 'Root Person' } } });
    await post(`/platform/tenants/${t.tenantId}/demo/approve`).expect(403);
    await q(`insert into platform_invoices (tenant_id, number, amount_kes, status, due_at) values ($1, $2, 900, 'open', now())`, [t.tenantId, uniq('T')]);
    await post(`/platform/tenants/${t.tenantId}/demo/approve`, second).expect(409);
    await q(`update platform_invoices set status = 'void' where tenant_id = $1`, [t.tenantId]);
    expect((await post(`/platform/tenants/${t.tenantId}/demo/approve`, second).expect(200)).body).toMatchObject({ demoRequest: null, demoByName: 'Root Person, approved by Root Person' });
    await mark(t).expect(409);
    // Older payments do not count.
    const old = await setupTenant(ctx);
    const oc = await createCustomer(ctx, old, old.planId);
    await q(`insert into payments (tenant_id, customer_id, amount, status, provider, method, paid_at) values ($1, $2, 1500, 'success', 'mpesa', 'mpesa_stk', now() - interval '91 days')`, [old.tenantId, oc.id]);
    expect((await mark(old).expect(200)).body.state).toBe('marked');
  });

  it('only owners of NetPort can do it', async () => {
    const t = await setupTenant(ctx);
    await mark(t, [], t.ownerToken).expect(403);
    await post(`/platform/tenants/${t.tenantId}/demo`, first, { reason: '', smsNumbers: [] }).expect(400);
    await q(`update platform_users set role = 'finance' where id = (select principal_id from sessions s where principal_type = 'platform_owner' order by created_at desc limit 1)`);
    await mark(t, [], second).expect(403);
  });

  it('is billed again only from the day it stops being a demo', async () => {
    const t = await aged();
    await mark(t).expect(200);
    await post(`/platform/tenants/${t.tenantId}/demo/end`).expect(200);
    await q(`update tenants set billed_through = null where id = $1`, [t.tenantId]);
    const svc = ctx.app.get(SaasInvoicingService);
    const now = await svc.generateMonthly({ automatic: true });
    expect([...now.created, ...now.skipped].find((x) => x.tenantId === t.tenantId)).toMatchObject({ reason: expect.stringMatching(/Already/) });
    const later = await svc.generateMonthly({ automatic: true, now: new Date(Date.now() + 31 * DAY) });
    expect(later.skipped.find((x) => x.tenantId === t.tenantId)?.reason ?? '').not.toMatch(/Demo/);
  });
});
