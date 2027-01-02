import { hashPassword } from '../src/auth/passwords';
import { AssistantService } from '../src/assistant/assistant.service';
import { env } from '../src/config/env';
import { MONEY_TABLES, RetentionService, RULE_TABLES } from '../src/platform/retention.service';
import { PlatformLifecycleService } from '../src/platform/platform-lifecycle.service';
import { RecycleService } from '../src/workspace/recycle.service';
import { auth, createCustomer, createTestContext, inviteStaff, nextTotp, PASSWORD, setupTenant, type TenantFixture, type TestContext } from './helpers';

describe('How long records are kept, legal holds, policies and setup (e2e)', () => {
  let ctx: TestContext;
  let root: string;
  let t: TenantFixture;
  let other: TenantFixture;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q = async (text: string, values: unknown[] = []): Promise<any[]> => (await ctx.admin.query(text, values)).rows;
  const n = async (text: string, values: unknown[] = []) => Number((await q(text, values))[0].count);
  const fresh = () => q(`update sessions set step_up_at = now() where principal_type = 'platform_owner'`);
  const rule = (key: string, enabled: boolean) => ctx.http().put('/platform/records/rules').set(auth(root)).send({ key, enabled });
  const retention = () => ctx.app.get(RetentionService);
  const hold = (customerId: string, by = t) => ctx.http().post(`/customers/${customerId}/legal-hold`).set(auth(by.ownerToken)).send({ reason: 'Court case 12 of 2027' });

  beforeAll(async () => {
    ctx = await createTestContext();
    const email = `root-${Date.now()}@netport.test`;
    await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body;
    const start = (await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200)).body;
    root = (await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge, factorId: start.factorId, code: nextTotp(start.secret) }).expect(200)).body.accessToken;
    t = await setupTenant(ctx);
    other = await setupTenant(ctx);
  });
  afterAll(async () => ctx?.close());

  /** One old and one newer row of everything the rules are about, for this customer. */
  const oldRecords = async (customerId: string, by = t) => {
    for (const age of ['3 years 1 day', '2 years 11 months']) {
      await q(
        `insert into tickets (tenant_id, customer_id, subject, description, status, resolved_at, created_at, updated_at)
         values ($1, $2, 's', 'd', 'closed', now() - $3::interval, now() - $3::interval, now() - $3::interval)`,
        [by.tenantId, customerId, age],
      );
    }
    for (const age of ['2 years 1 day', '1 year 11 months']) {
      await q(`insert into message_delivery_logs (tenant_id, customer_id, channel, to_masked, status, body_enc, created_at) values ($1, $2, 'sms', '2547…', 'sent', 'x', now() - $3::interval)`, [by.tenantId, customerId, age]);
      await q(`insert into audit_logs (tenant_id, actor_type, actor_name, action, target_type, target_id, created_at) values ($1, 'system', 'Test', 'test.old', 'customer', $2, now() - $3::interval)`, [by.tenantId, customerId, age]);
    }
  };
  const left = async (customerId: string) => ({
    tickets: await n('select count(*) from tickets where customer_id = $1', [customerId]),
    messages: await n(`select count(*) from message_delivery_logs where channel = 'sms' and to_masked like '2547_' and customer_id = $1`, [customerId]),
    texts: await n(`select count(*) from message_delivery_logs where channel = 'sms' and to_masked like '2547_' and customer_id = $1 and body_enc is not null`, [customerId]),
    log: await n(`select count(*) from audit_logs where target_id = $1 and action = 'test.old'`, [customerId]),
  });

  it('never has a rule for money records', () => {
    expect(RULE_TABLES.filter((x) => MONEY_TABLES.includes(x))).toEqual([]);
  });

  it('removes nothing until the owner switches a rule on, and says first how much would go', async () => {
    const free = await createCustomer(ctx, t, t.planId);
    const kept = await createCustomer(ctx, other, other.planId);
    await oldRecords(free.id);
    await oldRecords(kept.id, other);
    await hold(kept.id, other).expect(200);

    await retention().run();
    // Message texts go after 90 days as before, but not for somebody on hold.
    expect(await left(free.id)).toEqual({ tickets: 2, messages: 2, texts: 0, log: 2 });
    expect(await left(kept.id)).toEqual({ tickets: 2, messages: 2, texts: 2, log: 2 });

    const rules = (await ctx.http().get('/platform/records/rules').set(auth(root)).expect(200)).body.data as { key: string; enabled: boolean; wouldRemove: number; keptByHold: number }[];
    expect(rules.map((r) => [r.key, r.enabled, r.wouldRemove, r.keptByHold])).toEqual([
      ['closed_tickets', false, 1, 1],
      ['message_records', false, 1, 1],
      ['activity_log', false, 1, 1],
    ]);

    await q(`update sessions set step_up_at = null where principal_type = 'platform_owner'`);
    expect((await rule('closed_tickets', true).expect(403)).body.error).toBe('STEP_UP_REQUIRED');
    await fresh();
    for (const key of ['closed_tickets', 'message_records', 'activity_log']) await rule(key, true).expect(200);
    await rule('payments', true).expect(400);

    expect(await retention().run()).toMatchObject({ tickets: 1, message_delivery_logs: 1, audit_logs: 1 });
    expect(await left(free.id)).toEqual({ tickets: 1, messages: 1, texts: 0, log: 1 });
    expect(await left(kept.id)).toEqual({ tickets: 2, messages: 2, texts: 2, log: 2 });

    // The hold ends: the next night treats them like everybody else.
    await ctx.http().post(`/customers/${kept.id}/legal-hold/release`).set(auth(other.ownerToken)).send({ reason: 'Case settled' }).expect(200);
    await retention().run();
    expect(await left(kept.id)).toEqual({ tickets: 1, messages: 1, texts: 0, log: 1 });
    for (const key of ['closed_tickets', 'message_records', 'activity_log']) await rule(key, false).expect(200);
  });

  it('keeps the activity log closed to everything but that one rule', async () => {
    await q(`insert into audit_logs (tenant_id, actor_type, actor_name, action, target_type, created_at) values ($1, 'system', 'Test', 'test.fixed', 'x', now() - interval '3 years'), ($1, 'system', 'Test', 'test.fixed', 'x', now())`, [t.tenantId]);
    const lines = () => n(`select count(*) from audit_logs where action = 'test.fixed'`);
    await expect(q(`delete from audit_logs where action = 'test.fixed'`)).rejects.toThrow(/cannot be deleted/);
    // Off: the function does nothing, whoever calls it.
    await q('select erase_old_activity(5000)');
    expect(await lines()).toBe(2);
    await fresh();
    await rule('activity_log', true).expect(200);
    await q('select erase_old_activity(5000)');
    expect(await lines()).toBe(1);
    // The opening closes again when the function ends, also on the same connection.
    await expect(q(`delete from audit_logs where action = 'test.fixed'`)).rejects.toThrow(/cannot be deleted/);
    await rule('activity_log', false).expect(200);
  });

  it('does not erase a deleted customer, or a finished chat, while there is a hold', async () => {
    const c = await createCustomer(ctx, t, t.planId);
    await hold(c.id).expect(200);
    await hold(c.id).expect(200);
    expect(await n('select count(*) from legal_holds where customer_id = $1', [c.id])).toBe(1);
    await q(`update customers set deleted_at = now() - interval '40 days' where id = $1`, [c.id]);
    await q(`insert into assistant_conversations (tenant_id, customer_id, channel, status, closed_at) values ($1, $2, 'app', 'closed', now() - interval '800 days')`, [t.tenantId, c.id]);
    const state = async () => [(await q('select erased_at is not null as gone from customers where id = $1', [c.id]))[0].gone, await n('select count(*) from assistant_conversations where customer_id = $1', [c.id])];
    const night = async () => {
      await ctx.app.get(RecycleService).eraseExpired();
      await ctx.app.get(AssistantService).purgeExpired();
    };
    await night();
    expect(await state()).toEqual([false, 1]);
    await ctx.http().post(`/customers/${c.id}/legal-hold/release`).set(auth(t.ownerToken)).send({ reason: 'Case settled' }).expect(200);
    await night();
    expect(await state()).toEqual([true, 0]);
    expect((await hold(c.id).expect(409)).body.error).toBe('ALREADY_ERASED');
  });

  it('does not erase an ISP while NetPort, or the ISP for one customer, holds its records', async () => {
    const was = env.TENANT_ERASURE_ENABLED;
    env.TENANT_ERASURE_ENABLED = true;
    try {
      const gone = await setupTenant(ctx);
      const c = await createCustomer(ctx, gone, gone.planId);
      await hold(c.id, gone).expect(200);
      await ctx.http().post('/platform/records/holds').set(auth(root)).send({ tenantId: gone.tenantId, reason: 'Claim by a supplier' }).expect(200);
      await q(`update tenants set deleted_at = now() - interval '31 days', status = 'cancelled', scheduled_purge_at = now() - interval '1 day' where id = $1`, [gone.tenantId]);
      const erase = () => ctx.app.get(PlatformLifecycleService).purgeDueTenants();
      const there = () => n('select count(*) from tenants where id = $1', [gone.tenantId]);

      await erase();
      expect(await there()).toBe(1);
      const { isps, customerHolds } = (await ctx.http().get('/platform/records/holds').set(auth(root)).expect(200)).body;
      const mine = isps.find((h: { tenantId: string }) => h.tenantId === gone.tenantId);
      expect(customerHolds).toContainEqual({ tenantId: gone.tenantId, tenantName: mine.tenantName, customers: 1 });
      await fresh();
      await ctx.http().post(`/platform/records/holds/${mine.id}/release`).set(auth(root)).send({ reason: 'Claim paid' }).expect(200);
      expect((await ctx.http().post(`/platform/records/holds/${mine.id}/release`).set(auth(root)).send({ reason: 'Claim paid' }).expect(409)).body.error).toBe('NOT_HELD');
      await erase();
      expect(await there()).toBe(1);
      await q('update legal_holds set released_at = now() where customer_id = $1', [c.id]);
      await erase();
      expect(await there()).toBe(0);
    } finally {
      env.TENANT_ERASURE_ENABLED = was;
    }
  });

  it('keeps holds apart: other ISPs, staff without the permission, and NetPort-only routes', async () => {
    const c = await createCustomer(ctx, t, t.planId);
    await hold(c.id, other).expect(404);
    const agent = await inviteStaff(ctx, t, 'customer_service');
    for (const path of ['legal-hold', 'legal-hold/release']) await ctx.http().post(`/customers/${c.id}/${path}`).set(auth(agent.token)).send({ reason: 'Trying it' }).expect(403);
    await hold(c.id).expect(200);
    expect((await ctx.http().get(`/customers/${c.id}/legal-hold`).set(auth(other.ownerToken)).expect(200)).body.hold).toBeNull();
    expect((await ctx.http().post(`/customers/${c.id}/legal-hold/release`).set(auth(other.ownerToken)).send({ reason: 'Not mine' }).expect(409)).body.error).toBe('NOT_HELD');
    expect((await ctx.http().get(`/customers/${c.id}/legal-hold`).set(auth(t.ownerToken)).expect(200)).body.hold).toMatchObject({ reason: 'Court case 12 of 2027' });
    for (const path of ['rules', 'holds', 'notices']) await ctx.http().get(`/platform/records/${path}`).set(auth(t.ownerToken)).expect(403);
    await expect(q(`insert into legal_holds (tenant_id, customer_id, reason, placed_by_name) values ($1, $2, 'mixed up', 'x')`, [other.tenantId, c.id])).rejects.toThrow(/does not belong/);
  });

  it('tells every ISP owner once before new NetPort wording applies, with enough notice', async () => {
    const send = (document: string, days: number) =>
      ctx.http().post('/platform/records/notices').set(auth(root)).send({ document, appliesOn: new Date(Date.now() + days * 86_400_000 + 3 * 3_600_000).toISOString().slice(0, 10), summary: 'We add a refund page that explains when money is returned.' });
    await fresh();
    expect((await send('terms', 29).expect(400)).body.error).toBe('NOTICE_TOO_SHORT');
    expect((await send('privacy', 13).expect(400)).body.error).toBe('NOTICE_TOO_SHORT');
    const mails = () => ctx.queue.jobs.filter((j) => String((j.data as { key?: string }).key ?? '').startsWith('policy-notice:'));
    const before = (await ctx.http().get('/platform/records/notices').set(auth(root)).expect(200)).body;
    const res = (await send('refunds', 30).expect(200)).body;
    expect(res).toMatchObject({ failed: [], sent: [{ document: 'refunds', sentTo: before.isps, sentBy: 'Root Person' }] });
    expect(mails()).toHaveLength(before.isps);
    expect((mails()[0].data as { text: string }).text).toContain('We add a refund page');
    expect((await send('refunds', 30).expect(409)).body.error).toBe('NOTICE_ALREADY_SENT');
    expect(mails()).toHaveLength(before.isps);
  });

  it('publishes an ISP’s five documents, but never one with blanks left in it', async () => {
    const save = (b: object) => ctx.http().put('/tenant/legal').set(auth(t.ownerToken)).send(b);
    expect((await save({ refunds: '# Refunds\nWe answer in [fill in: how many days].' }).expect(409)).body.error).toBe('LEGAL_BLANKS_LEFT');
    await save({ refunds: 'Refund text', complaints: 'Complaint text', outageCredit: 'Credit text' }).expect(200);
    const pub = (slug: string) => ctx.http().get('/public/legal').query({ tenant: slug }).set('X-Tenant-Slug', slug);
    expect((await pub(t.slug).expect(200)).body).toMatchObject({ terms: '', refunds: 'Refund text', complaints: 'Complaint text', outageCredit: 'Credit text', version: 1 });
    expect((await pub(other.slug).expect(200)).body).toMatchObject({ refunds: '', version: 0 });
    // Saving one document leaves the others alone.
    await save({ refunds: 'New text' }).expect(200);
    const branding = (await ctx.http().get('/public/tenant-branding').set('X-Tenant-Slug', t.slug).expect(200)).body;
    expect(branding.legal).toMatchObject({ hasTerms: false, hasRefunds: true, hasComplaints: true, hasOutageCredit: true });
  });

  it('shows the three extra setup steps without holding an ISP back from going live', async () => {
    const isp = await setupTenant(ctx);
    const today = async () => (await ctx.http().get('/dashboard/today').set(auth(isp.ownerToken)).expect(200)).body;
    await q('update tenant_message_balances set balance_cents = 0 where tenant_id = $1', [isp.tenantId]);
    expect((await today()).setup).toMatchObject({ brandReady: false, smsReady: false, teamReady: false });
    await q(`update tenant_branding set logo_url = 'https://x.test/l.png' where tenant_id = $1`, [isp.tenantId]);
    await q('update tenant_message_balances set balance_cents = 5000 where tenant_id = $1', [isp.tenantId]);
    await inviteStaff(ctx, isp, 'customer_service');
    expect((await today()).setup).toMatchObject({ brandReady: true, smsReady: true, teamReady: true });
    expect((await today()).mode).toBe('setup');
  });
});
