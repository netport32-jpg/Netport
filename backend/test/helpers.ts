import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { SmsSender, type SmsMessage } from '../src/messaging/senders';
import { InMemoryQueueService, QueueService } from '../src/queues/queue.service';
import { DarajaClient, MockDarajaClient } from '../src/payments/mpesa/daraja.client';
import { DatabaseService } from '../src/database/database.service';
import { MessagingCreditsService } from '../src/messaging/messaging-credits.service';
import { totpCode, totpStep } from '../src/auth/mfa/totp';

export class CaptureSms extends SmsSender {
  readonly name = 'capture';
  readonly sent: SmsMessage[] = [];
  send(msg: SmsMessage) {
    this.sent.push(msg);
    return Promise.resolve({});
  }
  lastCodeFor(phone: string): string {
    const msg = [...this.sent].reverse().find((m) => m.to === phone);
    const code = msg?.message.match(/\b(\d{6})\b/)?.[1];
    if (!code) throw new Error(`No OTP sent to ${phone}`);
    return code;
  }

  private readonly read = new Map<string, number>();
  /**
   * The code of the request just made. The server answers after a fixed time, whether or not the SMS
   * has left. Reading the same code again waits 3 s, then gives it.
   */
  async codeFor(phone: string): Promise<string> {
    const after = this.read.get(phone) ?? 0;
    const fresh = () => this.sent.slice(after).some((m) => m.to === phone && /\b\d{6}\b/.test(m.message));
    for (let i = 0; i < 60 && !fresh(); i++) await new Promise((r) => setTimeout(r, 50));
    const code = this.lastCodeFor(phone);
    this.read.set(phone, this.sent.length);
    return code;
  }
}

export interface TestContext {
  app: NestExpressApplication;
  http: () => ReturnType<typeof request>;
  sms: CaptureSms;
  queue: InMemoryQueueService;
  daraja: MockDarajaClient;
  /** Owner connection with RLS bypass, for arranging state and asserting on raw rows. */
  admin: Pool;
  close: () => Promise<void>;
}

export async function createTestContext(host = '127.0.0.1'): Promise<TestContext> {
  const sms = new CaptureSms();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(SmsSender)
    .useValue(sms)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: process.env.TEST_LOGS ? ['error'] : false });
  configureApp(app);
  await app.init();

  const queue = app.get(QueueService);
  const daraja = app.get(DarajaClient);
  if (!(queue instanceof InMemoryQueueService) || !(daraja instanceof MockDarajaClient)) {
    throw new Error('Tests must run with in-memory queues and the mock Daraja client');
  }
  const admin = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, options: '-c app.bypass_rls=on', max: 2 });
  // One left by another file would send this file's messages to a real company first.
  await admin.query('delete from platform_sms_gateways');
  // Listen once: supertest otherwise opens and closes the shared server per request, which cuts off parallel ones.
  await app.listen(0, host);
  const server = app.getHttpServer() as App;
  return {
    app,
    http: () => request(server),
    sms,
    queue,
    daraja,
    admin,
    close: async () => {
      await admin.end();
      await app.close();
      await app.get(DatabaseService).pool.end().catch(() => undefined);
    },
  };
}

let seq = 0;
export const uniq = (p: string) => `${p}${Date.now().toString(36)}${(++seq).toString(36)}`;
export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Kenyan 2547XXXXXXXX numbers that are unique within a run. */
let phoneSeq = Math.floor(Math.random() * 1_000_000);
export const nextPhone = () => `2547${String(10_000_000 + (++phoneSeq % 89_999_999)).padStart(8, '0')}`;

export function tokenFromEmail(queue: InMemoryQueueService, to: string, pathPart: string): string {
  const job = [...queue.jobs].reverse().find((j) => j.name === 'email' && j.data.to === to && String(j.data.text).includes(pathPart));
  const text = typeof job?.data.text === 'string' ? job.data.text : '';
  const token = text.match(/token=([^\s&]+)/)?.[1];
  if (!token) throw new Error(`No ${pathPart} email for ${to}`);
  return decodeURIComponent(token);
}

export interface TenantFixture {
  tenantId: string;
  slug: string;
  ownerEmail: string;
  ownerToken: string;
  planId: string;
  planPrice: number;
  webhookToken: string;
  shortcode: string;
}

export const PASSWORD = 'Correct-Horse-Battery-9';

