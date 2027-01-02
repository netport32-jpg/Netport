import { encryptSecret } from '../src/common/crypto';
import { ConnectionPaymentsService } from '../src/connections/connection-payments.service';
import { nairobiDay } from '../src/connections/connection-rules';
import { ConnectionsService } from '../src/connections/connections.service';
import { HubClient } from '../src/network/hub.client';
import { ADAPTERS } from '../src/payments/gateways/gateway-providers';
import type { SmsJob } from '../src/messaging/messaging.service';
import { MessagingService } from '../src/messaging/messaging.service';
import { RetentionService } from '../src/platform/retention.service';
import { QUEUES } from '../src/queues/queue.service';
import { auth, createCustomer, createTestContext, inviteStaff, inviteStaffWithRoles, nextPhone, receipt, setupTenant, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

const DAY = 86_400_000;
const PRICE = 1500;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Friend invites and the website form, from the first message to a connected, paying customer. */
describe('Connection requests (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  /** Pays before the visit. */
  let first: TenantFixture;
  let tech: { id: string; token: string; email: string };
  let cs: { id: string; token: string; email: string };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    a = await setupTenant(ctx, { planPrice: PRICE });
    b = await setupTenant(ctx, { planPrice: 2000 });
    first = await setupTenant(ctx, { planPrice: PRICE });
    tech = await inviteStaff(ctx, a, 'tech_support');
    cs = await inviteStaff(ctx, a, 'customer_service');
    await ctx.http().put('/connection-requests/settings').set(auth(first.ownerToken)).send({ payWhen: 'before_visit', remindAfterHours: 2, websiteForm: true }).expect(200);
    for (const t of [a, b]) {
      await ctx
        .http()
        .put('/referrals/program')
        .set(auth(t.ownerToken))
        .send({ name: 'Refer a friend', isActive: true, rewardType: 'credit', rewardValue: 500, minQualifyingPlanIds: [], maxReferralsPerMonth: 10, qualifyingPaymentCount: 1, startsAt: new Date(Date.now() - DAY).toISOString(), endsAt: null })
        .expect(200);
    }
  });
  afterEach(() => (ctx.daraja.failNextPush = null));
  afterAll(async () => ctx?.close());

  const money = () => ctx.app.get(ConnectionPaymentsService);
  const requests = () => ctx.app.get(ConnectionsService);
  const sms = (to: string) => ctx.queue.jobs.filter((j) => j.queue === QUEUES.notifications && j.name === 'sms' && (j.data as SmsJob).to === to).map((j) => String((j.data as SmsJob).message));
  /** Sign-in messages skip the queue. */
  const setPasswordSms = (to: string) => ctx.sms.sent.filter((m) => m.to === to && m.message.includes('set-password'));
  const pushesTo = (phone: string) => ctx.daraja.pushes.filter((p) => p.phone === phone);
  const row = async (id: string): Promise<Json> => (await ctx.admin.query('select * from connection_requests where id = $1', [id])).rows[0];
  const byRef = async (t: TenantFixture, ref: string): Promise<Json> => (await ctx.admin.query('select * from connection_requests where tenant_id = $1 and number = $2', [t.tenantId, Number(ref.slice(4))])).rows[0];
  const credit = async (customerId: string) => Number((await ctx.admin.query('select coalesce(sum(amount), 0) n from customer_credits where customer_id = $1', [customerId])).rows[0].n);
  const sub = async (customerId: string): Promise<Json> => (await ctx.admin.query('select status, expires_at from subscriptions where customer_id = $1', [customerId])).rows[0];
  const invoicesOf = async (customerId: string): Promise<Json[]> => (await ctx.admin.query('select status, amount from invoices where customer_id = $1 order by created_at', [customerId])).rows;

  const form = (t: TenantFixture, over: Json = {}) => ({ fullName: 'Mary Atieno', phone: nextPhone(), area: 'Roysambu, Sunrise Apartments', planId: t.planId, idempotencyKey: uniq('form-key-'), ...over });
  const send = (t: TenantFixture, body: Json) => ctx.http().post('/public/connect').set('X-Tenant-Slug', t.slug).send(body);
  const track = (t: TenantFixture, token: string) => ctx.http().get(`/public/connect/${token}`).set('X-Tenant-Slug', t.slug);
  const act = (t: TenantFixture, token: string, action: string, body: Json) => ctx.http().post(`/public/connect/${token}/${action}`).set('X-Tenant-Slug', t.slug).send(body);
  const staff = (t: TenantFixture, id: string, action: string, body: Json = {}, token = t.ownerToken) => ctx.http().post(`/connection-requests/${id}/${action}`).set(auth(token)).send(body);
  const seen = (t: TenantFixture, id: string, token = t.ownerToken) => ctx.http().get(`/connection-requests/${id}`).set(auth(token));

  async function ask(t: TenantFixture, over: Json = {}) {
    const body = form(t, over);
    const res = await send(t, body).expect(201);
    expect(res.body.outcome).toBe('created');
    const r = await byRef(t, res.body.ref);
    return { id: r.id as string, token: res.body.token as string, phone: body.phone, ref: res.body.ref as string };
  }

  async function booked(t: TenantFixture, over: Json = {}) {
    const r = await ask(t, over);
    const owner = (await ctx.admin.query('select id from staff_users where tenant_id = $1 and lower(email) = $2', [t.tenantId, t.ownerEmail])).rows[0].id as string;
    const res = await staff(t, r.id, 'book', { assigneeId: owner }).expect(200);
    return { ...r, dto: res.body as Json, customerId: res.body.customerId as string, jobId: res.body.jobId as string, account: res.body.customerAccountNumber as string };
  }

  /** The technician arrives and closes the job, with the customer's code or without. */
  async function finish(t: TenantFixture, r: { jobId: string; phone: string }, signed = true) {
    await ctx.http().post(`/jobs/${r.jobId}/status`).set(auth(t.ownerToken)).send({ status: 'on_site' }).expect(201);
    if (!signed) return ctx.http().post(`/jobs/${r.jobId}/complete`).set(auth(t.ownerToken)).send({ skipSignOffReason: 'Customer had to leave early' }).expect(201);
    await ctx.http().post(`/jobs/${r.jobId}/confirm-code`).set(auth(t.ownerToken)).expect(201);
    const code = /code: (\d{6})/.exec(sms(r.phone).findLast((m) => m.includes('give them this code'))!)![1];
    return ctx.http().post(`/jobs/${r.jobId}/complete`).set(auth(t.ownerToken)).send({ code }).expect(201);
  }

  /** What the worker does with the steps queued so far. */
  async function work() {
    for (;;) {
      const jobs = ['connection-installed', 'connection-connected'].flatMap((n) => ctx.queue.take(QUEUES.payments, n));
      if (!jobs.length) return;
      for (const j of jobs) await money().handle(j.name, j.data);
    }
  }

  const callback = (t: TenantFixture, checkout: string, phone: string, amount: number, resultCode = 0) =>
    ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(checkout, { amount, receipt: receipt(), phone, resultCode })).expect(200);
  const paybill = (t: TenantFixture, account: string, phone: string, amount: number) =>
    ctx
      .http()
      .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
      .send({ TransactionType: 'Pay Bill', TransID: receipt(), TransTime: '20261123101500', TransAmount: String(amount), BusinessShortCode: t.shortcode, BillRefNumber: account, MSISDN: phone, FirstName: 'MARY' })
      .expect(200);

  async function inviteCode(t: TenantFixture) {
    const c = await createCustomer(ctx, t, t.planId);
    await ctx.admin.query(`update customers set status = 'active', created_at = now() - interval '60 days' where id = $1`, [c.id]);
    const token = await subscriberLogin(ctx, t, c.phone);
    return { ...c, code: (await ctx.http().get('/me/referrals/code').set(auth(token)).expect(200)).body.code as string };
  }

  // ---------------------------------------------------------------- the whole journey

  it('pay after the visit: form, booking, visit, one prompt, connected, log in link', async () => {
    const inviter = await inviteCode(a);
    const info = await ctx.http().get('/public/connect').set('X-Tenant-Slug', a.slug).expect(200);
    expect(info.body).toEqual({ enabled: true, ispName: expect.any(String), supportPhone: expect.any(String), payWhen: 'after_install' });

    const phone = nextPhone();
    const body = form(a, { code: inviter.code, phone, lat: -1.2185, lng: 36.8869, accuracyM: 15, email: `${uniq('mary')}@example.test`, notes: 'Third floor', preferredDate: nairobiDay(2) });
    const res = await send(a, body).expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ outcome: 'created', ref: expect.stringMatching(/^REQ-\d{4}$/), token: expect.any(String), phoneMasked: expect.not.stringContaining(phone) });
    const { token, ref } = res.body as { token: string; ref: string };
    const r = await byRef(a, ref);
    expect(r).toMatchObject({ source: 'referral', status: 'new', phone });
    expect(JSON.stringify(r)).not.toContain(token);
    expect(sms(phone)).toEqual([expect.stringContaining(`/track/${token}`)]);

    // The ISP is told, without the exact spot.
    const alert = ctx.queue.jobs.find((j) => j.name === 'email' && j.data.to === a.ownerEmail && String(j.data.subject).includes(ref))!;
    expect(String(alert.data.text)).toContain('/admin/requests');
    expect(String(alert.data.text)).not.toMatch(/1\.2185|36\.8869/);

    // The tracking page shows nothing private.
    const page = await track(a, token).expect(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.body).toMatchObject({ ref, firstName: 'Mary', planName: 'Home 10', price: PRICE, status: 'new', payment: null, visit: null, loginUrl: null });
    expect(JSON.stringify(page.body)).not.toMatch(new RegExp(`${phone}|Atieno|Sunrise|Third floor|1\\.2185`));

    await staff(a, r.id, 'contacted').expect(200);
    const start = new Date(Date.now() + DAY).toISOString();
    const end = new Date(Date.now() + DAY + 3_600_000).toISOString();
    await ctx.admin.query(`update staff_users set full_name = 'Peter Mwangi' where id = $1`, [tech.id]);
    const b1 = (await staff(a, r.id, 'book', { assigneeId: tech.id, scheduledStart: start, scheduledEnd: end }).expect(200)).body as Json;
    expect(b1).toMatchObject({ status: 'booked', payWhen: 'after_install', amountDue: PRICE, jobStatus: 'scheduled', technicianName: 'Peter Mwangi', referrer: { id: inviter.id }, customerId: expect.any(String) });
    // Booking sends no sign-in link and asks for no money.
    expect(setPasswordSms(phone)).toHaveLength(0);
    expect(pushesTo(phone)).toHaveLength(0);
    const cust = (await ctx.admin.query('select latitude, longitude, location_source from customers where id = $1', [b1.customerId])).rows[0];
    expect(cust).toMatchObject({ latitude: -1.2185, longitude: 36.8869, location_source: 'customer' });
    expect((await ctx.admin.query('select referee_customer_id c from referrals where id = $1', [r.referral_id])).rows[0].c).toBe(b1.customerId);

    const mid = (await track(a, token).expect(200)).body as Json;
    expect(mid).toMatchObject({ status: 'booked', payment: null, visit: { start, end, technicianFirstName: 'Peter' } });
    expect(JSON.stringify(mid)).not.toContain('Mwangi');
    await act(a, token, 'pay', { idempotencyKey: uniq('too-early-') }).expect(409);

    await finish(a, { jobId: b1.jobId as string, phone });
    expect((await row(r.id)).status).toBe('installed');
    expect(pushesTo(phone)).toHaveLength(0); // the technician never waits for M-Pesa
    await work();
    expect(pushesTo(phone)).toEqual([expect.objectContaining({ amount: PRICE })]);
    expect(sms(phone).at(-1)).toMatch(/prompt for KES 1,500[\s\S]*\/track\//);
    // The queue delivering it again, or the sweep, sends nothing more.
    await money().handle('connection-installed', { tenantId: a.tenantId, jobId: b1.jobId });
    await money().sweep();
    expect(pushesTo(phone)).toHaveLength(1);

    const paying = (await track(a, token).expect(200)).body as Json;
    expect(paying.payment).toMatchObject({ due: PRICE, received: 0, canPay: false, prompt: { available: true }, latest: { method: 'stk', status: 'processing' }, manual: { type: 'paybill', paybill: a.shortcode, accountReference: b1.customerAccountNumber } });

    await callback(a, pushesTo(phone)[0].checkoutRequestId, phone, PRICE);
    expect((await row(r.id)).status).toBe('connected');
    expect((await sub(b1.customerId as string)).status).toBe('active');
    await work();
    const links = () => setPasswordSms(phone);
    expect(links()).toHaveLength(1);
    await money().handle('connection-connected', { tenantId: a.tenantId, requestId: r.id });
    expect(links()).toHaveLength(1);
    expect((await track(a, token).expect(200)).body).toMatchObject({ status: 'connected', payment: null, loginUrl: '/auth/login' });

    // The referral still counts, as before.
    const referral = (await ctx.admin.query('select status from referrals where id = $1', [r.referral_id])).rows[0];
    expect(['qualified', 'rewarded']).toContain(referral.status);

    // A link to log in, to that phone only, three times an hour.
    for (let i = 0; i < 3; i++) await act(a, token, 'login-link', {}).expect(200, { sent: true });
    await act(a, token, 'login-link', {}).expect(429);
    expect(links()).toHaveLength(4);
  });

  it('pay before the visit: link by SMS, no surprise prompt, and the waiting days come back once', async () => {
    const r = await booked(first);
    expect(r.dto).toMatchObject({ payWhen: 'before_visit', amountDue: PRICE });
    expect(sms(r.phone).at(-1)).toMatch(/Pay KES 1,500 before we come: .*\/track\//);
    expect(pushesTo(r.phone)).toHaveLength(0);
    const page = (await track(first, r.token).expect(200)).body as Json;
    expect(page.steps.map((s: Json) => s.key).indexOf('paid')).toBeLessThan(page.steps.map((s: Json) => s.key).indexOf('booked'));

    const other = nextPhone();
    const paid = await act(first, r.token, 'pay', { idempotencyKey: uniq('pay-key-'), phone: other }).expect(200);
    expect(paid.body).toEqual({ id: expect.any(String), status: 'processing', message: expect.anything() });
    await callback(first, pushesTo(other)[0].checkoutRequestId, other, PRICE);
    expect(await row(r.id)).toMatchObject({ status: 'booked', paid_at: expect.any(Date) });
    await work();
    expect(setPasswordSms(r.phone)).toHaveLength(0);

    // Three days pass before the technician comes.
    await ctx.admin.query(`update invoices set paid_at = paid_at - interval '3 days' where customer_id = $1`, [r.customerId]);
    await ctx.admin.query(`update connection_requests set paid_at = paid_at - interval '3 days', created_at = created_at - interval '4 days' where id = $1`, [r.id]);
    await ctx.admin.query(`update subscriptions set expires_at = expires_at - interval '3 days' where customer_id = $1`, [r.customerId]);
    await finish(first, r);
    await work();
    const done = await row(r.id);
    expect(done).toMatchObject({ status: 'connected', prompt_state: 'skipped' });
    expect(done.time_back_seconds / 86_400).toBeCloseTo(3, 1);
    const days = ((await sub(r.customerId)).expires_at.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    await money().sweep();
    expect(((await sub(r.customerId)).expires_at.getTime() - Date.now()) / DAY).toBeLessThan(30.1);
    expect(pushesTo(r.phone)).toHaveLength(0);
    expect(setPasswordSms(r.phone)).toHaveLength(1);
  });

  // ---------------------------------------------------------------- the public form

  it('a link works for the second and third friend, and each gets their own invite', async () => {
    const inviter = await inviteCode(a);
    for (let i = 0; i < 3; i++) {
      const look = await ctx.http().get(`/public/referrals/${inviter.code}`).set('X-Tenant-Slug', a.slug).expect(200);
      expect(look.body).toMatchObject({ valid: true, referrerFirstName: 'Jane' });
      await ask(a, { code: inviter.code });
    }
    const { rows } = await ctx.admin.query('select r.id, r.referrer_customer_id c from connection_requests q join referrals r on r.id = q.referral_id where r.referrer_customer_id = $1', [inviter.id]);
    expect(new Set(rows.map((x: { id: string }) => x.id)).size).toBe(3);

    expect((await send(a, form(a, { code: inviter.code, phone: inviter.phone }))).body.error).toMatch(/SELF_REFERRAL|INVITEE_ALREADY_CUSTOMER/);
    const known = await createCustomer(ctx, a, a.planId);
    expect((await send(a, form(a, { code: inviter.code, phone: known.phone })).expect(422)).body.error).toBe('INVITEE_ALREADY_CUSTOMER');
    expect((await send(a, form(a, { code: 'NOPE-1234' })).expect(422)).body.error).toBe('REFERRAL_INVALID');
    // Another ISP's code is unknown here.
    expect((await send(b, form(b, { code: inviter.code })).expect(422)).body.error).toBe('REFERRAL_INVALID');
  });

  it('a repeated form makes one request; a second form for the phone gives nothing away', async () => {
    const body = form(a);
    const answers = await Promise.all([1, 2, 3].map(() => send(a, body)));
    expect(answers.map((x) => x.status)).toEqual([201, 201, 201]);
    expect(new Set(answers.map((x) => JSON.stringify(x.body))).size).toBe(1);
    expect((await ctx.admin.query('select 1 from connection_requests where phone = $1', [body.phone])).rows).toHaveLength(1);
    await send(a, { ...body, phone: nextPhone() }).expect(409);

    const again = await send(a, form(a, { phone: body.phone })).expect(201);
    expect(again.body).toEqual({ outcome: 'already_open', phoneMasked: expect.any(String) });
    expect(sms(body.phone)).toHaveLength(1); // the link went out less than an hour ago
    await ctx.admin.query(`update connection_requests set link_sent_at = now() - interval '61 minutes' where phone = $1`, [body.phone]);
    await Promise.all([1, 2].map(() => send(a, form(a, { phone: body.phone })).expect(201)));
    expect(sms(body.phone)).toHaveLength(2);
  });

  it('a flood of forms is saved but texts nobody', async () => {
    const t = await setupTenant(ctx, { planPrice: PRICE });
    await ctx.admin.query(
      `insert into connection_requests (tenant_id, number, source, full_name, phone, area, token_hash, token_enc)
       select $1::uuid, 500 + g, 'website', 'Script', '2547009' || lpad(g::text, 5, '0'), 'Nowhere', $1::text || ':' || g, 'x' from generate_series(1, 29) g`,
      [t.tenantId],
    );
    const last = await ask(t);
    expect(sms(last.phone)).toHaveLength(1);
    const over = await ask(t);
    expect(sms(over.phone)).toHaveLength(0);
    expect((await seen(t, over.id).expect(200)).body.status).toBe('new');
    expect(ctx.queue.jobs.filter((j) => j.name === 'email' && JSON.stringify(j.data).includes(over.phone))).toHaveLength(0);
  });

  it('checks the form', async () => {
    await send(a, form(a, { preferredDate: nairobiDay(-1) })).expect(400);
    await send(a, form(a, { preferredDate: nairobiDay(61) })).expect(400);
    await send(a, form(a, { notes: 'x'.repeat(501) })).expect(400);
    await send(a, form(a, { status: 'connected' })).expect(400);
    expect((await send(a, form(a, { planId: b.planId })).expect(422)).body.error).toBe('PLAN_NOT_AVAILABLE');
    await ask(a, { planId: null });

    await ctx.http().put('/connection-requests/settings').set(auth(b.ownerToken)).send({ payWhen: 'after_install', remindAfterHours: 2, websiteForm: false }).expect(200);
    expect((await ctx.http().get('/public/connect').set('X-Tenant-Slug', b.slug).expect(200)).body.enabled).toBe(false);
    expect((await send(b, form(b)).expect(403)).body.error).toBe('CONNECT_FORM_OFF');
    await ask(b, { code: (await inviteCode(b)).code }); // an invite still works
    const s = await ctx.http().put('/connection-requests/settings').set(auth(b.ownerToken)).send({ payWhen: 'after_install', remindAfterHours: 2, websiteForm: true }).expect(200);
    expect(s.body).toEqual({ payWhen: 'after_install', remindAfterHours: 2, websiteForm: true, moveRefundPercent: 100, link: expect.stringMatching(/\/connect/) });
    await ctx.http().put('/connection-requests/settings').set(auth(b.ownerToken)).send({ payWhen: 'after_install', remindAfterHours: 49, websiteForm: true }).expect(400);
  });

  // ---------------------------------------------------------------- who may see and do what

  it('keeps ISPs apart and hides the exact spot from staff without that right', async () => {
    const r = await ask(a, { lat: -1.25, lng: 36.85, accuracyM: 10 });
    await track(b, r.token).expect(404);
    await act(b, r.token, 'pay', { idempotencyKey: uniq('foreign-') }).expect(404);
    await track(a, 'x'.repeat(43)).expect(404);
    expect((await track(a, 'short').expect(404)).body.error).toBe('REQUEST_NOT_FOUND');
    await seen(b, r.id).expect(404);
    for (const [action, body] of [['contacted', {}], ['cancel', { reason: 'not yours' }], ['book', {}], ['send-prompt', { idempotencyKey: uniq('foreign-') }]] as const) await staff(b, r.id, action, body).expect(404);
    const list = await ctx.http().get('/connection-requests').set(auth(b.ownerToken)).expect(200);
    expect(list.body.data.map((x: Json) => x.id)).not.toContain(r.id);

    expect((await seen(a, r.id).expect(200)).body).toMatchObject({ lat: -1.25, lng: 36.85, accuracyM: 10, phone: r.phone });
    await ctx.http().get(`/connection-requests/${r.id}`).expect(401);
  });

  it('needs the right permissions', async () => {
    const r = await ask(a, { lat: -1.25, lng: 36.85, accuracyM: 10 });
    const roleWith = async (permissions: string[]) => {
      const from = (await ctx.http().get('/roles').set(auth(a.ownerToken)).expect(200)).body.data.find((x: Json) => x.slug === 'marketing') as Json;
      const role = await ctx.http().post('/roles/clone').set(auth(a.ownerToken)).send({ sourceRoleId: from.id, name: uniq('Role ') }).expect(201);
      await ctx.http().put(`/roles/${role.body.id}/permissions`).set(auth(a.ownerToken)).send({ permissions }).expect(200);
      return inviteStaffWithRoles(ctx, a, [role.body.id as string]);
    };
    const viewer = await roleWith(['customers.view']);
    const editor = await roleWith(['customers.view', 'customers.edit', 'requests.manage']);
    const nobody = await roleWith(['jobs.view']);
    await seen(a, r.id, nobody.token).expect(403);
    expect((await seen(a, r.id, viewer.token).expect(200)).body).toMatchObject({ lat: null, lng: null, accuracyM: null });
    // The front desk has the right to see homes.
    expect((await seen(a, r.id, cs.token).expect(200)).body).toMatchObject({ lat: -1.25, lng: 36.85 });
    await staff(a, r.id, 'contacted', {}, viewer.token).expect(403);
    await staff(a, r.id, 'send-prompt', { idempotencyKey: uniq('viewer-') }, viewer.token).expect(403);
    await ctx.http().post('/connection-requests').set(auth(viewer.token)).send(form(a)).expect(403);
    await staff(a, r.id, 'contacted', {}, editor.token).expect(200);
    await staff(a, r.id, 'book', {}, editor.token).expect(403);
    await ctx.http().get('/connection-requests/settings').set(auth(editor.token)).expect(403);
  });

  // ---------------------------------------------------------------- the staff list

  it('staff add, change, search, close and reopen', async () => {
    const key = uniq('walk-in-');
    const phone = nextPhone();
    const add = () => ctx.http().post('/connection-requests').set(auth(a.ownerToken)).send(form(a, { phone, area: 'Zimmerman Base', idempotencyKey: key, altPhone: nextPhone(), notes: 'Shop', email: null, preferredDate: null }));
    const r = (await add().expect(201)).body as Json;
    expect(r).toMatchObject({ source: 'staff', status: 'contacted', phone, notes: 'Shop', payWhen: 'after_install' });
    expect((await add().expect(201)).body.id).toBe(r.id);
    const post = (over: Json) => ctx.http().post('/connection-requests').set(auth(a.ownerToken)).send(form(a, over));
    expect((await post({ phone }).expect(409)).body.error).toBe('REQUEST_ALREADY_OPEN');
    expect((await post({ phone: (await createCustomer(ctx, a)).phone }).expect(409)).body.error).toBe('CUSTOMER_EXISTS');

    const patch = (body: Json) => ctx.http().patch(`/connection-requests/${r.id}`).set(auth(a.ownerToken)).send(body);
    expect((await patch({ altPhone: null, notes: null, planId: null, address: 'Door 4', preferredDate: nairobiDay(3) }).expect(200)).body).toMatchObject({ altPhone: null, notes: null, plan: null, address: 'Door 4', preferredDate: nairobiDay(3) });
    expect((await staff(a, r.id as string, 'book').expect(422)).body.error).toBe('PLAN_REQUIRED');

    const find = async (search: string, status = 'open') => (await ctx.http().get('/connection-requests').query({ search, status }).set(auth(a.ownerToken)).expect(200)).body.data.map((x: Json) => x.id) as string[];
    for (const q of [r.ref as string, 'zimmerman', `0${phone.slice(3)}`, `+${phone}`, phone]) expect(await find(q)).toContain(r.id);
    expect(await find('100%')).toEqual([]);

    expect((await staff(a, r.id as string, 'no-coverage', { note: 'No pole near' }).expect(200)).body).toMatchObject({ status: 'no_coverage', closeReason: 'No pole near' });
    const sum = (await ctx.http().get('/connection-requests/summary').set(auth(a.ownerToken)).expect(200)).body as Json;
    expect(sum).toMatchObject({ noCoverage: 1, noCoverageAreas: [{ area: 'Zimmerman Base', count: 1 }], new: expect.any(Number), waitingTooLong: expect.any(Number) });
    expect(await find('zimmerman', 'no_coverage')).toEqual([r.id]);
    await staff(a, r.id as string, 'reopen').expect(200);
    await staff(a, r.id as string, 'cancel', { reason: 'Changed their mind' }).expect(200);
    // They asked again since; the old one cannot be opened next to it.
    await ask(a, { phone });
    expect((await staff(a, r.id as string, 'reopen').expect(409)).body.error).toBe('REQUEST_ALREADY_OPEN');

    const { rows } = await ctx.admin.query(`select action from audit_logs where target_id = $1`, [r.id]);
    expect(rows.map((x: { action: string }) => x.action)).toEqual(expect.arrayContaining(['connection_request.created', 'connection_request.updated', 'connection_request.no_coverage', 'connection_request.reopened', 'connection_request.cancelled']));
  });

  it('reminds once, after working hours have passed', async () => {
    const r = await ask(a);
    await ctx.admin.query(`update connection_requests set created_at = '2026-11-23T08:00:00Z' where id = $1`, [r.id]); // Monday 11:00
    const mails = () => ctx.queue.jobs.filter((j) => j.name === 'email' && String(j.data.subject).startsWith('Still waiting') && String(j.data.subject).includes(r.ref));
    await requests().remind(new Date('2026-11-23T09:30:00Z'));
    expect(mails()).toHaveLength(0);
    await Promise.all([1, 2].map(() => requests().remind(new Date('2026-11-23T10:01:00Z'))));
    expect(mails()).toHaveLength(1);
    expect((await seen(a, r.id).expect(200)).body.waitingTooLong).toBe(true);
  });

  // ---------------------------------------------------------------- booking and visits

  it('two staff booking at once make one customer, one bill and one job', async () => {
    const r = await ask(a);
    const both = await Promise.all([staff(a, r.id, 'book'), staff(a, r.id, 'book')]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(both[0].body.jobId).toBe(both[1].body.jobId);
    const customers = (await ctx.admin.query('select id from customers where phone = $1', [r.phone])).rows;
    expect(customers).toHaveLength(1);
    expect(await invoicesOf(customers[0].id as string)).toEqual([{ status: 'open', amount: PRICE }]);
    expect((await ctx.admin.query('select 1 from jobs where customer_id = $1', [customers[0].id])).rows).toHaveLength(1);

    const late = await ask(a);
    await ctx.http().post('/customers').set(auth(a.ownerToken)).send({ fullName: 'Someone Else', phone: late.phone }).expect(201);
    expect((await staff(a, late.id, 'book').expect(409)).body.error).toBe('CUSTOMER_EXISTS');
    expect((await row(late.id)).status).toBe('new');
  });

  it('a cancelled visit goes back to the list and keeps its customer', async () => {
    const r = await booked(a);
    await ctx.http().post(`/jobs/${r.jobId}/status`).set(auth(a.ownerToken)).send({ status: 'cancelled', note: 'Rain' }).expect(201);
    expect(await row(r.id)).toMatchObject({ status: 'contacted', job_id: null, customer_id: r.customerId });
    const again = (await staff(a, r.id, 'book').expect(200)).body as Json;
    expect(again.customerId).toBe(r.customerId);
    expect(again.jobId).not.toBe(r.jobId);
    expect((await invoicesOf(r.customerId)).filter((i) => i.status === 'open')).toHaveLength(1);
  });

  it('closed twice at once: one prompt. Closed without the customer: only the link', async () => {
    const r = await booked(a);
    await ctx.http().post(`/jobs/${r.jobId}/status`).set(auth(a.ownerToken)).send({ status: 'on_site' }).expect(201);
    await ctx.http().post(`/jobs/${r.jobId}/confirm-code`).set(auth(a.ownerToken)).expect(201);
    const code = /code: (\d{6})/.exec(sms(r.phone).findLast((m) => m.includes('give them this code'))!)![1];
    const both = await Promise.all([1, 2].map(() => ctx.http().post(`/jobs/${r.jobId}/complete`).set(auth(a.ownerToken)).send({ code })));
    expect(both.map((x) => x.status).filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
    await Promise.all([1, 2].map(() => money().handle('connection-installed', { tenantId: a.tenantId, jobId: r.jobId })));
    await work();
    expect(pushesTo(r.phone)).toHaveLength(1);

    const alone = await booked(a);
    await finish(a, alone, false);
    await work();
    expect(pushesTo(alone.phone)).toHaveLength(0);
    expect(sms(alone.phone).at(-1)).toMatch(/Pay KES 1,500 to start it: .*\/track\//);
  });

  it('a prompt or SMS that fails never stops the visit; the SMS then carries the Paybill', async () => {
    const r = await booked(a);
    ctx.daraja.failNextPush = 'M-Pesa is down';
    await finish(a, r);
    await work();
    expect(await row(r.id)).toMatchObject({ status: 'installed', prompt_state: 'failed' });
    expect(sms(r.phone).at(-1)).toContain(`Paybill ${a.shortcode}, account ${r.account}`);
    await money().sweep();
    await work();
    expect(pushesTo(r.phone)).toHaveLength(0); // never by itself again

    // The customer taps Pay, then staff can send one too, but not two at once.
    await act(a, r.token, 'pay', { idempotencyKey: uniq('retry-key-') }).expect(200);
    expect(pushesTo(r.phone)).toHaveLength(1);
    await staff(a, r.id, 'send-prompt', { idempotencyKey: uniq('staff-key-') }).expect(200);
    expect(pushesTo(r.phone)).toHaveLength(1);
    await callback(a, pushesTo(r.phone)[0].checkoutRequestId, r.phone, 0, 1032);
    expect((await track(a, r.token).expect(200)).body.payment).toMatchObject({ canPay: true, latest: { status: expect.stringMatching(/failed|cancelled/), message: expect.any(String) } });
    await staff(a, r.id, 'send-prompt', { idempotencyKey: uniq('staff-key-') }).expect(200);
    expect(pushesTo(r.phone)).toHaveLength(2);

    const quiet = jest.spyOn(ctx.app.get(MessagingService), 'queueSms').mockRejectedValue(new Error('SMS down'));
    const made = await send(a, form(a)).expect(201);
    quiet.mockRestore();
    expect(made.body.outcome).toBe('created');
  });

  it('a server that stopped in the middle of the prompt never sends a second one', async () => {
    const r = await booked(a);
    await finish(a, r);
    ctx.queue.take(QUEUES.payments, 'connection-installed');
    await ctx.admin.query(`update connection_requests set prompt_state = 'sending', prompt_at = now() - interval '11 minutes', installed_at = now() - interval '12 minutes' where id = $1`, [r.id]);
    await money().sweep();
    await money().sweep();
    expect(pushesTo(r.phone)).toHaveLength(0);
    expect(await row(r.id)).toMatchObject({ status: 'installed', prompt_state: 'failed' });
    expect(sms(r.phone).filter((m) => m.includes('your internet is installed'))).toHaveLength(1);

    // A step the queue lost altogether is still done, once.
    const lost = await booked(a);
    await finish(a, lost);
    ctx.queue.take(QUEUES.payments, 'connection-installed');
    await ctx.admin.query(`update connection_requests set installed_at = now() - interval '3 minutes' where id = $1`, [lost.id]);
    await money().sweep();
    await money().sweep();
    expect(pushesTo(lost.phone)).toHaveLength(1);
  });

  // ---------------------------------------------------------------- paying

  it('many taps make one prompt, and the same key gives the same answer', async () => {
    const r = await booked(first);
    const key = uniq('tap-key-');
    const taps = await Promise.all([key, key, uniq('tap-key-'), uniq('tap-key-')].map((idempotencyKey) => act(first, r.token, 'pay', { idempotencyKey })));
    expect(taps.map((x) => x.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(taps.map((x) => x.body.id)).size).toBe(1);
    expect(pushesTo(r.phone)).toHaveLength(1);
    expect((await act(first, r.token, 'pay', { idempotencyKey: uniq('tap-key-'), phone: nextPhone() }).expect(409)).body.error).toBe('PROMPT_OPEN');
  });

  it('part of the price activates nothing; the rest is asked for exactly', async () => {
    const r = await booked(a);
    await finish(a, r);
    await work();
    await paybill(a, r.account, r.phone, 600);
    expect(await row(r.id)).toMatchObject({ status: 'installed', paid_at: null });
    expect((await sub(r.customerId)).expires_at).toBeNull();
    expect((await track(a, r.token).expect(200)).body).toMatchObject({ price: PRICE, payment: { due: 900, received: 600 } });
    // The automatic prompt still asks for the old amount; it is dead after two minutes.
    await ctx.admin.query(`update payments set created_at = created_at - interval '3 minutes', status = 'expired' where customer_id = $1 and method = 'stk'`, [r.customerId]);
    await act(a, r.token, 'pay', { idempotencyKey: uniq('rest-key-') }).expect(200);
    const last = pushesTo(r.phone).at(-1)!;
    expect(last.amount).toBe(900);
    await callback(a, last.checkoutRequestId, r.phone, 900);
    expect((await row(r.id)).status).toBe('connected');
    expect(await credit(r.customerId)).toBe(0);
  });

  it('Paybill while a prompt is open: connected once, and the second payment stays as credit', async () => {
    const r = await booked(a);
    await finish(a, r);
    await work();
    await paybill(a, r.account, r.phone, PRICE);
    expect((await row(r.id)).status).toBe('connected');
    const until = (await sub(r.customerId)).expires_at.getTime();
    await callback(a, pushesTo(r.phone)[0].checkoutRequestId, r.phone, PRICE);
    expect(await credit(r.customerId)).toBe(PRICE);
    expect((await sub(r.customerId)).expires_at.getTime()).toBe(until);
    await work();
    expect(setPasswordSms(r.phone)).toHaveLength(1);
  });

  it('paid by Paybill before the visit is done: no prompt after it', async () => {
    const r = await booked(a);
    await paybill(a, r.account, r.phone, PRICE);
    expect(await row(r.id)).toMatchObject({ status: 'booked', paid_at: expect.any(Date) });
    await finish(a, r);
    await work();
    expect(pushesTo(r.phone)).toHaveLength(0);
    expect((await row(r.id)).status).toBe('connected');
  });

  it('a card page left open does not block a prompt; both paid keeps the second as credit', async () => {
    await ctx.admin.query(`insert into payment_gateways (tenant_id, provider, secrets_enc, webhook_token) values ($1, 'pesapal', $2, $3)`, [first.tenantId, encryptSecret('{}', first.tenantId), uniq('gw').padEnd(24, '0')]);
    const hook = (await ctx.admin.query('select webhook_token t from payment_gateways where tenant_id = $1', [first.tenantId])).rows[0].t as string;
    const start = jest.spyOn(ADAPTERS.pesapal, 'start').mockResolvedValue({ providerRef: `trk-${hook}`, url: 'https://pay.example.test/x' });
    const r = await booked(first);
    expect((await track(first, r.token).expect(200)).body.payment.gateways).toHaveLength(1);
    const body = { idempotencyKey: uniq('card-key-'), provider: 'pesapal', returnOrigin: 'http://localhost:8080' };
    const page = await act(first, r.token, 'checkout', body).expect(200);
    expect(page.body).toEqual({ id: expect.any(String), checkoutUrl: 'https://pay.example.test/x' });
    expect((await act(first, r.token, 'checkout', body).expect(200)).body.id).toBe(page.body.id);
    expect(start).toHaveBeenCalledTimes(1);

    await act(first, r.token, 'pay', { idempotencyKey: uniq('pay-key-') }).expect(200);
    await callback(first, pushesTo(r.phone)[0].checkoutRequestId, r.phone, PRICE);
    const verify = jest.spyOn(ADAPTERS.pesapal, 'verify').mockResolvedValue({ state: 'paid', currency: 'KES', amount: PRICE, receipt: 'PESTWICE01', paidAt: new Date() });
    await ctx.http().get(`/webhooks/gateways/${hook}`).query({ OrderTrackingId: `trk-${hook}` }).expect(200);
    verify.mockRestore();
    start.mockRestore();
    expect(await credit(r.customerId)).toBe(PRICE);
    expect((await invoicesOf(r.customerId)).filter((i) => i.status === 'paid')).toHaveLength(1);
  });

  it('credit added by staff settles without a payment: the sweep notices', async () => {
    const r = await booked(a);
    await finish(a, r);
    await work();
    await ctx.http().post(`/customers/${r.customerId}/credit`).set(auth(a.ownerToken)).send({ amount: PRICE, note: 'Paid cash at the shop' }).expect(201);
    expect((await sub(r.customerId)).status).toBe('active');
    expect((await row(r.id)).status).toBe('installed');
    await money().sweep();
    expect((await row(r.id)).status).toBe('connected');
  });

  // ---------------------------------------------------------------- closing and money

  it('cancelling a booked request also cancels its job and withdraws the bill; late money stays as credit', async () => {
    const r = await booked(first);
    await act(first, r.token, 'pay', { idempotencyKey: uniq('pay-key-') }).expect(200);
    expect((await staff(first, r.id, 'cancel', { reason: 'Moved away' }).expect(409)).body.error).toBe('PAYMENT_IN_PROGRESS');
    await ctx.admin.query(`update payments set expires_at = now() - interval '1 minute' where customer_id = $1`, [r.customerId]);
    expect((await staff(first, r.id, 'cancel', { reason: 'Moved away' }).expect(200)).body).toMatchObject({ status: 'cancelled', jobStatus: 'cancelled', closeReason: 'Moved away' });
    expect(await invoicesOf(r.customerId)).toEqual([{ status: 'void', amount: PRICE }]);

    await callback(first, pushesTo(r.phone)[0].checkoutRequestId, r.phone, PRICE);
    await money().sweep();
    expect(await credit(r.customerId)).toBe(PRICE);
    expect((await sub(r.customerId)).expires_at).toBeNull();
    expect((await row(r.id)).status).toBe('cancelled');
    const page = (await track(first, r.token).expect(200)).body as Json;
    expect(page).toMatchObject({ status: 'cancelled', payment: null });
    expect(page.closeReason).not.toContain('Moved');
    await act(first, r.token, 'pay', { idempotencyKey: uniq('pay-key-') }).expect(409);

    // Opened and booked again, their own money covers it: no second payment.
    await staff(first, r.id, 'reopen').expect(200);
    expect((await staff(first, r.id, 'book').expect(200)).body).toMatchObject({ customerId: r.customerId, status: 'booked', paidAt: expect.any(String), amountDue: null });
    expect(await credit(r.customerId)).toBe(0);
    expect(pushesTo(r.phone)).toHaveLength(1);
    expect(sms(r.phone).some((m) => m.includes('KES 0'))).toBe(false);
  });

  it('money left from before covers the package after a visit nobody signed for', async () => {
    const r = await booked(a);
    await staff(a, r.id, 'cancel', { reason: 'Not now' }).expect(200);
    await paybill(a, r.account, r.phone, PRICE);
    await staff(a, r.id, 'reopen').expect(200);
    const again = (await staff(a, r.id, 'book').expect(200)).body as Json;
    expect(again).toMatchObject({ status: 'booked', amountDue: 0, paidAt: null });
    const owner = (await ctx.admin.query('select id from staff_users where tenant_id = $1 and lower(email) = $2', [a.tenantId, a.ownerEmail])).rows[0].id as string;
    await ctx.http().patch(`/jobs/${again.jobId}`).set(auth(a.ownerToken)).send({ assigneeId: owner }).expect(200);
    await finish(a, { jobId: again.jobId as string, phone: r.phone }, false);
    await work();
    expect((await row(r.id)).status).toBe('connected');
    expect(pushesTo(r.phone)).toHaveLength(0);
    expect(await credit(r.customerId)).toBe(0);
  });

  it('refuses to close a request that is paid, or installed with money received', async () => {
    const r = await booked(first);
    await paybill(first, r.account, r.phone, PRICE);
    const no = await staff(first, r.id, 'cancel', { reason: 'Mistake' }).expect(409);
    expect(no.body).toMatchObject({ error: 'REQUEST_PAID', message: expect.stringMatching(/refund/) });

    const part = await booked(a);
    await finish(a, part, false);
    await work();
    await paybill(a, part.account, part.phone, 500);
    expect((await staff(a, part.id, 'cancel', { reason: 'Mistake' }).expect(409)).body.error).toBe('REQUEST_PAID');
  });

  it('cancel and pay at the same moment never leave both', async () => {
    const r = await booked(first);
    const [pay, cancel] = await Promise.all([act(first, r.token, 'pay', { idempotencyKey: uniq('race-key-') }), staff(first, r.id, 'cancel', { reason: 'Race' })]);
    expect([pay.status, cancel.status].sort()).toEqual([200, 409]);
  });

  it('a deleted customer ends the request', async () => {
    const r = await booked(a);
    await ctx.http().delete(`/customers/${r.customerId}`).set(auth(a.ownerToken));
    expect((await row(r.id)).status).toBe('cancelled');
    expect((await track(a, r.token).expect(200)).body.payment).toBeNull();
  });

  // ---------------------------------------------------------------- privacy

  it('links stop after 30 days, and old requests are erased with the invite details', async () => {
    const inviter = await inviteCode(a);
    const old = await ask(a, { code: inviter.code });
    const kept = await booked(a);
    await staff(a, old.id, 'cancel', { reason: 'No answer' }).expect(200);
    await ctx.admin.query(`update connection_requests set closed_at = now() - interval '31 days' where id = $1`, [old.id]);
    await track(a, old.token).expect(404);

    const referralId = (await row(old.id)).referral_id as string;
    await ctx.admin.query(`update connection_requests set updated_at = now() - interval '89 days' where id = $1`, [old.id]);
    await ctx.app.get(RetentionService).run();
    expect(await row(old.id)).toBeDefined();
    await ctx.admin.query(`update connection_requests set updated_at = now() - interval '91 days' where id = any($1)`, [[old.id, kept.id]]);
    await ctx.app.get(RetentionService).run();
    expect(await row(old.id)).toBeUndefined();
    expect(await row(kept.id)).toBeDefined();
    expect((await ctx.admin.query('select referee_name n, referee_phone p, referee_email e from referrals where id = $1', [referralId])).rows[0]).toEqual({ n: null, p: null, e: null });
  });
});
