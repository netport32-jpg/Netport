import type { AddressInfo } from 'node:net';
import { CustomDomainsService } from '../src/tenancy/custom-domains.service';
import { LiveService } from '../src/workspace/live.service';
import { auth, createCustomer, createTestContext, PASSWORD, receipt, setupTenant, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

const PRICE = 1500;
jest.setTimeout(120_000);

/** Suspended for not paying: may sign in, only to see what they owe and pay. Any other suspension: not at all. */
describe('customers suspended for not paying', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: PRICE });
    other = await setupTenant(ctx);
  });
  afterAll(() => ctx?.close());

  type Customer = Awaited<ReturnType<typeof createCustomer>>;
  type Reason = 'non_payment' | 'abuse' | 'other' | null;
  const BLOCKED: Reason[] = ['abuse', 'other', null];

  const linkFor = (phone: string, path: string) => {
    const sent = ctx.sms.sent.filter((m) => m.to === phone && m.message.includes(path)).at(-1)!.message;
    return decodeURIComponent(/token=([^&\s]+)/.exec(sent)![1]);
  };
  const at = (path: string, body: object, slug = t.slug) => ctx.http().post(path).set('X-Tenant-Slug', slug).send(body);
  const setStatus = async (c: Customer, body: object) => {
    const res = await ctx.http().patch(`/customers/${c.id}/status`).set(auth(t.ownerToken)).send(body);
    expect([res.status, res.body.error]).toEqual([200, undefined]);
  };
  async function suspend(c: Customer, reason: Reason) {
    await setStatus(c, { status: 'suspended', suspensionReason: reason ?? 'other' });
    // Suspended before reasons were recorded.
    if (!reason) await ctx.admin.query('update customers set suspension_reason = null where id = $1', [c.id]);
  }
  /** Paid for a month, with a password. */
  async function customer() {
    const c = await createCustomer(ctx, t, t.planId);
    await ctx.admin.query(`update subscriptions set status = 'active', started_at = now() - interval '10 days', expires_at = now() + interval '20 days' where customer_id = $1`, [c.id]);
    await at('/auth/subscriber/set-password', { token: linkFor(c.phone, 'set-password'), password: PASSWORD }).expect(200);
    return c;
  }
  const expire = (c: Customer) => ctx.admin.query(`update subscriptions set expires_at = now() - interval '3 days' where customer_id = $1`, [c.id]);
  const code = async (c: Customer) => {
    await at('/auth/otp/request', { identifier: c.phone }).expect(200);
    return await ctx.sms.codeFor(c.phone);
  };
  const resetLink = async (c: Customer) => {
    await at('/auth/subscriber/forgot-password', { identifier: c.phone }).expect(200);
    return linkFor(c.phone, 'reset-password');
  };
  const get = (path: string, token: string) => ctx.http().get(path).set(auth(token));
  const status = async (c: Customer) => (await ctx.admin.query('select status from customers where id = $1', [c.id])).rows[0].status as string;
  const paybill = (c: Customer, amount: number) =>
    ctx
      .http()
      .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
      .send({ TransactionType: 'Pay Bill', TransID: receipt(), TransTime: '20261123101500', TransAmount: String(amount), BusinessShortCode: t.shortcode, BillRefNumber: c.accountNumber, MSISDN: c.phone, FirstName: 'JANE' })
      .expect(200);
  const restores = async (c: Customer) => (await ctx.admin.query(`select count(*)::int n from access_commands where customer_id = $1 and action = 'restore' and created_at > now() - interval '1 hour'`, [c.id])).rows[0].n as number;

  describe('signing in', () => {
    it('not paid: password, code, reset link and set-password link all work, and say "only to pay"', async () => {
      const c = await customer();
      await suspend(c, 'non_payment');
      const password = await at('/auth/subscriber/login', { identifier: c.phone, password: PASSWORD }).expect(200);
      expect(password.body).toMatchObject({ role: 'subscriber', payOnly: true });
      const otp = await at('/auth/otp/verify', { identifier: c.phone, code: await code(c) }).expect(200);
      expect(otp.body.payOnly).toBe(true);
      await at('/auth/subscriber/reset-password', { token: await resetLink(c), password: 'Another-Horse-Battery-4' }).expect(200);
      await at('/auth/subscriber/login', { identifier: c.phone, password: 'Another-Horse-Battery-4' }).expect(200);

      const fresh = await createCustomer(ctx, t, t.planId);
      await suspend(fresh, 'non_payment');
      const set = await at('/auth/subscriber/set-password', { token: linkFor(fresh.phone, 'set-password'), password: PASSWORD }).expect(200);
      expect(set.body.payOnly).toBe(true);
    });

    it.each(BLOCKED)('suspended for %s: refused on every way in, with no session', async (reason) => {
      const c = await customer();
      const reset = await resetLink(c);
      await suspend(c, reason);
      const says = async (r: ReturnType<typeof at>) => {
        const res = await r.expect(403);
        expect(res.body.error).toBe('ACCOUNT_SUSPENDED');
        expect(res.headers['set-cookie']).toBeUndefined();
      };
      await says(at('/auth/subscriber/login', { identifier: c.phone, password: PASSWORD }));
      const otp = await code(c);
      await says(at('/auth/otp/verify', { identifier: c.phone, code: otp }));
      // The code is used up all the same.
      await at('/auth/otp/verify', { identifier: c.phone, code: otp }).expect(400);
      await says(at('/auth/subscriber/reset-password', { token: reset, password: 'Another-Horse-Battery-4' }));
      const fresh = await createCustomer(ctx, t, t.planId);
      await suspend(fresh, reason);
      await says(at('/auth/subscriber/set-password', { token: linkFor(fresh.phone, 'set-password'), password: PASSWORD }));
      expect((await ctx.admin.query(`select count(*)::int n from sessions where principal_id = any($1) and revoked_at is null`, [[fresh.id]])).rows[0].n).toBe(0);

      // Nothing was changed or used up: once lifted, the old password and the unused link work.
      await setStatus(c, { status: 'active' });
      await at('/auth/subscriber/login', { identifier: c.phone, password: PASSWORD }).expect(200);
      await at('/auth/subscriber/reset-password', { token: reset, password: 'Another-Horse-Battery-4' }).expect(200);
    });

    it("the same on the ISP's own address", async () => {
      const c = await customer();
      const own = `${uniq('portal')}.isp-address.co.ke`;
      await ctx.admin.query(`insert into custom_domains (tenant_id, hostname, status, verified_at) values ($1, $2, 'active', now())`, [t.tenantId, own]);
      await ctx.app.get(CustomDomainsService).refreshActiveCache();
      const signIn = () => ctx.http().post('/auth/subscriber/login').set('X-Tenant-Host', own).set('Origin', `http://${own}`).send({ identifier: c.phone, password: PASSWORD });
      await suspend(c, 'non_payment');
      const res = await signIn();
      expect([res.status, res.body.payOnly]).toEqual([200, true]);
      await suspend(c, 'abuse');
      const no = await signIn();
      expect([no.status, no.body.error]).toEqual([403, 'ACCOUNT_SUSPENDED']);
    });

    it('a stranger learns nothing: a blocked account answers like one that does not exist', async () => {
      const c = await customer();
      await suspend(c, 'abuse');
      for (const [path, body] of [
        ['/auth/subscriber/login', { password: 'Wrong-Horse-Battery-1' }],
        ['/auth/otp/request', {}],
        ['/auth/otp/verify', { code: '000000' }],
        ['/auth/subscriber/forgot-password', {}],
      ] as const) {
        const [known, unknown] = [await at(path, { identifier: c.phone, ...body }), await at(path, { identifier: '254799999999', ...body })];
        const plain = (r: typeof known) => ({ status: r.status, body: { ...r.body, requestId: undefined, timestamp: undefined } });
        expect(plain(known)).toEqual(plain(unknown));
        expect(JSON.stringify(known.body)).not.toMatch(/suspend/i);
      }
      // At another ISP the same phone and password are simply unknown.
      expect((await at('/auth/subscriber/login', { identifier: c.phone, password: PASSWORD }, other.slug).expect(401)).body.error).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('already signed in', () => {
    const signIn = async (c: Customer) => {
      const res = await at('/auth/subscriber/login', { identifier: c.phone, password: PASSWORD }).expect(200);
      const cookie = (res.headers['set-cookie'] as unknown as string[]).map((x) => x.split(';')[0]).join('; ');
      return { token: res.body.accessToken as string, cookie };
    };
    const renew = (cookie: string) => ctx.http().post('/auth/refresh').set('Origin', 'http://localhost:8080').set('Cookie', cookie).send({});

    it.each(BLOCKED)('suspended for %s: the open session stops, cannot be renewed and is told why', async (reason) => {
      const c = await customer();
      const s = await signIn(c);
      await get('/me', s.token).expect(200);
      await suspend(c, reason);
      await get('/me', s.token).expect(401);
      await get('/payments/00000000-0000-4000-8000-000000000000', s.token).expect(401);
      const res = await renew(s.cookie);
      expect([res.status, res.body.error]).toEqual([401, 'ACCOUNT_SUSPENDED']);
      // Ended for good, also after the suspension is lifted.
      await setStatus(c, { status: 'active' });
      expect((await renew(s.cookie)).status).toBe(401);
    });

    it('not paid: the open session goes on, only to pay, until the customer is restored', async () => {
      const c = await customer();
      const s = await signIn(c);
      await get('/me/devices', s.token).expect(200);
      await suspend(c, 'non_payment');
      expect((await get('/me/devices', s.token).expect(403)).body.error).toBe('PAY_ONLY');
      const renewed = await renew(s.cookie).expect(200);
      expect(renewed.body.payOnly).toBe(true);
      expect((await get('/auth/me', renewed.body.accessToken)).body.payOnly).toBe(true);
      // Changed to abuse while they are signed in to pay.
      await suspend(c, 'abuse');
      await get('/me/subscription', renewed.body.accessToken).expect(401);
      await suspend(c, 'non_payment');
      const again = await signIn(c);
      await setStatus(c, { status: 'active' });
      expect((await get('/auth/me', again.token)).body.payOnly).toBe(false);
      await get('/me/devices', again.token).expect(200);
    });
  });

  it('only to pay: bill, payment and support are open, everything else answers PAY_ONLY', async () => {
    const c = await customer();
    await expire(c);
    await suspend(c, 'non_payment');
    const token = await subscriberLogin(ctx, t, c.phone);
    const open = ['/auth/me', '/auth/sessions', '/me', '/me/subscription', '/me/invoices', '/me/payments', '/me/credit', '/me/payment-instructions', `/me/plan-change/quote?planId=${t.planId}`, '/plans', '/tenant/branding', '/tickets/categories', '/me/tickets'];
    for (const path of open) expect([path, (await get(path, token)).status]).toEqual([path, 200]);

    const id = '00000000-0000-4000-8000-000000000000';
    const shut: [string, string][] = [
      ['get', '/me/devices'], ['get', '/me/router'], ['get', '/me/usage'], ['get', '/me/vouchers'], ['get', '/me/campaigns'], ['get', '/me/referrals'], ['get', '/me/notifications'], ['get', '/me/connection-check'], ['get', '/me/statement'],
      ['patch', '/me'], ['patch', '/me/subscription'], ['post', '/me/subscription/pause'], ['post', '/me/subscription/resume'], ['post', '/me/plan-change/cancel'], ['post', '/me/location'], ['post', '/me/feedback'], ['post', '/me/router/reboot'],
      // Nearly the same address as an open one.
      ['post', '/me/payments'], ['get', '/me/payments/claim'], ['get', `/me/tickets/../devices`], ['delete', `/tickets/${id}`],
    ];
    for (const [method, path] of shut) {
      const res = await (ctx.http() as unknown as Record<string, (p: string) => ReturnType<typeof at>>)[method](path).set(auth(token)).send(method === 'get' ? undefined : {});
      // A route that does not exist answers 404 before any rule.
      expect([method, path, res.status === 404 ? 'PAY_ONLY' : res.body.error]).toEqual([method, path, 'PAY_ONLY']);
    }

    // Asking about the bill.
    type Category = { id: string; defaultPriority: string; template?: { fields?: { key: string; type: string; required?: boolean; options?: string[] }[] } | null };
    const [category] = (await get('/tickets/categories', token)).body.data as Category[];
    const templateData = Object.fromEntries((category.template?.fields ?? []).filter((x) => x.required).map((x) => [x.key, x.options?.[0] ?? (x.type === 'phone' ? c.phone : x.type === 'number' ? '1' : x.type === 'date' ? '2027-02-01' : 'I already paid')]));
    const ticket = await ctx.http().post('/tickets').set(auth(token)).send({ categoryId: category.id, templateData, description: 'I already paid this bill', priority: category.defaultPriority });
    expect([ticket.status, ticket.body.details]).toEqual([201, undefined]);
    await get(`/tickets/${ticket.body.id}`, token).expect(200);
    await ctx.http().post(`/tickets/${ticket.body.id}/comments`).set(auth(token)).send({ body: 'Code SAB123' }).expect(201);
  });

  describe('paying', () => {
    it('part of it leaves them suspended and only to pay; the rest turns everything back on', async () => {
      const c = await customer();
      await expire(c);
      await suspend(c, 'non_payment');
      const token = await subscriberLogin(ctx, t, c.phone);
      expect((await get('/me/payment-instructions', token)).body.leftToPay).toMatchObject({ amount: PRICE, dueNow: true });

      await paybill(c, 500);
      expect(await status(c)).toBe('suspended');
      expect(await restores(c)).toBe(0);
      expect((await get('/me/payment-instructions', token)).body.leftToPay.amount).toBe(PRICE - 500);
      await get('/me/devices', token).expect(403);

      // The rest with the prompt, as the page does.
      const pay = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('idem-'), planId: t.planId }).expect(201);
      expect(pay.body.amount).toBe(PRICE - 500);
      await get(`/payments/${pay.body.id}`, token).expect(200);
      const push = ctx.daraja.pushes.at(-1)!;
      await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(push.checkoutRequestId, { amount: push.amount, receipt: receipt(), phone: c.phone })).expect(200);
      expect(await status(c)).toBe('active');
      expect((await get('/auth/me', token)).body.payOnly).toBe(false);
      await get('/me/devices', token).expect(200);
      const sub = (await get('/me/subscription', token)).body;
      expect(JSON.stringify(sub)).toContain('"status":"active"');
    });

    it.each(['abuse', 'other'] as const)('never lifts a suspension for %s', async (reason) => {
      const c = await customer();
      await expire(c);
      await suspend(c, reason);
      await paybill(c, PRICE * 2);
      expect(await status(c)).toBe('suspended');
      expect(await restores(c)).toBe(0);
      expect((await at('/auth/subscriber/login', { identifier: c.phone, password: PASSWORD }).expect(403)).body.error).toBe('ACCOUNT_SUSPENDED');
    });
  });

  it('live updates end for a console that signed out, and go on for one that only renewed', async () => {
    const port = (ctx.app.getHttpServer().address() as AddressInfo).port;
    const live = ctx.app.get(LiveService);
    const sid = (JSON.parse(Buffer.from(t.ownerToken.split('.')[1], 'base64url').toString()) as { sid: string }).sid;
    const s = (await ctx.admin.query<{ id: string; family_id: string }>('select id, family_id from sessions where id = $1', [sid])).rows[0];
    const stop = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/live/stream`, { headers: auth(t.ownerToken), signal: stop.signal });
    expect(res.status).toBe(200);
    let over = false;
    const reading = (async () => {
      const reader = res.body!.getReader();
      while (!(await reader.read()).done);
      over = true;
    })().catch(() => undefined);
    const quiet = () => new Promise((r) => setTimeout(r, 300));
    try {
      await live.endSignedOut();
      await quiet();
      expect(over).toBe(false);

      // Renewed: this session was replaced by a newer one of the same sign-in.
      await ctx.admin.query(`insert into sessions (principal_type, principal_id, tenant_id, family_id, token_hash, expires_at, signed_in_at, last_activity_at)
        select principal_type, principal_id, tenant_id, family_id, $2, expires_at, signed_in_at, last_activity_at from sessions where id = $1`, [s.id, uniq('hash-')]);
      await ctx.admin.query(`update sessions set revoked_at = now(), revoked_reason = 'rotated' where id = $1`, [s.id]);
      await live.endSignedOut();
      await quiet();
      expect(over).toBe(false);

      await ctx.admin.query(`update sessions set revoked_at = now(), revoked_reason = 'logout' where family_id = $1 and revoked_at is null`, [s.family_id]);
      await live.endSignedOut();
      await reading;
      expect(over).toBe(true);
    } finally {
      stop.abort();
    }
  });
});
