import { hashPassword } from '../src/auth/passwords';
import { HubClient } from '../src/network/hub.client';
import { RouterOnboardingService } from '../src/network/router-onboarding.service';
import { PlatformReceivingService } from '../src/platform/platform-receiving.service';
import { SaasInvoicingService } from '../src/platform/saas-invoicing.service';
import { SaasOpsService } from '../src/platform/saas-ops.service';
import { WhatsNewService } from '../src/whats-new/whats-new.service';
import { auth, createCustomer, createTestContext, inviteStaff, nextTotp, PASSWORD, setupTenant, stepUp, subscriberLogin, totpSecrets, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };

/** MASTER_PLAN S10: plan limits, month-end invoices, health, support access, status pages, survival list. */
describe('SaaS operations (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let root: { token: string; email: string };

  const platform = () => auth(root.token);
  const setPlan = (t: TenantFixture, tier: string, sql = '') =>
    ctx.admin.query(`update tenants set status = 'active', plan_tier = $2, trial_ends_at = null ${sql} where id = $1`, [t.tenantId, tier]);
  const emails = (subject: RegExp) => ctx.queue.jobs.filter((j) => j.name === 'email' && subject.test(String(j.data.subject)));

  const billEmails = (number: string) => ctx.queue.jobs.filter((j) => j.name === 'email' && String(j.data.text).includes(number));

  async function platformOwner() {
    const email = `root-${Date.now()}@netport.test`;
    await ctx.admin.query(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const res = await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200);
    const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge: res.body.challenge }).expect(200);
    const done = await ctx
      .http()
      .post('/auth/login/enroll/totp/confirm')
      .send({ challenge: res.body.challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) })
      .expect(200);
    totpSecrets.set(email, start.body.secret);
    return { token: done.body.accessToken as string, email };
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    await ctx.app.get(PlatformReceivingService).ensureRow(); // makes the settings row if no earlier test did
    await ctx.admin.query(`update platform_receiving_settings set invoice_review = true`);
    // Small limit so the tests reach it quickly, whatever the catalogue says.
    await ctx.admin.query(`update platform_plans set router_limit = 1 where id = 'starter'`);
    // Prices come with every feature; a limited plan is still possible, and must be respected.
    await ctx.admin.query(`update platform_plans set feature_keys = ARRAY['hotspot'] where id = 'growth'`);
    root = await platformOwner();
  });
  afterAll(async () => {
    await ctx.admin.query(`update platform_receiving_settings set invoice_review = false`);
    await ctx.admin.query(`update platform_plans set router_limit = null where id = 'starter'`);
    await ctx.close();
  });

  describe('plan limits', () => {
    it('stops adding at the limit, never touches payments, and an exception lifts it', async () => {
      await setPlan(a, 'starter');
      const router = (t: TenantFixture) => ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: 'Router', role: 'pppoe', mode: 'radius' });
      await router(a).expect(201);
      expect((await router(a).expect(403)).body.error).toBe('PLAN_LIMIT_REACHED');
      const c = await createCustomer(ctx, a, a.planId);
      await ctx.http().post(`/customers/${c.id}/credit`).set(auth(a.ownerToken)).send({ amount: a.planPrice, note: 'cash' }).expect(201);

      const ent = await ctx.http().get('/entitlements').set(auth(a.ownerToken)).expect(200);
      expect(ent.body.limits.find((l: { key: string }) => l.key === 'routers')).toMatchObject({ used: 1, limit: 1, state: 'blocked' });

      const put = (overrides: unknown) => ctx.http().put(`/platform/tenants/${a.tenantId}/entitlements`).set(platform()).send({ overrides });
      await put({ limits: { routers: 2 }, features: { ai_agent: true } }).expect(200);
      await router(a).expect(201);
      expect((await put({ limits: { spaceships: 2 } })).status).toBeGreaterThanOrEqual(400);
      const audit = await ctx.admin.query(`select 1 from audit_logs where action = 'tenant.entitlements' and target_id = $1`, [a.tenantId]);
      expect(audit.rowCount).toBe(1);
    });

    it('refuses a feature the plan lacks and allows it on a higher plan', async () => {
      const on = (t: TenantFixture) => ctx.http().patch('/assistant/settings').set(auth(t.ownerToken)).send({ enabled: true });
      await setPlan(b, 'growth');
      expect((await on(b).expect(403)).body.error).toBe('FEATURE_NOT_IN_PLAN');
      await setPlan(b, 'starter');
      await on(b).expect(200);
    });
  });

  describe('monthly bills', () => {
    const now = new Date('2026-12-05T06:00:00Z'); // both joined on the 1st: the month is 31 Oct 21:00Z → 30 Nov 21:00Z
    const NOV = '2026-11-01 to 2026-11-30';
    const invoices = async (t: TenantFixture) => (await ctx.admin.query(`select * from platform_invoices where tenant_id = $1 order by number`, [t.tenantId])).rows;
    const flat = (joined: string) => `, billing_model_override = 'flat_monthly', billing_rate_kes_override = 3000, created_at = '${joined}', billed_through = null`;

    it('drafts once per ISP, hides drafts from the ISP, and sends on approval', async () => {
      await setPlan(a, 'starter', flat('2025-12-31T21:00:00Z'));
      await setPlan(b, 'starter', flat('2026-10-31T21:00:00Z'));
      const svc = ctx.app.get(SaasInvoicingService);
      await Promise.all([svc.generateMonthly({ automatic: true, now }), svc.generateMonthly({ automatic: true, now })]);
      const [ia] = await invoices(a);
      const [ib] = await invoices(b);
      expect(await invoices(a)).toHaveLength(1);
      expect(ia).toMatchObject({ status: 'draft', amount_kes: 3000, billing_basis: expect.objectContaining({ periodLabel: NOV }) });
      expect(ia.period_start.toISOString()).toBe('2026-10-31T21:00:00.000Z');
      expect(ib.amount_kes).toBe(3000);
      expect(ia.number).toMatch(/^NP-2026-\d{5}$/);
      expect(ia.number).not.toBe(ib.number);
      expect(emails(/to review/).length).toBeGreaterThan(0);
      expect(billEmails(ia.number)).toHaveLength(0);

      const isp = async () => JSON.stringify((await ctx.http().get('/saas-billing').set(auth(a.ownerToken)).expect(200)).body);
      expect(await isp()).not.toContain(ia.number);

      await ctx.http().patch(`/platform/invoices/${ia.id}`).set(platform()).send({ amountKes: 2800, notes: 'Goodwill' }).expect(200);
      const approve = () => ctx.http().post('/platform/billing/approve').set(platform()).send({ ids: [ia.id] });
      await approve().expect(201);
      expect((await invoices(a))[0]).toMatchObject({ status: 'open', amount_kes: 2800 });
      expect(billEmails(ia.number)).toHaveLength(1);
      expect(await isp()).toContain(ia.number);
      expect((await approve().expect(409)).body.error).toBe('INVOICE_NOT_DRAFT');
      await ctx.http().patch(`/platform/invoices/${ia.id}`).set(platform()).send({ amountKes: 1 }).expect(409);
    });

    it('bills home customers and hotspot sales separately, on the catalogue price', async () => {
      const t = await setupTenant(ctx);
      const q = (text: string, v: unknown[] = []) => ctx.admin.query(text, v);
      await setPlan(t, 'starter', `, created_at = '2025-12-31T21:00:00Z'`);
      const plan = async (kind: string) => (await q(`insert into plans (tenant_id, name, kind, speed_mbps, price) values ($1, $2, $2, 5, 50) returning id`, [t.tenantId, kind])).rows[0].id as string;
      const [home, spot] = [await plan('pppoe'), await plan('hotspot')];
      const add = (planId: string, n: number, tag: string) =>
        q(
          `with c as (insert into customers (tenant_id, account_number, full_name, phone) select $1, $3 || g, 'C ' || g, '2547' || $4 || lpad(g::text, 6, '0') from generate_series(1, $5::int) g returning id)
           insert into subscriptions (tenant_id, customer_id, plan_id, status, started_at, expires_at) select $1, id, $2, 'active', '2026-11-05', '2026-12-04' from c`,
          [t.tenantId, planId, tag, tag === 'H' ? '10' : '20', n],
        );
      await add(home, 60, 'H');
      await add(spot, 5, 'S');
      const pay = (planId: string, provider: string, method: string, kes: number) =>
        q(
          `insert into payments (tenant_id, customer_id, provider, method, status, amount, paid_at)
           select $1, customer_id, $3, $4, 'success', $5, '2026-11-10' from subscriptions where tenant_id = $1 and plan_id = $2 limit 1`,
          [t.tenantId, planId, provider, method, kes],
        );
      await pay(spot, 'mpesa', 'stk', 20_000);
      await pay(spot, 'manual', 'manual', 9_000); // cash typed in by staff: not billed
      await pay(home, 'mpesa', 'c2b', 50_000); // home customers are billed per head
      const run = await ctx.app.get(SaasInvoicingService).generateMonthly({ automatic: false, now });
      const inv = run.created.find((i) => i.tenantId === t.tenantId);
      expect(inv?.billingBasis).toMatchObject({ homeSubscribers: 60, hotspotKes: 20_000, minimumKes: 500 });
      expect(inv?.amountKes).toBe(60 * 25 + 600);
      const mine = await ctx.http().get('/saas-billing').set(auth(t.ownerToken)).expect(200);
      expect(mine.body.tenant).toMatchObject({ billingModel: 'active_plus_hotspot', billingMinimumKes: 500 });
    });

    it('does not bring back a voided invoice by itself, and never bills a month on trial', async () => {
      const svc = ctx.app.get(SaasInvoicingService);
      await ctx.admin.query(`update platform_invoices set status = 'void' where tenant_id = $1`, [b.tenantId]);
      await svc.generateMonthly({ automatic: true, now });
      expect(await invoices(b)).toHaveLength(1);
      await ctx.admin.query(`update tenants set trial_ends_at = '2026-12-02' where id = $1`, [b.tenantId]);
      const run = await svc.generateMonthly({ automatic: false, now });
      expect(run.skipped.find((s) => s.tenantId === b.tenantId)?.reason).toMatch(/First bill on 2 January 2027/);
      await ctx.admin.query(`update tenants set trial_ends_at = null where id = $1`, [b.tenantId]);
      await svc.generateMonthly({ automatic: false, now });
      expect(await invoices(b)).toHaveLength(2);
    });
  });

  describe('usage and health', () => {
    it('keeps one row a day, scores every ISP and alerts once', async () => {
      const ops = ctx.app.get(SaasOpsService);
      await ops.runHourly();
      await ops.snapshot();
      const { rows } = await ctx.admin.query(`select * from tenant_usage_daily where tenant_id = $1`, [a.tenantId]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ customers: 1, active_subscribers: 1, routers: 2 });

      await ctx.admin.query(`update staff_users set last_seen_at = now() - interval '20 days', last_login_at = now() - interval '20 days' where tenant_id = $1`, [b.tenantId]);
      const alerts = () => ctx.queue.jobs.filter((j) => String(j.opts?.jobId).startsWith('churn:') && String(j.data.text).includes(b.tenantId)).length;
      await ops.scoreAll(); // turns red
      expect(alerts()).toBe(0);
      await ops.scoreAll(); // still red: tell us
      const told = alerts();
      expect(told).toBeGreaterThan(0);
      await ops.scoreAll();
      expect(alerts()).toBe(told);

      const list = await ctx.http().get('/platform/health').set(platform()).expect(200);
      const row = list.body.data.find((h: { tenantId: string }) => h.tenantId === b.tenantId);
      expect(row).toMatchObject({ level: 'red', reasons: expect.arrayContaining([expect.objectContaining({ key: 'logins', level: 'red' })]) });
      const usage = await ctx.http().get(`/platform/tenants/${a.tenantId}/usage`).set(platform()).expect(200);
      expect(usage.body).toMatchObject({ entitlements: expect.any(Object), days: [expect.objectContaining({ customers: 1 })] });
      await ctx.http().get('/platform/health').set(auth(a.ownerToken)).expect(403);
    });
  });

  describe('support access', () => {
    const enter = async (grantId: string) => {
      await stepUp(ctx, root.token, root.email);
      return ctx.http().post(`/platform/support-access/${grantId}/session`).set(platform());
    };

    it('needs the owner, shows everything in their log, and ends at once', async () => {
      const cs = await inviteStaff(ctx, a, 'customer_service');
      const asked = await ctx.http().post('/platform/support-access').set(platform()).send({ tenantId: a.tenantId, reason: 'Payments look stuck since morning', level: 'view' }).expect(201);
      const id = asked.body.id as string;
      expect((await enter(id)).status).toBe(409); // not approved yet
      const approve = (token: string) => ctx.http().post(`/support-access/${id}/approve`).set(auth(token)).send({ hours: 1, level: 'view' });
      await approve(cs.token).expect(403);
      await approve(b.ownerToken).expect(409); // another ISP's owner
      await stepUp(ctx, a.ownerToken, a.ownerEmail);
      await approve(a.ownerToken).expect(201);

      const s = (await enter(id)).body;
      expect(s).toMatchObject({ role: 'staff', tenant: { id: a.tenantId }, support: { level: 'view' } });
      const sup = auth(s.accessToken);
      const list = await ctx.http().get('/customers').set(sup).expect(200);
      expect(list.body.data).toHaveLength(1);
      const cid = list.body.data[0].id as string;
      await ctx.http().get(`/customers/${cid}`).set(sup).expect(200);
      expect((await ctx.http().get('/auth/me').set(sup).expect(200)).body.support.grantId).toBe(id);
      const blocked = [
        ['post', `/customers/${cid}/credit`],
        ['post', '/plans'],
        ['patch', '/tenant/config'],
        ['post', '/support-access'],
        ['delete', `/customers/${cid}`],
        ['get', '/payments/export.csv'],
      ] as const;
      for (const [m, p] of blocked) {
        const r = await ctx.http()[m](p).set(sup).send({ amount: 100, note: 'x' });
        expect({ p, status: r.status, error: r.body.error }).toEqual({ p, status: 403, error: 'SUPPORT_NOT_ALLOWED' });
      }

      expect((await ctx.http().get('/support-access/active').set(auth(cs.token)).expect(200)).body.active.id).toBe(id);
      await ctx.http().post(`/support-access/${id}/end`).set(auth(a.ownerToken)).expect(201);
      await ctx.http().get('/customers').set(sup).expect(401);

      const { rows } = await ctx.admin.query(`select action, actor_type, actor_name, target_id from audit_logs where tenant_id = $1 and action like 'support_access.%'`, [a.tenantId]);
      expect(rows.map((r) => r.action)).toEqual(
        expect.arrayContaining(['support_access.request', 'support_access.approve', 'support_access.enter', 'support_access.view', 'support_access.end']),
      );
      expect(rows.find((r) => r.action === 'support_access.view' && r.target_id === cid)).toMatchObject({ actor_type: 'platform_owner', actor_name: 'Root Person (NetPort support)' });
    });

    it('"fix" allows listed repairs; expiry and leaving close the door', async () => {
      await stepUp(ctx, a.ownerToken, a.ownerEmail);
      const g = await ctx.http().post('/support-access').set(auth(a.ownerToken)).send({ hours: 2, level: 'fix' }).expect(201);
      const { rows: [nas] } = await ctx.admin.query(`select id from nas_devices where tenant_id = $1 limit 1`, [a.tenantId]);
      const { rows: [cust] } = await ctx.admin.query(`select id from customers where tenant_id = $1 limit 1`, [a.tenantId]);
      const sa = await ctx
        .http()
        .post('/network/service-accounts')
        .set(auth(a.ownerToken))
        .send({ customerId: cust.id, nasId: nas.id, type: 'pppoe', username: 'grace-jane', password: 'S3cret-pw' })
        .expect(201);
      const first = auth((await enter(g.body.id)).body.accessToken);
      for (const verb of ['suspend', 'restore']) {
        const r = await ctx.http().post(`/network/service-accounts/${sa.body.id}/${verb}`).set(first);
        expect({ verb, ok: r.status < 300, body: r.body.error }).toEqual({ verb, ok: true, body: undefined });
      }
      await ctx.http().post('/support-access/session/leave').set(first).expect(200);
      await ctx.http().get('/customers').set(first).expect(401);
      const second = auth((await enter(g.body.id)).body.accessToken);
      await ctx.http().get('/customers').set(second).expect(200);
      await ctx.admin.query(`update support_access_grants set expires_at = now() - interval '1 second' where id = $1`, [g.body.id]);
      expect((await ctx.http().get('/customers').set(second).expect(401)).body.error).toBe('SUPPORT_ACCESS_ENDED');
    });

    it('incident access works without approval but tells the ISP', async () => {
      await stepUp(ctx, root.token, root.email);
      const g = await ctx.http().post('/platform/support-access/incident').set(platform()).send({ tenantId: b.tenantId, reason: 'All logins failing, owner unreachable', level: 'view' }).expect(201);
      expect(new Date(g.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(2 * 3_600_000);
      expect(emails(/opened your console for an incident/).at(-1)!.data.to).toBe(b.ownerEmail);
      const list = await ctx.http().get('/support-access').set(auth(b.ownerToken)).expect(200);
      expect(list.body.data[0]).toMatchObject({ kind: 'incident', status: 'active' });
    });
  });

  describe('status pages', () => {
    it('the ISP page is off until switched on and never leaks internals', async () => {
      const page = () => ctx.http().get('/public/status').set('X-Tenant-Slug', a.slug);
      await page().expect(404);
      await ctx.http().put('/status-page/settings').set(auth(a.ownerToken)).send({ enabled: true, historyDays: 30 }).expect(200);
      expect((await page().expect(200)).body).toMatchObject({ state: 'ok', open: [], history: [] });

      const site = await ctx.http().post('/network/sites').set(auth(a.ownerToken)).send({ name: 'Kasarani', kind: 'tower' }).expect(201);
      const inc = await ctx.http().post('/incidents').set(auth(a.ownerToken)).send({ title: 'INTERNAL core-sw-3 psu dead', siteId: site.body.id, customerImpact: true }).expect(201);
      const open = (await page().expect(200)).body;
      expect(open).toMatchObject({ state: 'problem', sites: [{ name: 'Kasarani', state: 'problem' }], open: [{ place: 'Kasarani', resolved: false }] });
      expect(JSON.stringify(open)).not.toMatch(/INTERNAL|psu/);
      await ctx.http().patch(`/incidents/${inc.body.id}`).set(auth(a.ownerToken)).send({ status: 'resolved', rootCause: 'SECRET cause' }).expect(200);
      const after = (await page().expect(200)).body;
      expect(after).toMatchObject({ state: 'ok', open: [], history: [{ place: 'Kasarani', resolved: true }] });
      expect(JSON.stringify(after)).not.toContain('SECRET');
      await ctx.http().get('/public/status').set('X-Tenant-Slug', b.slug).expect(404);
    });

    it('NetPort posts notices on its own page', async () => {
      const page = async () => (await ctx.http().get('/public/status/platform').expect(200)).body;
      expect((await page()).state).toBe('ok');
      const p = await ctx.http().post('/platform/status-posts').set(platform()).send({ title: 'M-Pesa prompts are slow', body: 'We are on it.', severity: 'minor', components: ['payments'] }).expect(201);
      const s = await page();
      expect(s.state).toBe('minor');
      expect(s.components.find((c: { key: string }) => c.key === 'payments').state).toBe('minor');
      await ctx.http().patch(`/platform/status-posts/${p.body.id}`).set(platform()).send({ resolved: true, resolution: 'Back to normal' }).expect(200);
      expect(await page()).toMatchObject({ state: 'ok', open: [], history: [{ id: p.body.id }] });
      await ctx.http().post('/platform/status-posts').set(auth(a.ownerToken)).send({}).expect(403);
    });
  });

  describe("what's new", () => {
    it('marks notes new until read, and emails only who asked, once', async () => {
      await ctx.admin.query(`update staff_users set created_at = '2026-01-01' where email = $1`, [a.ownerEmail]);
      const get = async () => (await ctx.http().get('/whats-new').set(auth(a.ownerToken)).expect(200)).body;
      const first = await get();
      expect(first.notes.length).toBeGreaterThan(0);
      expect(first.unread).toBe(first.notes.length);
      await ctx.http().post('/whats-new/seen').set(auth(a.ownerToken)).expect(200);
      const isOut = (n: { date: string }) => Date.parse(n.date) <= Date.now();
      expect((await get()).notes.filter((n: { isNew: boolean; date: string }) => n.isNew && isOut(n))).toEqual([]);

      const news = ctx.app.get(WhatsNewService);
      // Other test files share this database and may have switched it on for their ISPs.
      await ctx.admin.query('update tenant_settings set whats_new_digest = false where tenant_id <> $1', [a.tenantId]);
      await ctx.http().put('/whats-new/digest').set(auth(a.ownerToken)).send({ enabled: true }).expect(200);
      expect(await news.sendDigests(new Date('2027-01-10T09:00:00Z'))).toBe(0);
      expect(await news.sendDigests(new Date('2027-01-01T05:00:00Z'))).toBe(0); // 08:00 in Nairobi
      expect(await news.sendDigests(new Date('2027-01-01T06:30:00Z'))).toBe(1);
      expect(await news.sendDigests(new Date('2027-01-01T07:30:00Z'))).toBe(0);
    });
  });

  describe('hub outages', () => {
    it('gives a router its own paid-up customers, and nobody else', async () => {
      const { rows: [acct] } = await ctx.admin.query(`select nas_id, customer_id from service_accounts where username = 'grace-jane'`);
      await ctx.http().get('/r/agent/grace.rsc').expect(401);
      await ctx.http().get('/r/agent/grace.rsc').set('Authorization', `Bearer ${'x'.repeat(32)}`).expect(401);
      const issued = await ctx.http().post(`/network/routers/${acct.nas_id}/onboarding-token`).set(auth(a.ownerToken)).expect(201);
      const token = /\/r\/([^.]+)\.rsc/.exec(issued.body.command)![1];
      const script = await ctx.http().get(`/r/${token}.rsc`).expect(200);
      const agent = /grace\.rsc[\s\S]{0,60}Authorization: Bearer ([A-Za-z0-9_-]+)/.exec(script.text)![1];
      const grace = async () => (await ctx.http().get('/r/agent/grace.rsc').set('Authorization', `Bearer ${agent}`).expect(200)).text;

      expect(await grace()).toMatch(/\/ppp secret add name="grace-jane" password="S3cret-pw" profile="np-grace 10M\/10M"/);
      const st = await ctx.http().get(`/network/routers/${acct.nas_id}/onboarding`).set(auth(a.ownerToken)).expect(200);
      expect(st.body.survival).toMatchObject({ customers: 1 });
      await ctx.admin.query(`update subscriptions set expires_at = now() - interval '1 minute' where customer_id = $1`, [acct.customer_id]);
      expect(await grace()).not.toContain('grace-jane');
    });

    it('books accounting a hub sends late at the time it happened', async () => {
      const { rows: [r] } = await ctx.admin.query(`select n.tunnel_ip from service_accounts s join nas_devices n on n.id = s.nas_id where s.username = 'grace-jane'`);
      const at = new Date(Date.now() - 3 * 3_600_000);
      const stop = (id: string, time: string) =>
        ctx
          .http()
          .post('/radius/accounting')
          .set(HUB)
          .set('X-NetPort-Event-Time', time)
          .send({ 'User-Name': 'grace-jane', 'NAS-IP-Address': r.tunnel_ip, 'Acct-Session-Id': id, 'Acct-Status-Type': 'Stop', 'Acct-Session-Time': 600 })
          .expect(204);
      const row = async (id: string) => (await ctx.admin.query(`select started_at, stopped_at from radius_sessions where acct_session_id = $1`, [id])).rows[0];
      await stop('late-1', at.toISOString());
      expect((await row('late-1')).stopped_at.toISOString()).toBe(at.toISOString());
      expect((await row('late-1')).started_at.toISOString()).toBe(new Date(at.getTime() - 600_000).toISOString());
      await stop('bad-clock', '2001-01-01T00:00:00Z');
      expect(Date.now() - (await row('bad-clock')).stopped_at.getTime()).toBeLessThan(60_000);
    });

    it('pushes every router key again and clears the warning', async () => {
      const hub = ctx.app.get(HubClient);
      const key = 'B'.repeat(43) + '=';
      const { rows: [n] } = await ctx.admin.query(
        `update nas_devices set wg_public_key = $2, last_error = 'Hub did not accept the tunnel yet; retrying' where id = (select id from nas_devices where tenant_id = $1 limit 1) returning id`,
        [a.tenantId, key],
      );
      Object.defineProperty(hub, 'enabled', { value: true, configurable: true });
      const sync = jest.spyOn(hub, 'syncPeers').mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      const err = async () => (await ctx.admin.query(`select last_error from nas_devices where id = $1`, [n.id])).rows[0].last_error;
      const svc = ctx.app.get(RouterOnboardingService);
      await svc.syncHubs();
      expect(await err()).toMatch(/retrying/);
      await svc.syncHubs();
      expect(await err()).toBeNull();
      expect(sync.mock.calls[0][0]).toEqual(expect.arrayContaining([expect.objectContaining({ publicKey: key })]));
      Object.defineProperty(hub, 'enabled', { value: false, configurable: true });
    });
  });

  it('the subscriber app has no access to any of this', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const token = await subscriberLogin(ctx, a, c.phone);
    for (const p of ['/entitlements', '/support-access/active', '/whats-new', '/status-page/settings']) await ctx.http().get(p).set(auth(token)).expect(403);
  });
});
