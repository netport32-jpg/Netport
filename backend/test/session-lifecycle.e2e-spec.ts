import type { Response as HttpResponse } from 'supertest';
import { SessionService } from '../src/auth/session.service';
import { CustomDomainsService } from '../src/tenancy/custom-domains.service';
import { auth, createCustomer, createTestContext, inviteStaff, nextTotp, PASSWORD, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

/** A browser's cookies for the API: keeps what was set, drops what was cleared, sends the rest. */
class Browser {
  readonly jar = new Map<string, string>();
  constructor(
    private readonly ctx: TestContext,
    private readonly origin = 'http://localhost:8080',
  ) {}
  /** The same browser open on another address: one set of cookies. */
  at(origin: string): Browser {
    const other = new Browser(this.ctx, origin);
    (other as { jar: Map<string, string> }).jar = this.jar;
    return other;
  }
  take(res: HttpResponse) {
    for (const line of (res.headers['set-cookie'] as unknown as string[] | undefined) ?? []) {
      const [pair] = line.split(';');
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
      if (/expires=thu, 01 jan 1970/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return res;
  }
  /** Sends without keeping the answer: what the network does when the reply is lost. */
  send(path: string, body: object = {}, headers: Record<string, string> = {}) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    return this.ctx.http().post(path).set('Origin', this.origin).set('Cookie', cookie).set(headers).send(body);
  }
  async post(path: string, body: object = {}, headers: Record<string, string> = {}) {
    return this.take(await this.send(path, body, headers));
  }
  refresh = () => this.post('/auth/refresh');
}

describe('staying signed in and signing out', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(() => ctx.close());

  const signIn = async (t: TenantFixture, browser = new Browser(ctx), customer?: { id: string; phone: string }) => {
    const c = customer ?? (await createCustomer(ctx, t));
    await ctx.http().post('/auth/otp/request').set('X-Tenant-Slug', t.slug).send({ identifier: c.phone }).expect(200);
    const res = await browser.post('/auth/otp/verify', { identifier: c.phone, code: await ctx.sms.codeFor(c.phone) }, { 'X-Tenant-Slug': t.slug });
    expect(res.status).toBe(200);
    return { browser, customer: c, token: res.body.accessToken as string };
  };
  const works = async (token: string) => (await ctx.http().get('/me').set(auth(token))).status;
  /** Moves everything recorded about this person's sessions into the past. */
  const later = (principalId: string, interval: string) =>
    ctx.admin.query(
      `update sessions set created_at = created_at - $2::interval, revoked_at = revoked_at - $2::interval, last_used_at = last_used_at - $2::interval, expires_at = expires_at - $2::interval,
         signed_in_at = signed_in_at - $2::interval, last_activity_at = last_activity_at - $2::interval where principal_id = $1`,
      [principalId, interval],
    );
  const live = async (principalId: string) =>
    (await ctx.admin.query<{ n: number }>('select count(*)::int n from sessions where principal_id = $1 and revoked_at is null and expires_at > now()', [principalId])).rows[0].n;

  describe('renewing', () => {
    it('two tabs renewing at the same moment both stay signed in', async () => {
      const { browser } = await signIn(a);
      const both = await Promise.all([browser.send('/auth/refresh'), browser.send('/auth/refresh')]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      for (const r of both) expect(await works(r.body.accessToken as string)).toBe(200);
      // Whichever answer the browser kept last, the session goes on.
      both.forEach((r) => browser.take(r));
      expect((await browser.refresh()).status).toBe(200);
    });

    it('the device list still shows one sign-in after two tabs renewed together', async () => {
      const { browser } = await signIn(a);
      const [one] = await Promise.all([browser.send('/auth/refresh'), browser.send('/auth/refresh')]);
      const list = await ctx.http().get('/auth/sessions').set(auth(one.body.accessToken as string)).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0].current).toBe(true);
    });

    it('a renewal whose answer never arrived can be asked again, even much later', async () => {
      const { browser, customer } = await signIn(a);
      expect((await browser.send('/auth/refresh')).status).toBe(200); // lost on the way back
      await later(customer.id, '3 hours');
      const again = await browser.refresh();
      expect(again.status).toBe(200);
      expect(await works(again.body.accessToken as string)).toBe(200);
      expect(await live(customer.id)).toBe(1);
      expect((await browser.refresh()).status).toBe(200);
    });

    it('using an old token after its replacement was used ends the whole sign-in', async () => {
      const { browser, customer } = await signIn(a);
      const old = new Map(browser.jar);
      const next = await browser.refresh();
      expect(await works(next.body.accessToken as string)).toBe(200);
      await later(customer.id, '1 minute');
      const copy = new Browser(ctx);
      old.forEach((v, k) => copy.jar.set(k, v));
      expect((await copy.refresh()).status).toBe(401);
      expect(await works(next.body.accessToken as string)).toBe(401);
      expect((await browser.refresh()).status).toBe(401);
      expect(await live(customer.id)).toBe(0);
    });

    it('two holders of the same sign-in cannot both go on: the second one ends it', async () => {
      const { browser, customer } = await signIn(a);
      const copy = new Browser(ctx);
      browser.jar.forEach((v, k) => copy.jar.set(k, v));
      await Promise.all([browser.refresh(), copy.refresh()]);
      expect((await browser.refresh()).status).toBe(200);
      await later(customer.id, '1 minute');
      expect((await copy.refresh()).status).toBe(401);
      expect(await live(customer.id)).toBe(0);
    });

    it('a server fault while renewing keeps the cookie, so the next try works', async () => {
      const { browser } = await signIn(a);
      const spy = jest.spyOn(ctx.app.get(SessionService), 'refresh').mockRejectedValueOnce(new Error('database restarting'));
      const failed = await browser.refresh();
      spy.mockRestore();
      expect(failed.status).toBe(500);
      expect(failed.headers['set-cookie']).toBeUndefined();
      expect((await browser.refresh()).status).toBe(200);
    });

    it('a customer stays signed in for 90 days without opening the app in between, and not after that', async () => {
      const { browser, customer } = await signIn(a);
      await later(customer.id, '89 days');
      const res = await browser.refresh();
      expect(res.status).toBe(200);
      expect(res.body.limits).toBeUndefined(); // no countdown for customers
      const days = Number(/Max-Age=(\d+)/i.exec((res.headers['set-cookie'] as unknown as string[])[0])?.[1]) / 86_400;
      expect(days).toBeGreaterThan(0.9);
      expect(days).toBeLessThan(1.1);
      await later(customer.id, '2 days');
      expect((await browser.refresh()).status).toBe(401);
      expect(browser.jar.size).toBe(0);
    });
  });

  describe('automatic sign-out', () => {
    const staffSignIn = async () => {
      const staff = await inviteStaff(ctx, a, 'customer_service');
      const browser = new Browser(ctx);
      const res = await browser.post('/auth/staff/login', { email: staff.email, password: PASSWORD, tenantSlug: a.slug });
      expect(res.status).toBe(200);
      return { ...staff, browser, token: res.body.accessToken as string, limits: res.body.limits as { idleSeconds: number; idleLeft: number; maxLeft: number } };
    };
    const ownerSignIn = async () => {
      const email = `${uniq('owner')}@example.test`;
      const id = (
        await ctx.admin.query<{ id: string }>(`insert into platform_users (email, full_name, password_hash, mfa_grace_until) select $1, 'Platform Person', password_hash, now() + interval '7 days' from staff_users where email = $2 returning id`, [email, a.ownerEmail])
      ).rows[0].id;
      const browser = new Browser(ctx);
      // The platform team always has a second step.
      const { challenge } = (await browser.post('/auth/platform/login', { email, password: PASSWORD })).body as { challenge: string };
      const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200);
      const done = await browser.post('/auth/login/enroll/totp/confirm', { challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret as string) });
      const body = done.body;
      expect(body.accessToken).toBeDefined();
      return { id, browser, token: body.accessToken as string, limits: body.limits as { idleSeconds: number; maxLeft: number } };
    };
    const activity = (token: string, ago = 0) => ctx.http().post('/auth/activity').set(auth(token)).send({ ago });
    const me = async (token: string) => (await ctx.http().get('/auth/me').set(auth(token))).status;

    it('ISP staff: 30 minutes without activity, and polling or renewing is not activity', async () => {
      const { id, browser, token, limits } = await staffSignIn();
      expect(limits.idleSeconds).toBe(1800);
      expect(limits.maxLeft).toBeGreaterThan(86_300);
      await later(id, '20 minutes');
      expect(await me(token)).toBe(200);
      const renewed = await browser.refresh();
      expect(renewed.status).toBe(200);
      expect(renewed.body.limits.idleLeft).toBeLessThanOrEqual(600);
      await later(id, '11 minutes');
      // The access token is still within its own 15 minutes: the server refuses it anyway.
      expect(await me(renewed.body.accessToken as string)).toBe(401);
      const over = await browser.refresh();
      expect(over.status).toBe(401);
      expect(over.body.error).toBe('SESSION_IDLE');
      expect(browser.jar.size).toBe(0);
      const ended = await ctx.admin.query('select 1 from sessions where principal_id = $1 and revoked_reason = $2', [id, 'idle']);
      expect(ended.rows.length).toBeGreaterThan(0);
    });

    it('activity keeps them signed in, until 24 hours after signing in', async () => {
      const { id, browser } = await staffSignIn();
      let token = '';
      for (let i = 0; i < 4; i++) {
        token = (await browser.refresh()).body.accessToken as string;
        const res = await activity(token);
        expect(res.status).toBe(200);
        expect(res.body.idleLeft).toBeGreaterThan(1790);
        await later(id, '25 minutes');
      }
      expect((await browser.refresh()).status).toBe(200);
      await ctx.admin.query(`update sessions set signed_in_at = now() - interval '24 hours 1 minute', last_activity_at = now() where principal_id = $1`, [id]);
      expect(await me(token)).toBe(401);
      expect((await browser.refresh()).body.error).toBe('SESSION_TOO_LONG');
    });

    it('the platform team: 15 minutes, and 12 hours at most', async () => {
      const idle = await ownerSignIn();
      expect(idle.limits.idleSeconds).toBe(900);
      expect(idle.limits.maxLeft).toBeLessThanOrEqual(43_200);
      await later(idle.id, '16 minutes');
      expect(await me(idle.token)).toBe(401);
      expect((await idle.browser.refresh()).body.error).toBe('SESSION_IDLE');
      const long = await ownerSignIn();
      await ctx.admin.query(`update sessions set signed_in_at = now() - interval '12 hours 1 minute', last_activity_at = now() where principal_id = $1`, [long.id]);
      expect((await long.browser.refresh()).body.error).toBe('SESSION_TOO_LONG');
    });

    it('a report says when the person was last there, never moves the clock back, and cannot revive an ended sign-in', async () => {
      const { id, token } = await staffSignIn();
      await later(id, '10 minutes');
      const old = await activity(token, 300);
      expect(old.body.idleLeft).toBeLessThanOrEqual(1500);
      expect(old.body.idleLeft).toBeGreaterThan(1490);
      const older = await activity(token, 3000);
      expect(older.body.idleLeft).toBeGreaterThan(1490);
      expect((await activity(token, -5)).status).toBe(400);
      await later(id, '31 minutes');
      expect((await activity(token)).status).toBe(401);
      expect(await me(token)).toBe(401);
    });

    it('asking how long is left is not activity', async () => {
      const { id, token } = await staffSignIn();
      await later(id, '29 minutes');
      const res = await ctx.http().get('/auth/activity').set(auth(token)).expect(200);
      expect(res.body.idleLeft).toBeLessThanOrEqual(60);
      await later(id, '2 minutes');
      expect(await me(token)).toBe(401);
    });

    it('a report arriving while another tab renews is not lost', async () => {
      const { id, browser, token } = await staffSignIn();
      await later(id, '20 minutes');
      const [renewed] = await Promise.all([browser.send('/auth/refresh'), activity(token)]);
      browser.take(renewed);
      const next = await browser.refresh();
      expect(next.body.limits.idleLeft).toBeGreaterThan(1750);
    });

    it('a sign-in from before this release goes on, and its clock starts when the new page first asks', async () => {
      const { id, browser, token } = await staffSignIn();
      // What the migration leaves on existing rows.
      await ctx.admin.query('update sessions set last_activity_at = null where principal_id = $1', [id]);
      await later(id, '2 hours');
      expect(await me(token)).toBe(200);
      const renewed = await browser.refresh();
      expect(renewed.status).toBe(200);
      expect(await me(renewed.body.accessToken as string)).toBe(200);
      const first = await ctx.http().get('/auth/activity').set(auth(renewed.body.accessToken as string)).expect(200);
      expect(first.body.idleLeft).toBeGreaterThan(1790);
      await later(id, '31 minutes');
      expect((await browser.refresh()).body.error).toBe('SESSION_IDLE');
      // Signing in again works: no loop.
      expect((await browser.post('/auth/staff/login', { email: (await ctx.admin.query<{ email: string }>('select email from staff_users where id = $1', [id])).rows[0].email, password: PASSWORD, tenantSlug: a.slug })).status).toBe(200);
      expect((await browser.refresh()).status).toBe(200);
    });

    it('a device whose time is up is not in the device list', async () => {
      const first = await staffSignIn();
      await later(first.id, '31 minutes');
      const second = new Browser(ctx);
      const res = await second.post('/auth/staff/login', { email: first.email, password: PASSWORD, tenantSlug: a.slug });
      const list = await ctx.http().get('/auth/sessions').set(auth(res.body.accessToken as string)).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0].current).toBe(true);
    });

    it('customers cannot report activity, and have no idle limit', async () => {
      const { browser, customer, token } = await signIn(a);
      expect((await activity(token)).status).toBe(403);
      await later(customer.id, '3 days');
      expect(await works((await browser.refresh()).body.accessToken as string)).toBe(200);
    });
  });

  describe('customers and their devices', () => {
    it('see when each was last used, not only when they signed in', async () => {
      const { browser, customer } = await signIn(a);
      await later(customer.id, '5 days');
      const token = (await browser.refresh()).body.accessToken as string;
      const [d] = (await ctx.http().get('/auth/sessions').set(auth(token)).expect(200)).body.data as { signedInAt: string; lastUsedAt: string }[];
      expect(Date.now() - Date.parse(d.lastUsedAt)).toBeLessThan(60_000);
      expect(Date.now() - Date.parse(d.signedInAt)).toBeGreaterThan(4 * 86_400_000);
    });

    it('see them, sign one out, and cannot touch those of somebody else', async () => {
      const mine = await signIn(a);
      const phone = await signIn(a, new Browser(ctx), mine.customer);
      const other = await signIn(a);
      const list = (await ctx.http().get('/auth/sessions').set(auth(mine.token)).expect(200)).body.data as { id: string; current: boolean }[];
      expect(list).toHaveLength(2);
      const theirs = (await ctx.http().get('/auth/sessions').set(auth(other.token)).expect(200)).body.data as { id: string }[];
      await ctx.http().delete(`/auth/sessions/${theirs[0].id}`).set(auth(mine.token));
      expect((await other.browser.refresh()).status).toBe(200);
      await ctx.http().delete(`/auth/sessions/${list.find((d) => !d.current)!.id}`).set(auth(mine.token)).expect(200);
      expect((await phone.browser.refresh()).status).toBe(401);
      expect((await mine.browser.refresh()).status).toBe(200);
    });
  });

  describe('signing out', () => {
    it('ends the session on the server: neither the cookie nor the access token works again', async () => {
      const { browser, customer, token } = await signIn(a);
      const before = new Map(browser.jar);
      expect((await browser.post('/auth/logout')).status).toBe(200);
      expect(await works(token)).toBe(401);
      expect((await browser.refresh()).status).toBe(401);
      const copy = new Browser(ctx);
      before.forEach((v, k) => copy.jar.set(k, v));
      expect((await copy.refresh()).status).toBe(401);
      expect(await live(customer.id)).toBe(0);
    });

    it('a renewal at the same moment does not bring the session back', async () => {
      for (let i = 0; i < 8; i++) {
        const { browser, customer } = await signIn(a);
        await Promise.all([browser.send('/auth/refresh'), browser.send('/auth/logout'), browser.send('/auth/refresh')]);
        // A renewal that comes after the sign-out is refused as well.
        expect((await browser.send('/auth/refresh')).status).toBe(401);
        expect(await live(customer.id)).toBe(0);
      }
    });
  });

  describe('changes that end sessions', () => {
    it('changing the password ends the other devices and keeps this one', async () => {
      const staff = await inviteStaff(ctx, a, 'customer_service');
      const [here, there] = [new Browser(ctx), new Browser(ctx)];
      const signInStaff = (x: Browser) => x.post('/auth/staff/login', { email: staff.email, password: PASSWORD, tenantSlug: a.slug });
      const mine = await signInStaff(here);
      await signInStaff(there);
      const changed = await here.post('/auth/password/change', { currentPassword: PASSWORD, newPassword: 'Another-Horse-Battery-8' }, auth(mine.body.accessToken as string));
      expect(changed.status).toBe(200);
      expect((await there.refresh()).status).toBe(401);
      expect((await here.refresh()).status).toBe(200);
    });

    it('signing out the other devices keeps this one', async () => {
      const { browser, customer, token } = await signIn(a);
      const other = await signIn(a, new Browser(ctx), customer);
      const res = await browser.post('/auth/sessions/revoke-others', {}, auth(token));
      expect(res.body.revoked).toBe(1);
      expect((await other.browser.refresh()).status).toBe(401);
      expect((await browser.refresh()).status).toBe(200);
    });

    it('suspending a staff member ends their session at once', async () => {
      const staff = await inviteStaff(ctx, a, 'customer_service');
      const browser = new Browser(ctx);
      const mine = await browser.post('/auth/staff/login', { email: staff.email, password: PASSWORD, tenantSlug: a.slug });
      await ctx.http().post(`/staff/${staff.id}/status`).set(auth(a.ownerToken)).send({ status: 'suspended' }).expect(201);
      expect((await ctx.http().get('/auth/me').set(auth(mine.body.accessToken as string))).status).toBe(401);
      expect((await browser.refresh()).status).toBe(401);
    });

    it('a customer whose account was deleted cannot renew', async () => {
      const { browser, customer } = await signIn(a);
      await ctx.admin.query('update customers set deleted_at = now() where id = $1', [customer.id]);
      expect((await browser.refresh()).status).toBe(401);
      expect(await live(customer.id)).toBe(0);
    });
  });

  describe('one browser, more than one address', () => {
    const address = async (t: TenantFixture) => {
      const host = `${uniq('portal')}.isp-address.co.ke`;
      await ctx.admin.query(`insert into custom_domains (tenant_id, hostname, status, verified_at) values ($1, $2, 'active', now())`, [t.tenantId, host]);
      await ctx.app.get(CustomDomainsService).refreshActiveCache();
      return `http://${host}`;
    };

    it("signing in at an ISP's address does not end the sign-in on NetPort's own address", async () => {
      const staff = await inviteStaff(ctx, a, 'customer_service');
      const main = new Browser(ctx);
      await main.post('/auth/staff/login', { email: staff.email, password: PASSWORD, tenantSlug: a.slug });
      const portal = main.at(await address(a));
      const { customer } = await signIn(a, portal);

      const console_ = await main.refresh();
      expect(console_.body.user?.id).toBe(staff.id);
      expect((await portal.refresh()).body.user?.id).toBe(customer.id);

      // Signing out of the portal leaves the console signed in, and the portal does not pick it up.
      await portal.post('/auth/logout');
      expect((await portal.refresh()).status).toBe(401);
      expect((await main.refresh()).body.user?.id).toBe(staff.id);
    });

    it("customers of two ISPs each keep their own session, never on the other's address", async () => {
      const first = await signIn(a, new Browser(ctx, await address(a)));
      const second = await signIn(b, first.browser.at(await address(b)));
      expect((await first.browser.refresh()).body.user?.id).toBe(first.customer.id);
      expect((await second.browser.refresh()).body.user?.id).toBe(second.customer.id);
      await second.browser.post('/auth/logout');
      expect((await second.browser.refresh()).status).toBe(401);
      expect((await first.browser.refresh()).status).toBe(200);
    });

    it("a session signed in on NetPort's address before this still works on its ISP's address", async () => {
      const { browser, customer } = await signIn(a);
      const portal = browser.at(await address(a));
      expect((await portal.refresh()).body.user?.id).toBe(customer.id);
      await portal.post('/auth/logout');
      expect((await portal.refresh()).status).toBe(401);
      expect(await live(customer.id)).toBe(0);
      expect((await browser.at(await address(b)).refresh()).status).toBe(401);
    });
  });
});