/** Self-signup → verify email → owner login → plan + live STK collection account. */
export async function setupTenant(ctx: TestContext, opts: { planPrice?: number; shortcode?: string } = {}): Promise<TenantFixture> {
  const slug = uniq('isp');
  const ownerEmail = `${slug}@example.test`;
  const signup = await ctx
    .http()
    .post('/onboarding/signup')
    .send({
      companyName: `ISP ${slug}`,
      slug,
      ownerName: 'Owner Person',
      ownerEmail,
      ownerPhone: nextPhone(),
      password: PASSWORD,
      acceptTerms: true,
    });
  if (signup.status !== 201) {
     
    console.error('signup failed', signup.status, signup.body);
  }
  expect(signup.status).toBe(201);
  const tenantId = signup.body.tenantId as string;

  const unverified = await ctx.http().post('/auth/staff/login').send({ email: ownerEmail, password: PASSWORD, tenantSlug: slug });
  expect(unverified.status).toBe(403);

  await ctx.http().post('/auth/email/verify').send({ token: tokenFromEmail(ctx.queue, ownerEmail, 'verify-email') }).expect(200);
  // Owners set up two-step sign-in before they get in; that also counts as a fresh step-up.
  const ownerToken = await staffLogin(ctx, slug, ownerEmail, PASSWORD);

  // OTP sign-in is off by default (password-first). These suites exercise OTP flows, so opt in explicitly.
  await ctx.http().patch('/tenant/config').set(auth(ownerToken)).send({ auth: { otpLogin: true } }).expect(200);
  // SMS is debit-before-send; fund the tenant's prepaid wallet the way the platform console does.
  await ctx.app.get(MessagingCreditsService).credit(tenantId, 60_000, { reason: 'adjustment', note: 'test fixture' });

  const planPrice = opts.planPrice ?? 1500;
  const plan = await ctx
    .http()
    .post('/plans')
    .set(auth(ownerToken))
    .send({ name: 'Home 10', speedMbps: 10, price: planPrice, billingCycleDays: 30 })
    .expect(201);

  const shortcode = opts.shortcode ?? String(100000 + Math.floor(Math.random() * 800000));
  const account = await ctx
    .http()
    .post('/tenant/collection-accounts')
    .set(auth(ownerToken))
    .send({
      type: 'paybill',
      shortcode,
      displayName: 'Test Paybill',
      collectionMode: 'stk_live',
      credentialMode: 'tenant_app',
      environment: 'sandbox',
      consumerKey: 'ck-test-key',
      consumerSecret: 'cs-test-secret',
      passkey: 'pk-test-passkey',
      isDefault: true,
    })
    .expect(201);
  const webhookToken = (await ctx.admin.query<{ t: string }>('select webhook_token t from tenant_collection_accounts where id = $1', [account.body.id])).rows[0].t;
  return { tenantId, slug, ownerEmail, ownerToken, planId: plan.body.id, planPrice, webhookToken, shortcode };
}

export async function staffLogin(ctx: TestContext, slug: string, email: string, password = PASSWORD): Promise<string> {
  let res = await ctx.http().post('/auth/staff/login').send({ email, password, tenantSlug: slug }).expect(200);
  if (res.body.step === 'mfa') {
    const secret = totpSecrets.get(email.toLowerCase());
    if (!secret) throw new Error(`No TOTP secret recorded for ${email}`);
    res = await ctx
      .http()
      .post('/auth/login/mfa')
      .send({ challenge: res.body.challenge, proof: { method: 'totp', code: nextTotp(secret) } })
      .expect(200);
  }
  if (res.body.step === 'enroll') res = await enrollAtSignIn(ctx, res.body.challenge as string, email);
  expect(res.body.role).toBeDefined();
  return res.body.accessToken as string;
}

/** First sign-in of someone who must have two-step sign-in: adds an authenticator app and gets in. */
export async function enrollAtSignIn(ctx: TestContext, challenge: string, email: string) {
  const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200);
  const secret = start.body.secret as string;
  const res = await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge, factorId: start.body.factorId, code: nextTotp(secret) }).expect(200);
  totpSecrets.set(email.toLowerCase(), secret);
  return res;
}

/** TOTP secrets of test accounts, by email, so later sign-ins and step-ups can produce codes. */
export const totpSecrets = new Map<string, string>();
const lastSteps = new Map<string, number>();

/**
 * A valid code that was not used before (the server refuses a step it has already seen).
 * The server accepts the previous, current and next 30 s step; past those, wait for time to move.
 */
