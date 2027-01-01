import { env } from '../src/config/env';
import { RetentionService } from '../src/platform/retention.service';
import { CustomDomainsService } from '../src/tenancy/custom-domains.service';
import { auth, createCustomer, createTestContext, enrollAtSignIn, inviteStaff, PASSWORD, setupTenant, staffLogin, stepUp, subscriberLogin, tokenFromEmail, uniq, type TenantFixture, type TestContext } from './helpers';

/** Release 2: robot check, leaked and short passwords, locks, notices, two-step at once, page address. */
describe('sign-in hardening', () => {
  let ctx: TestContext;
  let isp: TenantFixture;
  const SITE = 'http://localhost:8080';
  const WRONG = 'Not-The-Password-1';
  let n = 0;
  /** A different visitor each time, so one test's guesses do not touch another's. */
  const ip = () => `41.90.${Math.floor(++n / 250)}.${(n % 250) + 1}`;
  const post = (path: string, body: object, from: string, headers: Record<string, string> = {}) =>
    ctx.http().post(path).set({ 'X-Forwarded-For': from, 'X-Tenant-Slug': isp.slug, ...headers }).send(body);
  const staff = (email: string, password: string, from: string) => post('/auth/staff/login', { email, password, tenantSlug: isp.slug }, from);
  const clean = (r: { status: number; body: Record<string, unknown> }) => ({ status: r.status, ...r.body, requestId: undefined });
  const mails = (to: string, subject: RegExp) => ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === to && subject.test(String(j.data.subject)));
  const settled = () => new Promise((r) => setTimeout(r, 150));

  beforeAll(async () => {
    ctx = await createTestContext();
    isp = await setupTenant(ctx);
  });
  afterAll(async () => ctx?.close());
  beforeEach(() => ctx.admin.query('truncate sign_in_guesses'));
  afterEach(() => {
    jest.restoreAllMocks();
    Object.assign(env, { CAPTCHA_PROVIDER: 'none', CAPTCHA_SECRET: undefined, CAPTCHA_SITE_KEY: undefined, CAPTCHA_HOSTS: [], PASSWORD_LEAK_CHECK: false });
  });

  describe('wrong passwords', () => {
    it('stop the address that guesses, not the real person, and give the same answer throughout', async () => {
      const person = await inviteStaff(ctx, isp, 'customer_service');
      const stranger = ip();
      ctx.queue.jobs.length = 0;
      const first = clean(await staff(person.email, WRONG, stranger));
      for (let i = 0; i < 4; i++) expect(clean(await staff(person.email, WRONG, stranger))).toEqual(first);
      // Even the right password, and the same words as for an email that does not exist.
      expect(clean(await staff(person.email, PASSWORD, stranger))).toEqual(first);
      expect(clean(await staff('nobody@example.test', WRONG, stranger))).toEqual(first);
      expect(first).toMatchObject({ status: 401, error: 'INVALID_CREDENTIALS', message: 'Incorrect email or password' });

      expect((await staff(person.email, PASSWORD, ip())).status).toBe(200);
      await settled();
      expect(mails(person.email, /paused after wrong passwords/)).toHaveLength(1);
    });

    it('sent at the same moment cannot pass the limit together', async () => {
      const person = await inviteStaff(ctx, isp, 'customer_service');
      const [one, two] = [ip(), ip()];
      await Promise.all(Array.from({ length: 16 }, (_, i) => staff(person.email, WRONG, i % 2 ? one : two)));
      const { rows } = await ctx.admin.query<{ n: number }>(`select count(*)::int n from audit_logs where target_id = $1 and action in ('security.login_failed', 'security.account_locked')`, [person.id]);
      expect(rows[0].n).toBe(10);
      expect((await staff(person.email, PASSWORD, one)).status).toBe(401);
      expect((await staff(person.email, PASSWORD, ip())).status).toBe(200);
    });

    it('from many addresses stop the account, except where the person signed in before; a reset opens it', async () => {
      const person = await inviteStaff(ctx, isp, 'customer_service');
      const home = ip();
      expect((await staff(person.email, PASSWORD, home)).status).toBe(200);
      for (let a = 0; a < 5; a++) {
        const from = ip();
        for (let i = 0; i < 4; i++) await staff(person.email, WRONG, from);
      }
      expect((await staff(person.email, PASSWORD, ip())).status).toBe(401);
      ctx.queue.jobs.length = 0;
      await post('/auth/password/forgot', { email: person.email, principal: 'staff' }, ip()).expect(200);
      const token = tokenFromEmail(ctx.queue, person.email, 'reset-password');
      expect((await staff(person.email, PASSWORD, home)).status).toBe(200);
      for (let a = 0; a < 5; a++) {
        const from = ip();
        for (let i = 0; i < 4; i++) await staff(person.email, WRONG, from);
      }
      await post('/auth/password/reset', { token, password: 'kikombe samaki dirisha' }, ip()).expect(200);
      expect((await staff(person.email, 'kikombe samaki dirisha', ip())).status).toBe(200);
      await settled();
      expect(mails(person.email, /password was changed/)).toHaveLength(1);
    });

    it('are not forgiven by an unconfirmed sign-up with the same email', async () => {
      const person = await inviteStaff(ctx, isp, 'customer_service');
      const attacker = ip();
      await post('/onboarding/signup', { companyName: 'Copycat', slug: uniq('copy'), ownerName: 'Copy Cat', ownerEmail: person.email, ownerPhone: '0712000999', password: 'attackers own words', acceptTerms: true }, attacker).expect(201);
      const any = (password: string) => ctx.http().post('/auth/staff/login').set('X-Forwarded-For', attacker).send({ email: person.email, password });
      for (let i = 0; i < 4; i++) expect((await any(WRONG)).status).toBe(401);
      expect((await any('attackers own words')).status).toBe(403);
      expect((await any(PASSWORD)).status).toBe(401);
    });

    it('limit customers and platform owners the same way', async () => {
      const c = await createCustomer(ctx, isp);
      const stranger = ip();
      const guess = (identifier: string) => post('/auth/subscriber/login', { identifier, password: WRONG }, stranger);
      const known = [];
      const unknown = [];
      for (let i = 0; i < 6; i++) {
        known.push(clean(await guess(c.phone)));
        unknown.push(clean(await guess('0799999999')));
      }
      expect(known).toEqual(unknown);
      const platform = [];
      for (let i = 0; i < 2; i++) platform.push((await post('/auth/platform/login', { email: 'nobody@example.test', password: WRONG }, stranger)).status);
      expect(platform).toEqual([401, 401]);
    });

    it('wrong codes lock the account and say so only to someone with the password', async () => {
      const email = isp.ownerEmail;
      const from = ip();
      ctx.queue.jobs.length = 0;
      const start = await staff(email, PASSWORD, from);
      for (let i = 0; i < 5; i++) await post('/auth/login/mfa', { challenge: start.body.challenge, proof: { method: 'totp', code: '000000' } }, ip());
      expect((await staff(email, WRONG, from)).status).toBe(401);
      expect((await staff(email, PASSWORD, from)).status).toBe(429);
      await settled();
      expect(mails(email, /paused after wrong codes/)).toHaveLength(1);
      await ctx.admin.query('update staff_users set failed_login_count = 0, locked_until = null where email = $1', [email]);
    });

    it('are forgotten after a day', async () => {
      await staff('nobody@example.test', WRONG, ip());
      await ctx.admin.query(`update sign_in_guesses set started_at = now() - interval '2 days'`);
      expect((await ctx.app.get(RetentionService).run()).sign_in_guesses).toBe(2);
    });
  });

  describe('new passwords', () => {
    it('are longer for staff without two-step sign-in, and checked before the link is used up', async () => {
      const person = await inviteStaff(ctx, isp, 'customer_service');
      const link = async (email: string) => {
        ctx.queue.jobs.length = 0;
        await post('/auth/password/forgot', { email, principal: 'staff' }, ip()).expect(200);
        return tokenFromEmail(ctx.queue, email, 'reset-password');
      };
      const token = await link(person.email);
      const short = await post('/auth/password/reset', { token, password: 'Samaki-4821x' }, ip()).expect(400);
      expect(short.body).toMatchObject({ error: 'PASSWORD_TOO_SHORT', message: expect.stringContaining('15') });

      env.PASSWORD_LEAK_CHECK = true;
      const { createHash } = await import('node:crypto');
      const leaked = 'maji tamu sana leo';
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(`${createHash('sha1').update(leaked).digest('hex').toUpperCase().slice(5)}:9`));
      expect((await post('/auth/password/reset', { token, password: leaked }, ip())).body.error).toBe('PASSWORD_LEAKED');
      // The service is down: people can still set a password.
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
      await post('/auth/password/reset', { token, password: 'kikombe samaki dirisha' }, ip()).expect(200);

      // With two-step sign-in, 12 is enough.
      await post('/auth/password/reset', { token: await link(isp.ownerEmail), password: 'Samaki-4821x' }, ip()).expect(200);
      await post('/auth/password/reset', { token: await link(isp.ownerEmail), password: PASSWORD }, ip()).expect(200);
      // A reset signs every device out.
      await ctx.http().get('/auth/me').set(auth(isp.ownerToken)).expect(401);
      isp.ownerToken = await staffLogin(ctx, isp.slug, isp.ownerEmail);
    });

    it('stay at ten characters for customers', async () => {
      const c = await createCustomer(ctx, isp);
      const session = await subscriberLogin(ctx, isp, c.phone);
      await ctx.admin.query(`update customers set password_hash = (select password_hash from staff_users where email = $1), password_set_at = now() where id = $2`, [isp.ownerEmail, c.id]);
      const change = (newPassword: string) => ctx.http().post('/auth/password/change').set(auth(session)).send({ currentPassword: PASSWORD, newPassword });
      expect((await change('Samaki-482')).status).toBe(200);
    });

    it('need the second step again when the person has one', async () => {
      const token = await staffLogin(ctx, isp.slug, isp.ownerEmail);
      await ctx.admin.query('update sessions set step_up_at = null');
      const change = (currentPassword: string, newPassword: string) => ctx.http().post('/auth/password/change').set(auth(token)).send({ currentPassword, newPassword });
      expect((await change(PASSWORD, 'Kikombe-Samaki-77')).body.error).toBe('STEP_UP_REQUIRED');
      await stepUp(ctx, token, isp.ownerEmail);
      ctx.queue.jobs.length = 0;
      await change(PASSWORD, 'Kikombe-Samaki-77').then((r) => expect(r.status).toBe(200));
      isp.ownerToken = token;
      await change('Kikombe-Samaki-77', PASSWORD).then((r) => expect(r.status).toBe(200));
      await settled();
      expect(mails(isp.ownerEmail, /password was changed/)).toHaveLength(2);
    });
  });

  describe('two-step sign-in', () => {
    it('comes first for ISP owners, and within three days for powerful roles', async () => {
      const slug = uniq('isp');
      const email = `${slug}@example.test`;
      await post('/onboarding/signup', { companyName: 'New ISP', slug, ownerName: 'New Owner', ownerEmail: email, ownerPhone: '0712000998', password: PASSWORD, acceptTerms: true }, ip()).expect(201);
      await post('/auth/email/verify', { token: tokenFromEmail(ctx.queue, email, 'verify-email') }, ip()).expect(200);
      const first = await ctx.http().post('/auth/staff/login').set('X-Forwarded-For', ip()).send({ email, password: PASSWORD }).expect(200);
      expect(first.body).toEqual({ step: 'enroll', challenge: expect.any(String) });
      ctx.queue.jobs.length = 0;
      const done = await enrollAtSignIn(ctx, first.body.challenge, email);
      expect(done.body).toMatchObject({ role: 'staff', accessToken: expect.any(String), recoveryCodes: expect.any(Array) });
      await settled();
      expect(mails(email, /two-step sign-in method was added/)).toHaveLength(1);

      const tech = await inviteStaff(ctx, isp, 'tech_support');
      const me = await ctx.http().get('/auth/me').set(auth(tech.token)).expect(200);
      expect(me.body.security.mfaRequired).toBe(true);
      const days = (new Date(me.body.security.mfaSetupBy).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(2.9);
      expect(days).toBeLessThan(3.1);
    });

    it('tells the person about new recovery codes', async () => {
      const token = await staffLogin(ctx, isp.slug, isp.ownerEmail);
      ctx.queue.jobs.length = 0;
      await ctx.http().post('/auth/mfa/recovery-codes').set(auth(token)).expect(200);
      await settled();
      expect(mails(isp.ownerEmail, /recovery codes/)).toHaveLength(1);
    });
  });

  it('a changed customer email is told to the old address', async () => {
    const c = await createCustomer(ctx, isp);
    await ctx.http().patch(`/customers/${c.id}`).set(auth(isp.ownerToken)).send({ email: 'old@example.test' }).expect(200);
    ctx.queue.jobs.length = 0;
    await ctx.http().patch(`/customers/${c.id}`).set(auth(isp.ownerToken)).send({ email: 'new@example.test' }).expect(200);
    await ctx.http().patch(`/customers/${c.id}`).set(auth(isp.ownerToken)).send({ fullName: 'Same Address' }).expect(200);
    await settled();
    expect(mails('old@example.test', /sign-in details were changed/)).toHaveLength(1);
    expect(mails('new@example.test', /./)).toHaveLength(0);
  });

  it('renewal and sign-out refuse other websites and work on an ISP\'s own address', async () => {
    const host = `${uniq('portal')}.isp-example.co.ke`;
    await ctx.admin.query(`insert into custom_domains (tenant_id, hostname, status, verified_at) values ($1, $2, 'active', now())`, [isp.tenantId, host]);
    await ctx.app.get(CustomDomainsService).refreshActiveCache();
    const own = `http://${host}`;
    const c = await createCustomer(ctx, isp);
    await post('/auth/otp/request', { identifier: c.phone }, ip(), { Origin: own }).expect(200);
    const signIn = await post('/auth/otp/verify', { identifier: c.phone, code: await ctx.sms.codeFor(c.phone) }, ip(), { Origin: own }).expect(200);
    let cookie = (signIn.headers['set-cookie'] as unknown as string[]).map((x) => x.split(';')[0]).join('; ');
    for (const Origin of ['https://evil.example', 'null', 'http://localhost.evil.example']) {
      expect((await post('/auth/refresh', {}, ip(), { Origin, Cookie: cookie })).body.error).toBe('ORIGIN_NOT_ALLOWED');
      expect((await post('/auth/logout', {}, ip(), { Origin, Cookie: cookie })).body.error).toBe('ORIGIN_NOT_ALLOWED');
    }
    const renewed = await post('/auth/refresh', {}, ip(), { Origin: own, Cookie: cookie }).expect(200);
    cookie = (renewed.headers['set-cookie'] as unknown as string[]).map((x) => x.split(';')[0]).join('; ');
    await post('/auth/logout', {}, ip(), { Origin: own, Cookie: cookie }).expect(200);
    expect((await post('/auth/refresh', {}, ip(), { Origin: own, Cookie: cookie })).status).toBe(401);
  });

  describe('robot check', () => {
    type Verdict = { success: boolean; hostname?: string; action?: string; 'error-codes'?: string[] };
    const cloudflare = (verdict: Verdict | Error) =>
      jest.spyOn(globalThis, 'fetch').mockImplementation(() => (verdict instanceof Error ? Promise.reject(verdict) : Promise.resolve(new Response(JSON.stringify(verdict)))));
    const good = (action: string, hostname = 'localhost'): Verdict => ({ success: true, hostname, action });
    const refused: Verdict = { success: false, 'error-codes': ['invalid-input-response'] };
    const login = (captchaToken?: string, origin = SITE, from = ip()) => post('/auth/staff/login', { email: 'nobody@example.test', password: WRONG, ...(captchaToken ? { captchaToken } : {}) }, from, { Origin: origin });
    beforeEach(() => Object.assign(env, { CAPTCHA_PROVIDER: 'turnstile', CAPTCHA_SECRET: 'test-secret', CAPTCHA_SITE_KEY: 'test-site-key' }));

    it('accepts a token once it is from our page and the right form', async () => {
      cloudflare(good('staff-login'));
      expect((await login('t')).body.error).toBe('INVALID_CREDENTIALS');
      for (const v of [good('signup'), good('staff-login', 'evil.example'), { success: true, hostname: 'localhost' }, refused]) {
        cloudflare(v);
        expect((await login('t')).body.error).toBe('CAPTCHA_INVALID');
      }
      expect((await login()).body.error).toBe('CAPTCHA_REQUIRED');
    });

    it('asks customers after three wrong tries, and for codes and new requests at once', async () => {
      cloudflare(refused);
      const from = ip();
      const c = await createCustomer(ctx, isp);
      const answers = [];
      for (let i = 0; i < 4; i++) answers.push((await post('/auth/subscriber/login', { identifier: c.phone, password: WRONG }, from, { Origin: SITE })).body.error);
      expect(answers).toEqual(['INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'CAPTCHA_REQUIRED']);
      cloudflare(good('customer-login'));
      expect((await post('/auth/subscriber/login', { identifier: c.phone, password: WRONG, captchaToken: 't' }, from, { Origin: SITE })).body.error).toBe('INVALID_CREDENTIALS');

      cloudflare(refused);
      expect((await post('/auth/otp/request', { identifier: c.phone }, ip(), { Origin: SITE })).body.error).toBe('CAPTCHA_REQUIRED');
      const ask = { fullName: 'New Person', phone: '0712345670', area: 'Ruiru', idempotencyKey: uniq('ask-') };
      expect((await post('/public/connect', ask, ip(), { Origin: SITE })).body.error).toBe('CAPTCHA_REQUIRED');
      cloudflare(good('login-code'));
      await post('/auth/otp/request', { identifier: c.phone, captchaToken: 't' }, ip(), { Origin: SITE }).expect(200);
      cloudflare(good('new-request'));
      expect((await post('/public/connect', { ...ask, captchaToken: 't' }, ip(), { Origin: SITE })).body.error ?? '').not.toMatch(/CAPTCHA|VALIDATION/);
    });

    it.each([
      ['Cloudflare is down', new Error('offline')],
      ['our key is wrong', { success: false, 'error-codes': ['invalid-input-secret'] } as Verdict],
    ])('lets a few through for each address when %s', async (_why, verdict) => {
      cloudflare(verdict);
      const from = ip();
      const codes: string[] = [];
      for (let i = 0; i < 11; i++) codes.push((await post('/auth/staff/login', { email: `n${i}@example.test`, password: WRONG }, from, { Origin: SITE })).body.error);
      expect(codes.slice(0, 10)).toEqual(Array(10).fill('INVALID_CREDENTIALS'));
      expect(codes[10]).toBe('RATE_LIMITED');
      expect((await login()).body.error).toBe('INVALID_CREDENTIALS');
    });

    it("works on an ISP's own address once it is listed, and never locks it out before", async () => {
      const host = `${uniq('own')}.isp-example.co.ke`;
      await ctx.admin.query(`insert into custom_domains (tenant_id, hostname, status, verified_at) values ($1, $2, 'active', now())`, [isp.tenantId, host]);
      await ctx.app.get(CustomDomainsService).refreshActiveCache();
      const origin = `http://${host}`;
      const config = (Origin: string) => ctx.http().get('/auth/captcha').set('Origin', Origin);
      const f = cloudflare(refused);
      expect((await config(origin)).body).toEqual({ enabled: false, siteKey: null, provider: 'none' });
      expect((await config(SITE)).body).toEqual({ enabled: true, siteKey: 'test-site-key', provider: 'turnstile' });
      expect((await login(undefined, origin)).body.error).toBe('INVALID_CREDENTIALS');
      expect(f).not.toHaveBeenCalled();

      env.CAPTCHA_HOSTS = [host];
      expect((await config(origin)).body.enabled).toBe(true);
      expect((await login(undefined, origin)).body.error).toBe('CAPTCHA_REQUIRED');
      cloudflare(good('staff-login', host));
      expect((await login('t', origin)).body.error).toBe('INVALID_CREDENTIALS');
      // A token from NetPort's page is not one from the ISP's page.
      cloudflare(good('staff-login'));
      expect((await login('t', origin)).body.error).toBe('CAPTCHA_INVALID');
    });
  });

  it('keeps guesses away from ISP accounts of the database', async () => {
    const { DatabaseService } = await import('../src/database/database.service');
    const { signInGuesses } = await import('../src/database/schema');
    await staff('nobody@example.test', WRONG, ip());
    expect(await ctx.app.get(DatabaseService).withTenant(isp.tenantId, (tx) => tx.select().from(signInGuesses))).toEqual([]);
  });
});
