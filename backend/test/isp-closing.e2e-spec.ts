import { hashPassword } from '../src/auth/passwords';
import { IspClosingService } from '../src/platform/isp-closing.service';
import { PlatformLifecycleService } from '../src/platform/platform-lifecycle.service';
import { auth, createCustomer, createTestContext, inviteStaff, nextTotp, PASSWORD, setupTenant, stepUp, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(180_000);
const DAY = 86_400_000;

/** The owner closes the account: Terms, section 13. */
describe('Closing an ISP account (e2e)', () => {
  let ctx: TestContext;
  let root: string;
  const q = async (text: string, v: unknown[] = []) => (await ctx.admin.query(text, v)).rows as Record<string, any>[];
  const tenant = async (t: TenantFixture) => (await q('select * from tenants where id = $1', [t.tenantId]))[0];
  const tick = (now: Date) => ctx.app.get(PlatformLifecycleService).runLifecycleTick(now);
  const view = async (t: TenantFixture) => (await ctx.http().get('/saas-billing/closing').set(auth(t.ownerToken)).expect(200)).body;
  const ask = (t: TenantFixture, reason?: string) => ctx.http().post('/saas-billing/closing').set(auth(t.ownerToken)).send(reason ? { reason } : {});
  const mails = (to: string, subject: RegExp) => ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === to && subject.test(String(j.data.subject)));
  /** Joined ten months ago and pays monthly: no trial left. */
  const isp = async () => {
    const t = await setupTenant(ctx);
    await q(`update tenants set status = 'active', created_at = now() - interval '300 days', trial_ends_at = now() - interval '280 days', billed_through = now() where id = $1`, [t.tenantId]);
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    return t;
  };
  /** Asked, and the day has come: only this ISP's date is moved. */
  const closed = async () => {
    const t = await isp();
    await ask(t, 'Moving on').expect(201);
    await q(`update isp_closing_requests set closes_at = now() - interval '1 minute' where tenant_id = $1`, [t.tenantId]);
    await ctx.app.get(IspClosingService).closeDue();
    return t;
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    const email = `root-${Date.now()}@netport.test`;
    await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body;
    const start = (await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200)).body;
    root = (await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge, factorId: start.factorId, code: nextTotp(start.secret) }).expect(200)).body.accessToken;
  });
  afterAll(async () => ctx?.close());

  it('only the owner, and only after a fresh identity check', async () => {
    const t = await isp();
    const admin = await inviteStaff(ctx, t, 'super_admin');
    await ctx.http().get('/saas-billing/closing').set(auth(admin.token)).expect(403);
    await q(`update sessions set step_up_at = now() where principal_id = $1`, [admin.id]);
    expect((await ctx.http().post('/saas-billing/closing').set(auth(admin.token)).send({}).expect(403)).body.error).toBe('OWNER_ONLY');
    await ctx.http().post('/saas-billing/closing/cancel').set(auth(admin.token)).send({}).expect(403);
    await q(`update sessions set step_up_at = null where tenant_id = $1`, [t.tenantId]);
    expect((await ask(t).expect(403)).body.error).toBe('STEP_UP_REQUIRED');
    expect((await view(t)).request).toBeNull();
  });

  it('closes at the end of the billing month; asking changes nothing today; twice is one request', async () => {
    const t = await isp();
    const c = await createCustomer(ctx, t, t.planId);
    const token = await subscriberLogin(ctx, t, c.phone);
    const shown = await view(t);
    const both = await Promise.all([ask(t, 'Too small'), ask(t, 'Too small')]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0].body.request.id).toBe(both[1].body.request.id);
    expect(both[0].body.closesAt).toBe(shown.closesAt);
    const days = (new Date(shown.closesAt).getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThanOrEqual(31);
    expect(new Date(shown.exportUntil).getTime() - new Date(shown.closesAt).getTime()).toBe(30 * DAY);

    expect(await tenant(t)).toMatchObject({ status: 'active', closed_at: null, scheduled_purge_at: null });
    await tick(new Date());
    expect((await tenant(t)).status).toBe('active');
    await ctx.http().get('/me/statement').query({ from: new Date(Date.now() - DAY).toISOString(), to: new Date().toISOString(), format: 'csv' }).set(auth(token)).expect(200);
    expect(await q(`select 1 from access_commands where tenant_id = $1`, [t.tenantId])).toHaveLength(0);

    expect(mails(t.ownerEmail, /You asked to close/)).toHaveLength(1);
    const listed = (await ctx.http().get('/platform/closing-requests').set(auth(root)).expect(200)).body.data.find((r: { tenantId: string }) => r.tenantId === t.tenantId);
    expect(listed).toMatchObject({ status: 'waiting', reason: 'Too small' });
    await ctx.http().get('/platform/closing-requests').set(auth(t.ownerToken)).expect(403);
  });

  it('can be cancelled while it waits, and asked again', async () => {
    const t = await isp();
    await ctx.http().post('/saas-billing/closing/cancel').set(auth(t.ownerToken)).send({}).expect(409);
    await ask(t).expect(201);
    expect((await ctx.http().post('/saas-billing/closing/cancel').set(auth(t.ownerToken)).send({}).expect(201)).body.request).toBeNull();
    expect((await tenant(t)).closing_at).toBeNull();
    await ask(t).expect(201);
    const actions = (await q(`select action from audit_logs where tenant_id = $1 and action like 'isp.%' order by created_at`, [t.tenantId])).map((r) => r.action);
    expect(actions).toEqual(['isp.closing_requested', 'isp.closing_cancelled', 'isp.closing_requested']);
  });

  it('waits until the last month is counted', async () => {
    const t = await isp();
    await ask(t).expect(201);
    await q(`update isp_closing_requests set closes_at = now() - interval '1 minute' where tenant_id = $1`, [t.tenantId]);
    await q(`update tenants set billed_through = now() - interval '20 days' where id = $1`, [t.tenantId]);
    await ctx.app.get(IspClosingService).closeDue();
    expect((await tenant(t)).closed_at).toBeNull();
    await q(`update tenants set billed_through = now() where id = $1`, [t.tenantId]);
    await Promise.all([ctx.app.get(IspClosingService).closeDue(), ctx.app.get(IspClosingService).closeDue()]);
    expect((await tenant(t)).closed_at).not.toBeNull();
    expect(mails(t.ownerEmail, /is closed on NetPort/)).toHaveLength(1);
  });

  it('a closed ISP can be read and downloaded, not changed, is never erased, and no router is touched', async () => {
    const t = await isp();
    const c = await createCustomer(ctx, t, t.planId);
    const token = await subscriberLogin(ctx, t, c.phone);
    await ask(t).expect(201);
    await q(`update isp_closing_requests set closes_at = now() - interval '1 minute' where tenant_id = $1`, [t.tenantId]);
    await q(`update tenants set scheduled_purge_at = now() + interval '3 days' where id = $1`, [t.tenantId]);
    await ctx.app.get(IspClosingService).closeDue();
    expect(await tenant(t)).toMatchObject({ status: 'suspended', scheduled_purge_at: null });
    await ctx.http().get('/customers').set(auth(t.ownerToken)).expect(200);
    await ctx.http().get('/workspace/export.zip').set(auth(t.ownerToken)).expect(200);
    expect((await ctx.http().post('/customers').set(auth(t.ownerToken)).send({ fullName: 'New', phone: '254700111222' }).expect(403)).body.error).toBe('TENANT_CLOSED');
    expect((await ctx.http().get('/me/statement').set(auth(token)).expect(403)).body.error).toBe('TENANT_CLOSED');
    expect((await ctx.http().post('/saas-billing/closing/cancel').set(auth(t.ownerToken)).send({}).expect(409)).body.error).toBe('ALREADY_CLOSED');
    await tick(new Date(Date.now() + 400 * DAY));
    expect(await tenant(t)).toMatchObject({ status: 'suspended', scheduled_purge_at: null, deleted_at: null });
    expect(await q(`select 1 from access_commands where tenant_id = $1`, [t.tenantId])).toHaveLength(0);
    expect(await q(`select id from customers where id = $1`, [c.id])).toHaveLength(1);
  });

  it('paying the last bill does not open it again; NetPort can', async () => {
    const t = await closed();
    const [inv] = await q(`insert into platform_invoices (tenant_id, number, amount_kes, status, due_at) values ($1, $2, 900, 'open', now() + interval '5 days') returning id`, [t.tenantId, `NP-T-${t.slug}`]);
    await ctx.http().post(`/platform/invoices/${inv.id}/mark-paid`).set(auth(root)).send({ method: 'bank', reference: `BANK-${t.slug}` }).expect((r) => expect(r.status).toBeLessThan(300));
    expect((await q('select status from platform_invoices where id = $1', [inv.id]))[0].status).toBe('paid');
    expect((await tenant(t)).closed_at).not.toBeNull();
    expect((await ctx.http().post(`/platform/tenants/${t.tenantId}/reactivate`).set(auth(root)).send({}).expect(409)).body.error).toBe('TENANT_CLOSED');
    const [r] = await q('select id from isp_closing_requests where tenant_id = $1', [t.tenantId]);
    await ctx.http().post(`/platform/closing-requests/${r.id}/reopen`).set(auth(t.ownerToken)).send({}).expect(403);
    await ctx.http().post(`/platform/closing-requests/${r.id}/reopen`).set(auth(root)).send({ note: 'Came back' }).expect(201);
    await ctx.http().post(`/platform/closing-requests/${r.id}/reopen`).set(auth(root)).send({}).expect(409);
    expect(await tenant(t)).toMatchObject({ status: 'active', closed_at: null, closing_at: null });
    await createCustomer(ctx, t, t.planId);
  });

  it('on the free trial it closes when the trial ends, free, without a "carries on" email', async () => {
    const t = await setupTenant(ctx);
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    const ends = new Date(Date.now() + 5 * DAY);
    await q(`update tenants set status = 'trial', trial_ends_at = $2, billed_through = null where id = $1`, [t.tenantId, ends]);
    const res = (await ask(t).expect(201)).body;
    expect(res).toMatchObject({ onTrial: true, closesAt: ends.toISOString() });
    await q(`update isp_closing_requests set closes_at = now() - interval '1 minute' where tenant_id = $1`, [t.tenantId]);
    await q(`update tenants set trial_ends_at = now() - interval '1 minute' where id = $1`, [t.tenantId]);
    await tick(new Date());
    expect((await tenant(t)).closed_at).not.toBeNull();
    expect(mails(t.ownerEmail, /carries on/)).toHaveLength(0);
    expect(await q('select 1 from platform_invoices where tenant_id = $1', [t.tenantId])).toHaveLength(0);
  });
});