export function nextTotp(secret: string): string {
  const current = totpStep();
  // The oldest accepted step stops being accepted when the clock ticks over: skip it when that is close.
  const oldest = 30_000 - (Date.now() % 30_000) > 10_000 ? current - 1 : current;
  const step = Math.max(oldest, (lastSteps.get(secret) ?? -Infinity) + 1);
  if (step > current + 1) {
    // Synchronous wait keeps call sites simple; it only happens in tight sign-in loops.
    const until = (step - 1) * 30_000 + 50;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, until - Date.now()));
    return nextTotp(secret);
  }
  lastSteps.set(secret, step);
  return totpCode(secret, step);
}

/** Sets up an authenticator app for a signed-in account; returns the secret. */
export async function enrollTotp(ctx: TestContext, token: string, email: string, password = PASSWORD): Promise<string> {
  const start = await ctx.http().post('/auth/mfa/totp').set(auth(token)).send({ password }).expect(200);
  const secret = start.body.secret as string;
  await ctx.http().post('/auth/mfa/totp/confirm').set(auth(token)).send({ factorId: start.body.factorId, code: nextTotp(secret) }).expect(200);
  totpSecrets.set(email.toLowerCase(), secret);
  return secret;
}

/** Re-enters the second factor on this session (unlocks sensitive actions for 5 minutes). */
export async function stepUp(ctx: TestContext, token: string, email: string): Promise<void> {
  const secret = totpSecrets.get(email.toLowerCase());
  if (!secret) throw new Error(`No TOTP secret recorded for ${email}`);
  await ctx.http().post('/auth/step-up').set(auth(token)).send({ method: 'totp', code: nextTotp(secret) }).expect(200);
}

/** Invites a staff member with the given system role key and returns their access token after acceptance. */
export async function inviteStaff(ctx: TestContext, t: TenantFixture, roleSlug: string): Promise<{ id: string; token: string; email: string }> {
  const roles = await ctx.http().get('/roles').set(auth(t.ownerToken)).expect(200);
  const role = (roles.body.data as { id: string; slug: string }[]).find((r) => r.slug === roleSlug);
  if (!role) throw new Error(`Role ${roleSlug} not found`);
  return inviteStaffWithRoles(ctx, t, [role.id]);
}

export async function inviteStaffWithRoles(ctx: TestContext, t: TenantFixture, roleIds: string[]) {
  const email = `${uniq('staff')}@example.test`;
  const invited = await ctx
    .http()
    .post('/staff/invite')
    .set(auth(t.ownerToken))
    .send({ fullName: 'Staff Member', email, roleIds })
    .expect(201);
  const token = tokenFromEmail(ctx.queue, email, 'accept-invite');
  const accepted = await ctx.http().post('/auth/invites/accept').send({ token, password: PASSWORD }).expect(200);
  return { id: invited.body.id as string, token: accepted.body.accessToken as string, email };
}

export async function createCustomer(ctx: TestContext, t: TenantFixture, planId?: string) {
  const phone = nextPhone();
  const res = await ctx
    .http()
    .post('/customers')
    .set(auth(t.ownerToken))
    .send({ fullName: 'Jane Subscriber', phone, planId });
  if (res.status !== 201) {
     
    console.error('createCustomer failed', res.status, res.body);
  }
  expect(res.status).toBe(201);
  return { id: res.body.id as string, accountNumber: res.body.accountNumber as string, phone };
}

export async function subscriberLogin(ctx: TestContext, t: TenantFixture, phone: string): Promise<string> {
  await ctx.http().post('/auth/otp/request').set('X-Tenant-Slug', t.slug).send({ identifier: phone }).expect(200);
  const code = await ctx.sms.codeFor(phone);
  const res = await ctx
    .http()
    .post('/auth/otp/verify')
    .set('X-Tenant-Slug', t.slug)
    .send({ identifier: phone, code })
    .expect(200);
  expect(res.body.role).toBe('subscriber');
  return res.body.accessToken as string;
}

export function stkCallback(checkoutRequestId: string, opts: { amount: number; receipt: string; phone: string; resultCode?: number }) {
  const ok = (opts.resultCode ?? 0) === 0;
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: 'mr-test',
        CheckoutRequestID: checkoutRequestId,
        ResultCode: opts.resultCode ?? 0,
        ResultDesc: ok ? 'The service request is processed successfully.' : 'Request cancelled by user',
        ...(ok
          ? {
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: opts.amount },
                  { Name: 'MpesaReceiptNumber', Value: opts.receipt },
                  { Name: 'TransactionDate', Value: 20261123101500 },
                  { Name: 'PhoneNumber', Value: Number(opts.phone) },
                ],
              },
            }
          : {}),
      },
    },
  };
}

export const receipt = () => `T${Math.random().toString(36).slice(2, 11).toUpperCase()}`;
