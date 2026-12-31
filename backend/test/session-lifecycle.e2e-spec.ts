import type { Response as HttpResponse } from 'supertest';
import { SessionService } from '../src/auth/session.service';
import { CustomDomainsService } from '../src/tenancy/custom-domains.service';
import { auth, createCustomer, createTestContext, inviteStaff, PASSWORD, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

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
    const res = await browser.post('/auth/otp/verify', { identifier: c.phone, code: ctx.sms.lastCodeFor(c.phone) }, { 'X-Tenant-Slug': t.slug });
    expect(res.status).toBe(200);
    return { browser, customer: c, token: res.body.accessToken as string };
  };
  const works = async (token: string) => (await ctx.http().get('/me').set(auth(token))).status;
  /** Moves everything recorded about this person's sessions into the past. */
  const later = (principalId: string, interval: string) =>
    ctx.admin.query(
      `update sessions set created_at = created_at - $2::interval, revoked_at = revoked_at - $2::interval, last_used_at = last_used_at - $2::interval, expires_at = expires_at - $2::interval where principal_id = $1`,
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

    it('opening the app again after 29 days still works, and after 31 days does not', async () => {
      const { browser, customer } = await signIn(a);
      await later(customer.id, '29 days');
      const res = await browser.refresh();
      expect(res.status).toBe(200);
      const days = Number(/Max-Age=(\d+)/i.exec((res.headers['set-cookie'] as unknown as string[])[0])?.[1]) / 86_400;
      expect(days).toBeGreaterThan(29);
      await later(customer.id, '31 days');
      expect((await browser.refresh()).status).toBe(401);
      expect(browser.jar.size).toBe(0);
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
