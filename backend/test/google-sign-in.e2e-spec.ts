import { createHash, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { GoogleClient } from '../src/auth/google/google.client';
import { env } from '../src/config/env';
import { CustomDomainsService } from '../src/tenancy/custom-domains.service';
import { auth, createCustomer, createTestContext, enrollTotp, inviteStaff, nextTotp, PASSWORD, setupTenant, stepUp, subscriberLogin, tokenFromEmail, uniq, type TenantFixture, type TestContext } from './helpers';

const CLIENT_ID = 'test-app.apps.googleusercontent.com';
const APP = 'http://localhost:8080';

/** Google on this computer: a key page and a token endpoint that checks PKCE like the real one. */
class FakeGoogle {
  readonly keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
  readonly codes = new Map<string, { challenge: string; idToken: string }>();
  tokenCalls = 0;
  private server!: Server;
  async start() {
    this.server = createServer((req, res) => {
      const send = (status: number, body: unknown) => void res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' }).end(JSON.stringify(body));
      if (req.url === '/keys') return send(200, { keys: [{ ...this.keys.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
      let body = '';
      req.on('data', (d: Buffer) => (body += d.toString()));
      req.on('end', () => {
        this.tokenCalls++;
        const f = new URLSearchParams(body);
        const known = this.codes.get(f.get('code') ?? '');
        this.codes.delete(f.get('code') ?? '');
        const good =
          known &&
          f.get('client_id') === CLIENT_ID &&
          f.get('client_secret') === 'test-only' &&
          f.get('redirect_uri') === 'http://localhost:3000/auth/google/callback' &&
          createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === known.challenge;
        send(good ? 200 : 400, good ? { access_token: 'unused', id_token: known.idToken } : { error: 'invalid_grant' });
      });
    });
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: `${base}/token`, keys: `${base}/keys` };
  }
  stop = () => new Promise((done) => this.server.close(done));
}

interface Who {
  sub: string;
  email: string;
  verified?: boolean;
}
interface Twist {
  claims?: Record<string, unknown>;
  key?: KeyObject;
  alg?: 'RS256' | 'none' | 'HS256';
  kid?: string;
  challenge?: string;
}

describe('Continue with Google', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  const google = new FakeGoogle();

  beforeAll(async () => {
    ctx = await createTestContext();
    ctx.app.get(GoogleClient).endpoints = await google.start();
    env.GOOGLE_CLIENT_ID = CLIENT_ID;
    env.GOOGLE_CLIENT_SECRET = 'test-only';
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(async () => {
    env.GOOGLE_CLIENT_ID = undefined;
    env.GOOGLE_CLIENT_SECRET = undefined;
    await google.stop();
    await ctx.close();
  });

  const person = (email?: string): Who => ({ sub: String(Math.floor(Math.random() * 1e15)), email: email ?? `${uniq('g')}@gmail.test` });
  const post = (path: string, body: object, token?: string, origin = APP) => ctx.http().post(path).set('Origin', origin).set(token ? auth(token) : {}).send(body);

  /** One page in one browser. */
  class Page {
    readonly secret = randomBytes(32).toString('base64url');
    cookie = '';
    constructor(readonly origin = APP) {}
    start = (body: object = {}) => post('/auth/google/start', { pageSecret: this.secret, ...body }, undefined, this.origin);
    async open(url: string) {
      const res = await ctx.http().get(url.replace('http://localhost:3000', '')).set('Cookie', this.cookie).redirects(0);
      const set = (res.headers['set-cookie'] as unknown as string[] | undefined)?.[0];
      if (set) this.cookie = set.split(';')[0];
      expect(res.status).toBe(302);
      return { location: res.headers.location, cookieLine: set ?? '', headers: res.headers };
    }
    /** The person chooses `who` at Google. Gives the address Google sends them back to. */
    choose(authorizeUrl: string, who: Who, twist: Twist = {}) {
      const q = new URL(authorizeUrl).searchParams;
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: who.sub, email: who.email, email_verified: who.verified ?? true, nonce: q.get('nonce'), iat: now, exp: now + 3600, ...twist.claims };
      for (const k of Object.keys(claims) as (keyof typeof claims)[]) if (claims[k] === undefined) delete claims[k];
      const alg = twist.alg ?? 'RS256';
      const idToken = jwt.sign(claims, alg === 'none' ? '' : alg === 'HS256' ? 'x'.repeat(32) : (twist.key ?? google.keys.privateKey), { algorithm: alg, keyid: twist.kid ?? 'k1' });
      const code = randomBytes(16).toString('hex');
      google.codes.set(code, { challenge: twist.challenge ?? q.get('code_challenge')!, idToken });
      return `/auth/google/callback?state=${encodeURIComponent(q.get('state')!)}&code=${code}&scope=openid`;
    }
    async trip(url: string, who: Who, twist?: Twist) {
      const go = await this.open(url);
      return (await this.open(this.choose(go.location, who, twist))).location;
    }
    finish = (code: string, body: object = {}) => post('/auth/google/finish', { code, pageSecret: this.secret, ...body }, undefined, this.origin);
  }
  const codeOf = (location: string) => {
    const code = /\/auth\/google#code=([\w-]+)$/.exec(location)?.[1];
    if (!code) throw new Error(`No code in ${location}`);
    return code;
  };
  const signIn = async (who: Who, opts: { page?: Page; body?: object } = {}) => {
    const page = opts.page ?? new Page();
    const start = await page.start(opts.body);
    expect(start.status).toBe(200);
    return page.finish(codeOf(await page.trip(start.body.url as string, who)));
  };
  const connect = async (token: string, who: Who, body: object = { password: PASSWORD }) => {
    const page = new Page();
    const start = await post('/auth/google/connect', { pageSecret: page.secret, ...body }, token);
    if (start.status !== 200) return start;
    return post('/auth/google/connect/finish', { code: codeOf(await page.trip(start.body.url as string, who)), pageSecret: page.secret }, token);
  };
  const connected = async (t: TenantFixture, role = 'customer_service') => {
    const staff = await inviteStaff(ctx, t, role);
    const who = person();
    expect((await connect(staff.token, who)).status).toBe(200);
    return { staff, who };
  };

  it('is off, with the button hidden, when the keys are not set', async () => {
    expect((await ctx.http().get('/auth/google/config').expect(200)).body).toEqual({ enabled: true });
    env.GOOGLE_CLIENT_SECRET = undefined;
    try {
      expect((await ctx.http().get('/auth/google/config').expect(200)).body).toEqual({ enabled: false });
      expect((await new Page().start()).status).toBe(404);
      expect((await new Page().open('/auth/google/go?token=x')).location).toBe(`${APP}/auth/google#error=off`);
    } finally {
      env.GOOGLE_CLIENT_SECRET = 'test-only';
    }
  });

  it('asks Google for the least, with PKCE, state and nonce, and ties it to this browser', async () => {
    const page = new Page();
    const { url } = (await page.start()).body as { url: string };
    const go = await page.open(url);
    const g = new URL(go.location);
    expect(g.origin + g.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(g.searchParams)).toMatchObject({ client_id: CLIENT_ID, redirect_uri: 'http://localhost:3000/auth/google/callback', response_type: 'code', scope: 'openid email profile', code_challenge_method: 'S256' });
    expect(go.location).not.toContain('test-only');
    expect(go.cookieLine).toMatch(/HttpOnly/i);
    expect(go.cookieLine).toMatch(/SameSite=Lax/i);
    expect(go.headers['cache-control']).toBe('no-store');
    // The link works once.
    expect((await new Page().open(url)).location).toContain('#error=expired');
  });

  describe('signing in', () => {
    it('works after connecting, and only then', async () => {
      const staff = await inviteStaff(ctx, a, 'customer_service');
      const who = person(staff.email); // same email: still not joined by itself
      const before = await signIn(who);
      expect(before.status).toBe(403);
      expect(before.body.error).toBe('GOOGLE_NOT_CONNECTED');
      expect((await ctx.admin.query('select 1 from external_identities where subject = $1', [who.sub])).rows).toHaveLength(0);

      expect((await connect(staff.token, who)).body.connected.email).toBe(who.email);
      const res = await signIn(who);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ role: 'staff', user: { id: staff.id }, tenant: { slug: a.slug } });
      expect(res.headers['set-cookie']).toBeDefined();
      const methods = (await ctx.admin.query<{ m: string[] }>('select auth_methods m from sessions where principal_id = $1 order by created_at desc limit 1', [staff.id])).rows[0].m;
      expect(methods).toEqual(['google']);
      // Google's permanent id counts, not the email.
      expect((await signIn({ sub: who.sub, email: 'renamed@gmail.test' })).status).toBe(200);
      expect((await signIn({ ...person(), email: who.email })).status).toBe(403);
    });

    it('creates nothing for a Google account nobody has connected', async () => {
      const count = async () => (await ctx.admin.query<{ n: number }>('select ((select count(*) from staff_users) + (select count(*) from external_identities) + (select count(*) from sessions))::int n')).rows[0].n;
      const before = await count();
      expect((await signIn(person())).status).toBe(403);
      expect(await count()).toBe(before);
    });

    it('still asks for the second step', async () => {
      const { staff, who } = await connected(a);
      const secret = await enrollTotp(ctx, staff.token, staff.email);
      const res = await signIn(who);
      expect(res.body.step).toBe('mfa');
      expect(res.body.accessToken).toBeUndefined();
      const done = await ctx.http().post('/auth/login/mfa').send({ challenge: res.body.challenge, proof: { method: 'totp', code: nextTotp(secret) } }).expect(200);
      expect(done.body.user.id).toBe(staff.id);
      const methods = (await ctx.admin.query<{ m: string[] }>('select auth_methods m from sessions where principal_id = $1 order by created_at desc limit 1', [staff.id])).rows[0].m;
      expect(methods).toEqual(['google', 'totp']);
    });

    it('refuses suspended and removed staff', async () => {
      const { staff, who } = await connected(a);
      await ctx.http().post(`/staff/${staff.id}/status`).set(auth(a.ownerToken)).send({ status: 'suspended' }).expect(201);
      const res = await signIn(who);
      expect(res.status).toBe(403);
      expect(res.body.accessToken).toBeUndefined();
      await ctx.admin.query('delete from staff_users where id = $1', [staff.id]);
      expect((await signIn(who)).body.error).toBe('GOOGLE_NOT_CONNECTED');
    });

    it('a person who works for two ISPs chooses, and an ISP address only opens that ISP', async () => {
      const who = person();
      const inA = await inviteStaff(ctx, a, 'customer_service');
      const inB = await inviteStaff(ctx, b, 'customer_service');
      await connect(inA.token, who);
      await connect(inB.token, who);
      const res = await signIn(who);
      expect(res.body.step).toBe('workspace');
      const chosen = await ctx.http().post('/auth/login/workspace').send({ challenge: res.body.challenge, tenantSlug: b.slug }).expect(200);
      expect(chosen.body.user.id).toBe(inB.id);

      const host = `${uniq('portal')}.isp-address.co.ke`;
      await ctx.admin.query(`insert into custom_domains (tenant_id, hostname, status, verified_at) values ($1, $2, 'active', now())`, [a.tenantId, host]);
      await ctx.app.get(CustomDomainsService).refreshActiveCache();
      const page = new Page(`http://${host}`);
      const start = await page.start();
      const location = await page.trip(start.body.url as string, who);
      expect(location.startsWith(`http://${host}/auth/google#code=`)).toBe(true);
      // The code belongs to that address and that page.
      const code = codeOf(location);
      expect((await post('/auth/google/finish', { code, pageSecret: page.secret })).status).toBe(400);
      const atA = await page.finish(code);
      expect(atA.body.user.id).toBe(inA.id);

      const onlyB = await connected(b);
      expect((await signIn(onlyB.who, { page: new Page(`http://${host}`) })).body.error).toBe('GOOGLE_NOT_CONNECTED');
    });

    it("someone from ISP A cannot open ISP B's workspace", async () => {
      const { who } = await connected(a);
      expect((await signIn(who, { body: { tenantSlug: b.slug } })).body.error).toBe('GOOGLE_NOT_CONNECTED');
      expect((await signIn(who, { body: { tenantSlug: a.slug } })).status).toBe(200);
    });
  });

  describe('state, browser and page', () => {
    it('refuses a made-up, changed or missing state, without asking Google', async () => {
      const { who } = await connected(a);
      const page = new Page();
      const go = await page.open((await page.start()).body.url as string);
      const back = page.choose(go.location, who);
      const calls = google.tokenCalls;
      for (const bad of [back.replace(/state=\w/, 'state=2'), back.replace(/state=[^&]+&/, ''), back.replace(/state=[^&]+/, 'state=' + 'A'.repeat(44))]) {
        expect((await page.open(bad)).location).toBe(`${APP}/auth/google#error=expired`);
      }
      expect(google.tokenCalls).toBe(calls);
      // The real one still works, once.
      expect((await page.open(back)).location).toContain('#code=');
      expect((await page.open(back)).location).toContain('#error=expired');
    });

    it('refuses an expired state', async () => {
      const { who } = await connected(a);
      const page = new Page();
      const go = await page.open((await page.start()).body.url as string);
      await ctx.admin.query(`update google_sign_ins set expires_at = now() - interval '1 second' where finished_at is null`);
      expect((await page.open(page.choose(go.location, who))).location).toContain('#error=expired');
    });

    it("refuses an answer brought to another person's browser", async () => {
      const { who } = await connected(a);
      const attacker = new Page();
      const go = await attacker.open((await attacker.start()).body.url as string);
      const back = attacker.choose(go.location, who);
      expect((await new Page().open(back)).location).toContain('#error=expired');
      const victim = new Page();
      await victim.open((await victim.start()).body.url as string);
      expect((await victim.open(back)).location).toContain('#error=expired');
      expect((await attacker.open(back)).location).toContain('#code=');
    });

    it('the last code works once, soon, and only for the page that started', async () => {
      const { who } = await connected(a);
      const page = new Page();
      const code = codeOf(await page.trip((await page.start()).body.url as string, who));
      expect((await new Page().finish(code)).status).toBe(400);
      const both = await Promise.all([page.finish(code), page.finish(code)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
      const late = new Page();
      const old = codeOf(await late.trip((await late.start()).body.url as string, who));
      await ctx.admin.query(`update google_sign_ins set expires_at = now() - interval '1 second' where finished_at is null`);
      expect((await late.finish(old)).status).toBe(400);
    });

    it('never returns to an address that is not ours', async () => {
      for (const origin of ['https://evil.test', 'null']) expect((await new Page(origin).start()).status).toBeGreaterThanOrEqual(400);
      expect((await ctx.http().post('/auth/google/start').send({ pageSecret: 'a'.repeat(43) })).status).toBe(400);
      const page = new Page();
      expect((await page.start({ returnTo: 'https://evil.test' })).status).toBe(400);
      const go = await page.open((await page.start()).body.url as string);
      const back = page.choose(go.location, person());
      // An address that stopped being ours while the person was at Google.
      await ctx.admin.query(`update google_sign_ins set origin = 'https://evil.test' where returned_at is null and opened_at is not null`);
      expect((await page.open(`${back}&redirect_uri=https://evil.test`)).location.startsWith(`${APP}/auth/google#`)).toBe(true);
    });

    it('a person who says no at Google can try again', async () => {
      const page = new Page();
      const go = await page.open((await page.start()).body.url as string);
      const state = new URL(go.location).searchParams.get('state')!;
      expect((await page.open(`/auth/google/callback?state=${state}&error=access_denied`)).location).toBe(`${APP}/auth/google#error=cancelled`);
    });
  });

  describe("Google's answer", () => {
    const now = () => Math.floor(Date.now() / 1000);
    const bad: [string, () => Twist][] = [
      ['a wrong nonce', () => ({ claims: { nonce: 'other' } })],
      ['no nonce', () => ({ claims: { nonce: undefined } })],
      ['another audience', () => ({ claims: { aud: 'other.apps.googleusercontent.com' } })],
      ['another authorized party', () => ({ claims: { azp: 'other.apps.googleusercontent.com' } })],
      ['another issuer', () => ({ claims: { iss: 'https://accounts.google.com.evil.test' } })],
      ['an expired answer', () => ({ claims: { iat: now() - 7200, exp: now() - 3600 } })],
      ['no expiry', () => ({ claims: { exp: undefined } })],
      ['no account id', () => ({ claims: { sub: undefined } })],
      ["someone else's signature", () => ({ key: google.stranger.privateKey })],
      ['an unknown key', () => ({ kid: 'k9' })],
      ['no signature', () => ({ alg: 'none' })],
      ['a shared-secret signature', () => ({ alg: 'HS256' })],
      ['a code made for another PKCE secret', () => ({ challenge: 'x'.repeat(43) })],
    ];
    it.each(bad)('is refused with %s', async (_name, twist) => {
      const { who } = await connected(a);
      const page = new Page();
      const location = await page.trip((await page.start()).body.url as string, who, twist());
      expect(location).toBe(`${APP}/auth/google#error=failed`);
    });
  });

  describe('connecting and disconnecting', () => {
    it('needs a fresh check of who they are', async () => {
      const staff = await inviteStaff(ctx, a, 'customer_service');
      expect((await connect(staff.token, person(), {})).body.error).toBe('PASSWORD_REQUIRED');
      expect((await connect(staff.token, person(), { password: 'wrong' })).body.error).toBe('INVALID_CREDENTIALS');
      await ctx.admin.query(`update sessions set step_up_at = now() - interval '1 hour', mfa_at = now() - interval '1 hour' where principal_id = (select id from staff_users where email = $1)`, [a.ownerEmail]);
      expect((await connect(a.ownerToken, person())).status).toBe(403); // password is not enough for someone with a second step
      await stepUp(ctx, a.ownerToken, a.ownerEmail);
      expect((await connect(a.ownerToken, person(), {})).status).toBe(200);
    });

    it('one Google account per person, and one person per Google account in an ISP', async () => {
      const { staff, who } = await connected(a);
      expect((await connect(staff.token, person())).body.error).toBe('GOOGLE_ALREADY_CONNECTED');
      const colleague = await inviteStaff(ctx, a, 'customer_service');
      expect((await connect(colleague.token, who)).body.error).toBe('GOOGLE_TAKEN');
      const two = [person(), person()];
      const pages = await Promise.all(two.map(async (w) => {
        const page = new Page();
        const start = await post('/auth/google/connect', { pageSecret: page.secret, password: PASSWORD }, colleague.token);
        return { page, code: codeOf(await page.trip(start.body.url as string, w)) };
      }));
      const both = await Promise.all(pages.map((p) => post('/auth/google/connect/finish', { code: p.code, pageSecret: p.page.secret }, colleague.token)));
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('a connect code cannot be used by someone else, or to sign in', async () => {
      const [mine, theirs] = [await inviteStaff(ctx, a, 'customer_service'), await inviteStaff(ctx, a, 'customer_service')];
      const page = new Page();
      const start = await post('/auth/google/connect', { pageSecret: page.secret, password: PASSWORD }, mine.token);
      const code = codeOf(await page.trip(start.body.url as string, person()));
      expect((await page.finish(code)).status).toBe(400);
      expect((await post('/auth/google/connect/finish', { code, pageSecret: page.secret }, theirs.token)).status).toBe(400);
      expect((await post('/auth/google/connect/finish', { code, pageSecret: page.secret }, mine.token)).status).toBe(200);
      const told = ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === mine.email).map((j) => String(j.data.subject));
      expect(told.some((s) => /google/i.test(s))).toBe(true);
    });

    it('disconnecting needs the password, and stops Google sign-in', async () => {
      const { staff, who } = await connected(a);
      expect((await post('/auth/google/disconnect', {}, staff.token)).body.error).toBe('PASSWORD_REQUIRED');
      expect((await post('/auth/google/disconnect', { password: PASSWORD }, staff.token)).body.connected).toBeNull();
      expect((await signIn(who)).body.error).toBe('GOOGLE_NOT_CONNECTED');
    });

    it('is not for customers or for somebody signed out', async () => {
      const c = await createCustomer(ctx, a);
      const token = await subscriberLogin(ctx, a, c.phone);
      expect((await ctx.http().get('/auth/google/account').set(auth(token))).status).toBe(403);
      expect((await connect(token, person())).status).toBe(403);
      expect((await ctx.http().get('/auth/google/account')).status).toBe(401);
    });
  });

  describe('accepting an invitation', () => {
    const invite = async (t: TenantFixture) => {
      const roles = (await ctx.http().get('/roles').set(auth(t.ownerToken)).expect(200)).body.data as { id: string; slug: string }[];
      const email = `${uniq('staff')}@example.test`;
      const res = await ctx.http().post('/staff/invite').set(auth(t.ownerToken)).send({ fullName: 'New Person', email, roleIds: [roles.find((r) => r.slug === 'customer_service')!.id] }).expect(201);
      return { id: res.body.id as string, email, inviteToken: tokenFromEmail(ctx.queue, email, 'accept-invite') };
    };

    it('works with the invited email, once, and without a password Google cannot be disconnected', async () => {
      const inv = await invite(a);
      const who = person(inv.email);
      const res = await signIn(who, { body: { inviteToken: inv.inviteToken } });
      expect(res.status).toBe(200);
      expect(res.body.user.id).toBe(inv.id);
      expect((await new Page().start({ inviteToken: inv.inviteToken })).body.error).toBe('INVITE_INVALID');
      expect((await signIn(who)).body.user.id).toBe(inv.id);
      const token = res.body.accessToken as string;
      expect((await ctx.http().get('/auth/google/account').set(auth(token)).expect(200)).body).toMatchObject({ hasPassword: false, connected: { email: inv.email } });
      expect((await post('/auth/google/disconnect', {}, token)).body.error).toBe('GOOGLE_ONLY_WAY_IN');
    });

    it('is refused for another email or one Google has not verified, and the invitation stays open', async () => {
      const inv = await invite(a);
      for (const who of [person(), { ...person(inv.email), verified: false }]) {
        const res = await signIn(who, { body: { inviteToken: inv.inviteToken } });
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('GOOGLE_EMAIL_MISMATCH');
      }
      expect((await ctx.admin.query<{ status: string }>('select status from staff_users where id = $1', [inv.id])).rows[0].status).not.toBe('active');
      await ctx.http().post('/auth/invites/accept').send({ token: inv.inviteToken, password: PASSWORD }).expect(200);
    });

    it('two pages accepting at once: one wins', async () => {
      const inv = await invite(a);
      const who = person(inv.email);
      const pages = [new Page(), new Page()];
      const codes: string[] = [];
      for (const p of pages) codes.push(codeOf(await p.trip((await p.start({ inviteToken: inv.inviteToken })).body.url as string, who)));
      const both = await Promise.all(pages.map((p, i) => p.finish(codes[i])));
      expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    });
  });
});
