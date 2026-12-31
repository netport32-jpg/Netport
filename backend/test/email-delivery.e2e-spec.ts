import { createHmac, randomBytes } from 'node:crypto';
import { env } from '../src/config/env';
import { AlertsService } from '../src/alerts/alerts.service';
import { EmailGuardService } from '../src/messaging/email-guard.service';
import { MessagingService, type EmailJob } from '../src/messaging/messaging.service';
import { EmailQuotaError, EmailSender, type EmailMessage } from '../src/messaging/senders';
import { auth, createCustomer, createTestContext, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);
const KEY = randomBytes(24);

/** Addresses that do not work, the provider's limits, and what a mail from an ISP looks like. */
describe('Email delivery (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let messaging: MessagingService;
  let send: jest.SpyInstance;
  const sent = (to: string) => (send.mock.calls as [EmailMessage][]).map(([m]) => m).filter((m) => m.to === to);
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows as T[];
  const logs = (tenantId: string, status: string) => q<{ error: string; to_masked: string; dlr_status: string }>(`select error, to_masked, dlr_status from message_delivery_logs where tenant_id = $1 and channel = 'email' and status = $2 order by created_at`, [tenantId, status]);
  const address = () => `${uniq('jane')}@example.test`;

  async function customer(t: TenantFixture, email: string) {
    const c = await createCustomer(ctx, t);
    await ctx.http().patch(`/customers/${c.id}`).set(auth(t.ownerToken)).send({ email }).expect(200);
    ctx.queue.jobs.length = 0;
    return c;
  }
  const problem = async (t: TenantFixture, id: string) =>
    (await ctx.http().get(`/customers/${id}/email-status`).set(auth(t.ownerToken)).expect(200)).body.problem as { reason: string; message: string } | null;

  function event(type: string, to: string, o: { tenant?: string; bounce?: string; at?: Date; emailId?: string } = {}) {
    return { type, created_at: (o.at ?? new Date()).toISOString(), data: { email_id: o.emailId ?? uniq('e'), from: 'x', to: [to], subject: 's', ...(o.bounce ? { bounce: { type: o.bounce, subType: 'General', message: 'm' } } : {}), ...(o.tenant ? { tags: { tenant: o.tenant } } : {}) } };
  }
  function hook(payload: object, o: { key?: Buffer; ageSeconds?: number; change?: (body: string) => string } = {}) {
    const body = JSON.stringify(payload);
    const id = uniq('msg_');
    const ts = String(Math.floor(Date.now() / 1000) - (o.ageSeconds ?? 0));
    const signature = `v1,${createHmac('sha256', o.key ?? KEY).update(`${id}.${ts}.${body}`).digest('base64')}`;
    return ctx.http().post('/webhooks/resend').set({ 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': signature }).send(o.change ? o.change(body) : body);
  }
  const bounce = (t: TenantFixture | null, to: string) => hook(event('email.bounced', to, { tenant: t?.tenantId, bounce: 'Permanent' })).expect(200);
  /** Runs one queued email the way the worker does. */
  const work = async (msg: EmailMessage, ...rest: [string?, Parameters<MessagingService['queueEmail']>[2]?]) => {
    await messaging.queueEmail(msg, ...rest);
    const [job] = ctx.queue.take('notifications', 'email').slice(-1);
    await messaging.processEmailJob(job.data as unknown as EmailJob);
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    messaging = ctx.app.get(MessagingService);
  });
  beforeEach(() => {
    Object.assign(env, { RESEND_WEBHOOK_SECRET: `whsec_${KEY.toString('base64')}`, EMAIL_DAILY_LIMIT: 0, EMAIL_MONTHLY_LIMIT: 0, EMAIL_REPLY_TO: 'support@netport.example' });
    ctx.queue.jobs.length = 0;
    send = jest.spyOn(ctx.app.get<EmailSender>(EmailSender), 'send').mockResolvedValue({});
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => ctx?.close());

  describe('reports from the provider', () => {
    it('refuses a wrong signature, a changed body, an old report, and everything without a secret', async () => {
      const to = address();
      const c = await customer(a, to);
      const e = event('email.bounced', to, { tenant: a.tenantId, bounce: 'Permanent' });
      await hook(e, { key: randomBytes(24) }).expect(401);
      await hook(e, { change: (s) => s.replace(to, 'other@example.test') }).expect(401);
      await hook(e, { ageSeconds: 3600 }).expect(401);
      await ctx.http().post('/webhooks/resend').send(e).expect(401);
      env.RESEND_WEBHOOK_SECRET = undefined;
      await hook(e).expect(401);
      expect(await problem(a, c.id)).toBeNull();
    });

    it('accepts signed events it has no use for', async () => {
      await hook(event('email.delivered', address())).expect(200);
      await hook({ type: 'domain.updated', data: { id: 'x' } }).expect(200);
    });

    it('blocks the address for that ISP only, tells staff why, and a corrected address is clean', async () => {
      const to = address();
      const [ca, cb] = [await customer(a, to), await customer(b, to)];
      await bounce(a, to.toUpperCase());
      await bounce(a, to); // the same report twice

      expect(await problem(a, ca.id)).toMatchObject({ reason: 'bounced', message: expect.stringContaining('does not work') });
      expect(await problem(b, cb.id)).toBeNull();
      await ctx.http().get(`/customers/${ca.id}/email-status`).set(auth(b.ownerToken)).expect(404);

      await work({ to, subject: 's', text: 't' }, undefined, { tenantId: a.tenantId, messageClass: 'lifecycle' });
      expect(sent(to)).toHaveLength(0);
      expect((await logs(a.tenantId, 'skipped_address')).at(-1)?.error).toContain('does not work');
      await work({ to, subject: 's', text: 't' }, undefined, { tenantId: b.tenantId, messageClass: 'lifecycle' });
      expect(sent(to)).toHaveLength(1);

      await ctx.http().patch(`/customers/${ca.id}`).set(auth(a.ownerToken)).send({ email: address() }).expect(200);
      expect(await problem(a, ca.id)).toBeNull();
    });

    it('keeps no address, and hides one ISP rows from another in the database', async () => {
      const to = address();
      await bounce(a, to);
      const rows = await q('select * from email_suppressions');
      expect(JSON.stringify(rows)).not.toContain(to);
      const c = await ctx.admin.connect();
      try {
        await c.query('begin');
        await c.query('set local role netport_app');
        await c.query(`select set_config('app.bypass_rls', '', true), set_config('app.tenant_id', $1, true)`, [b.tenantId]);
        expect((await c.query('select 1 from email_suppressions where tenant_id is distinct from $1', [b.tenantId])).rowCount).toBe(0);
      } finally {
        await c.query('rollback');
        c.release();
      }
    });

    it('does nothing for a full mailbox, and keeps a spam report on the common list neutral for ISPs', async () => {
      const to = address();
      const c = await customer(a, to);
      await hook(event('email.bounced', to, { tenant: a.tenantId, bounce: 'Transient' })).expect(200);
      expect(await problem(a, c.id)).toBeNull();
      await hook(event('email.complained', to)).expect(200);
      expect(await problem(a, c.id)).toMatchObject({ reason: 'refused' });
    });

    it('an old report sent again does not undo the platform owner, a new one does', async () => {
      const to = address();
      const c = await customer(a, to);
      const old = event('email.bounced', to, { tenant: a.tenantId, bounce: 'Permanent', at: new Date(Date.now() - 60_000) });
      await hook(old).expect(200);
      expect(await ctx.app.get(EmailGuardService).unblock(to)).toEqual({ cleared: 1 });
      await hook(old).expect(200);
      expect(await problem(a, c.id)).toBeNull();
      await hook(event('email.bounced', to, { tenant: a.tenantId, bounce: 'Permanent', at: new Date(Date.now() + 1_000) })).expect(200);
      expect(await problem(a, c.id)).not.toBeNull();
      await ctx.http().post('/platform/email/unblock').set(auth(a.ownerToken)).send({ email: to }).expect(403);
    });
  });

  describe('password links to an address that does not work', () => {
    const forgot = (t: TenantFixture, identifier: string) => ctx.http().post('/auth/subscriber/forgot-password').set('X-Tenant-Slug', t.slug).send({ identifier }).expect(200);

    it('go by SMS instead, with the same answer as for a stranger', async () => {
      const to = address();
      const c = await customer(a, to);
      await bounce(a, to);
      const known = await forgot(a, to);
      const stranger = await forgot(a, address());
      expect(known.body).toEqual(stranger.body);
      expect(known.body.message).not.toMatch(/has been sent/);
      expect(ctx.queue.jobs.filter((j) => j.name === 'email')).toHaveLength(0);
      expect(ctx.sms.sent.filter((m) => m.to === c.phone).at(-1)?.message).toContain('reset-password?token=');
    });

    it('sign-in codes go by SMS too', async () => {
      const to = address();
      const c = await customer(a, to);
      await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ auth: { otpLogin: true } }).expect(200);
      await bounce(a, to);
      const known = await ctx.http().post('/auth/otp/request').set('X-Tenant-Slug', a.slug).send({ identifier: to });
      const stranger = await ctx.http().post('/auth/otp/request').set('X-Tenant-Slug', a.slug).send({ identifier: address() });
      expect([known.status, known.body]).toEqual([stranger.status, stranger.body]);
      expect(sent(to)).toHaveLength(0);
      expect(ctx.sms.sent.filter((m) => m.to === c.phone).at(-1)?.message).toContain('login code');
    });

    it('are shown to staff as not sent when the ISP does not allow SMS', async () => {
      const to = address();
      await customer(b, to);
      await ctx.http().patch('/tenant/config').set(auth(b.ownerToken)).send({ auth: { allowSmsPasswordReset: false } }).expect(200);
      await bounce(b, to);
      await forgot(b, to);
      const [job] = ctx.queue.take('notifications', 'email');
      await messaging.processEmailJob(job.data as unknown as EmailJob);
      expect(sent(to)).toHaveLength(0);
      const log = await ctx.http().get('/messaging/delivery-logs?channel=email&status=skipped_address').set(auth(b.ownerToken)).expect(200);
      expect(log.body.data[0]).toMatchObject({ messageClass: 'password_reset', error: expect.stringContaining('does not work') });
    });
  });

  it('writes in the name of the ISP, answers go to the ISP, and typed text stays text', async () => {
    const to = address();
    await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ appName: 'Kilele <Net>', primaryColor: '#0F766E', supportEmail: 'help@kilele.example', supportPhone: '' }).expect(200);
    await work({ to, subject: 'Receipt', text: 'Hi <img src=x onerror=alert(1)>\nhttps://evil.example/login\n\nSee it:\nhttp://localhost:8080/app' }, undefined, { tenantId: a.tenantId, messageClass: 'lifecycle' });
    const [m] = sent(to);
    expect(m).toMatchObject({ fromName: 'Kilele <Net>', replyTo: 'help@kilele.example', tenantId: a.tenantId });
    expect(m.key).toBeTruthy();
    expect(m.html).toContain('Kilele &lt;Net&gt;');
    expect(m.html).toContain('#0F766E');
    expect(m.html).not.toContain('<img src=x');
    expect(m.html).not.toContain('href="https://evil.example');
    expect(m.html).toContain('href="http://localhost:8080/app"');
    expect(m.html).not.toContain('NetPort');
    expect(m.text).toContain('Sent by Kilele <Net>.');

    // NetPort's own mail keeps NetPort's name, also when it is about an ISP.
    await work({ to, subject: 'Bill', text: 'x' }, undefined, { tenantId: a.tenantId, brand: 'netport' });
    expect(sent(to)[1]).toMatchObject({ replyTo: 'support@netport.example' });
    expect(sent(to)[1].fromName).toBeUndefined();
    expect(sent(to)[1].html).toContain('NetPort');
  });

  describe('the daily limit', () => {
    const today = (n: number) => q(`insert into email_daily_counts (day, sent) values ((now() at time zone 'utc')::date, $1) on conflict (day) do update set sent = $1, day_warned_at = null, month_warned_at = null`, [n]);
    const count = async () => (await q<{ sent: number }>(`select sent from email_daily_counts where day = (now() at time zone 'utc')::date`))[0].sent;
    const news = { tenantId: null, messageClass: 'other' } as const;

    it('is off by default', async () => {
      await today(5000);
      const to = address();
      await work({ to, subject: 's', text: 't' }, undefined, news);
      expect(sent(to)).toHaveLength(1);
      expect(await count()).toBe(5000);
    });

    it('holds back other mail near the limit and lets codes, links and receipts through', async () => {
      env.EMAIL_DAILY_LIMIT = 10;
      await today(8);
      const [to, code] = [address(), address()];
      await work({ to, subject: 's', text: 't' }, `news:${to}`, news);
      expect(sent(to)).toHaveLength(0);
      const [later] = ctx.queue.take('notifications', 'email');
      const midnight = new Date().setUTCHours(24, 0, 0, 0);
      expect(later.opts!.delay).toBeGreaterThanOrEqual(midnight - Date.now() - 1_000);
      expect(later.opts!.delay).toBeLessThanOrEqual(midnight - Date.now() + 21 * 60_000);
      expect(await q(`select 1 from message_delivery_logs where status = 'waiting' and tenant_id is null`)).toHaveLength(1);

      await work({ to: code, subject: 's', text: 't' }, undefined, { tenantId: a.tenantId, messageClass: 'password_reset' });
      await messaging.sendEmailNow({ to: code, subject: 's', text: 't' }, { tenantId: a.tenantId, messageClass: 'otp' });
      await messaging.sendEmailNow({ to: code, subject: 's', text: 't' }, { tenantId: a.tenantId, messageClass: 'lifecycle' });
      expect(sent(code)).toHaveLength(3);
      expect(await count()).toBe(11);

      // The next day it goes out, once.
      await today(0);
      await messaging.processEmailJob(later.data as unknown as EmailJob);
      expect(sent(to)).toHaveLength(1);
      expect(sent(to)[0].key).toBe(`news:${to}`);
    });

    it('warns the platform owner once, at 80%', async () => {
      env.EMAIL_DAILY_LIMIT = 10;
      await today(6);
      const notify = jest.spyOn(ctx.app.get(AlertsService), 'notify').mockResolvedValue();
      const opts = { tenantId: a.tenantId, messageClass: 'lifecycle' } as const;
      await work({ to: address(), subject: 's', text: 't' }, undefined, opts);
      expect(notify).not.toHaveBeenCalled();
      await Promise.all([1, 2, 3].map(() => messaging.sendEmailNow({ to: address(), subject: 's', text: 't' }, opts)));
      await new Promise((r) => setTimeout(r, 200));
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0][0]).toMatchObject({ kind: 'email.limit', body: expect.stringContaining("8 of today's 10") });
    });

    it('counts the month too', async () => {
      env.EMAIL_MONTHLY_LIMIT = 100;
      await today(85);
      const to = address();
      await work({ to, subject: 's', text: 't' }, undefined, news);
      // Next month may be too far away: then it is dropped and says so, never sent as old news.
      expect(sent(to)).toHaveLength(0);
      expect(await count()).toBe(85);
    });

    it('waits when the provider says the day is used up, but never past the life of a link', async () => {
      send.mockRejectedValue(new EmailQuotaError('day'));
      const to = address();
      await work({ to, subject: 's', text: 't' }, `inv:${to}`, { tenantId: a.tenantId, urgent: true, usefulUntil: new Date(Date.now() + 72 * 3_600_000) });
      expect(ctx.queue.take('notifications', 'email')).toHaveLength(1);
      await work({ to, subject: 's', text: 't' }, `reset:${to}`, { tenantId: a.tenantId, messageClass: 'password_reset', usefulUntil: new Date(Date.now() + 1_000) });
      expect(ctx.queue.take('notifications', 'email')).toHaveLength(0);
      expect((await logs(a.tenantId, 'failed')).at(-1)?.error).toContain('too late');
      await expect(messaging.sendEmailNow({ to, subject: 's', text: 't' })).rejects.toThrow('Email not sent');
    });
  });
});
