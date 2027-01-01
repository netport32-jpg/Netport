import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AlertsService } from '../src/alerts/alerts.service';
import { SmsGatewayClient, type GatewayAttempt } from '../src/messaging/gateways/gateway.client';
import { DeliveryResultsService } from '../src/messaging/gateways/delivery-results.service';
import { PlatformSmsService } from '../src/messaging/gateways/platform-sms.service';
import { SmsRouter } from '../src/messaging/gateways/sms-router.service';
import { MessagingCreditsService } from '../src/messaging/messaging-credits.service';
import { MessagingService, type SmsJob } from '../src/messaging/messaging.service';
import { WalletWarningsService } from '../src/messaging/wallet-warnings.service';
import { RetentionService } from '../src/platform/retention.service';
import { SmsStockService } from '../src/platform/sms-stock.service';
import { RecycleService } from '../src/workspace/recycle.service';
import { auth, createCustomer, createTestContext, inviteStaffWithRoles, nextPhone, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

const ok = (id = uniq('m')): GatewayAttempt => ({ ok: true, providerMessageId: id, httpStatus: 200, latencyMs: 5, reason: null, ambiguous: false, snippet: null });
const refused: GatewayAttempt = { ok: false, providerMessageId: null, httpStatus: 500, latencyMs: 5, reason: 'HTTP 500', ambiguous: false, snippet: null };
const silent: GatewayAttempt = { ok: false, providerMessageId: null, httpStatus: null, latencyMs: 10_000, reason: 'Timed out waiting for the provider', ambiguous: true, snippet: null };

describe('The message balance in money, sending again, and delivery results (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let credits: MessagingCreditsService;
  let router: SmsRouter;
  let messaging: MessagingService;
  let send: jest.SpyInstance;
  let ask: jest.SpyInstance;
  const q = async <T = Record<string, any>>(text: string, args: unknown[] = []) => (await ctx.admin.query(text, args)).rows as T[];
  const wallet = async (t: TenantFixture) => (await q<{ balance_cents: string; balance_segments: number; converted_segments: number; low_threshold_cents: string }>('select * from tenant_message_balances where tenant_id = $1', [t.tenantId]))[0];
  const cents = async (t: TenantFixture) => Number((await wallet(t)).balance_cents);
  /** Puts the balance at an exact figure, as the one ledger-free shortcut of this file. */
  const setCents = (t: TenantFixture, n: number) => q(`update tenant_message_balances set balance_cents = $2::int, balance_segments = greatest(0, $2::int / 60), converted_segments = greatest(0, $2::int / 60) where tenant_id = $1`, [t.tenantId, n]);
  const ledger = (t: TenantFixture, reason: string) => q(`select * from tenant_message_ledger where tenant_id = $1 and reason = $2 order by created_at desc`, [t.tenantId, reason]);
  const logs = (key: string) => q(`select * from message_delivery_logs where message_key = $1 order by attempt`, [key]);
  const migration = () =>
    readFileSync(join(__dirname, '../drizzle/0054_messages_wallet.sql'), 'utf8')
      .split('--> statement-breakpoint')
      .filter((s) => /UPDATE "tenant_message_balances"|INSERT INTO "tenant_message_ledger"/.test(s));
  async function customer(t: TenantFixture) {
    const c = await createCustomer(ctx, t, t.planId);
    // The welcome text with the first password is not what these tests count.
    await q('delete from message_delivery_logs where tenant_id = $1 and customer_id = $2', [t.tenantId, c.id]);
    return { id: c.id, phone: (await q<{ phone: string }>('select phone from customers where id = $1', [c.id]))[0].phone };
  }
  /** One message to a customer, sent for real through the router. Returns its log row. */
  async function message(t: TenantFixture, c: { id: string; phone: string }, attempt: GatewayAttempt, over: Record<string, unknown> = {}) {
    const key = uniq('msg-');
    send.mockResolvedValueOnce(attempt);
    await router.send({ tenantId: t.tenantId, to: c.phone, message: 'Your internet is back on.', messageClass: 'lifecycle', relatedType: 'customer', relatedId: c.id, key, ...over });
    const rows = await logs(key);
    return rows[rows.length - 1];
  }
  const work = async () => {
    for (const j of ctx.queue.take('notifications', 'sms')) await messaging.processSmsJob(j.data as unknown as SmsJob).catch(() => undefined);
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    credits = ctx.app.get(MessagingCreditsService);
    router = ctx.app.get(SmsRouter);
    messaging = ctx.app.get(MessagingService);
    // One provider of NetPort's own; nothing leaves this computer, and the last resort refuses.
    await ctx.app.get(PlatformSmsService).save(null, { provider: 'texin', costKesPerSegment: 0.25, senderId: 'NETPORT', secrets: { apiKey: 'test-key' } });
    send = jest.spyOn(ctx.app.get(SmsGatewayClient), 'send').mockImplementation(() => Promise.resolve(ok()));
    ask = jest.spyOn(ctx.app.get(SmsGatewayClient), 'ask').mockResolvedValue({});
  });
  beforeEach(async () => {
    await work();
    send.mockClear();
    ask.mockReset().mockResolvedValue({});
    await q('update platform_sms_gateways set consecutive_failures = 0, cooldown_until = null');
    Object.assign(ctx.app.get(PlatformSmsService), { cache: null });
    await q('update message_delivery_logs set check_at = null');
  });
  afterAll(async () => ctx?.close());

  describe('from SMS to shillings', () => {
    it('turns 1,998 SMS into KES 1,198.80 once, and part of a cent goes to the ISP', async () => {
      const t = await setupTenant(ctx);
      const u = await setupTenant(ctx);
      await q(`update tenant_message_balances set balance_cents = 0, converted_segments = 0, balance_segments = 1998 where tenant_id = $1`, [t.tenantId]);
      await q(`update tenant_message_balances set balance_cents = 0, converted_segments = 0, balance_segments = 3, price_kes_per_segment = 0.455 where tenant_id = $1`, [u.tenantId]);
      const others = await cents(a);
      for (let run = 0; run < 2; run++) for (const s of migration()) await q(s);
      expect(await wallet(t)).toMatchObject({ balance_cents: '119880', balance_segments: 1998, converted_segments: 1998 });
      expect(await cents(u)).toBe(137); // 3 x 45.5 = 136.5
      expect(await cents(a)).toBe(others);
      expect(await ledger(t, 'conversion')).toEqual([expect.objectContaining({ amount_cents: '119880', balance_after_cents: '119880', direction: 'credit' })]);
    });

    it('counts what the old server did in between exactly once, also when many sends start together', async () => {
      const t = await setupTenant(ctx);
      await q(`update tenant_message_balances set balance_cents = 0, converted_segments = 0, balance_segments = 1000 where tenant_id = $1`, [t.tenantId]);
      for (const s of migration()) await q(s);
      // The old version sells 500 and sends 30 after the migration, before the new version is live.
      await q(`update tenant_message_balances set balance_segments = balance_segments + 470 where tenant_id = $1`, [t.tenantId]);
      expect((await credits.getBalance(t.tenantId)).balanceCents).toBe(1470 * 60);
      await Promise.all(Array.from({ length: 10 }, () => credits.reserve(t.tenantId, 1, { reason: 'lifecycle', messageClass: 'lifecycle' })));
      expect(await wallet(t)).toMatchObject({ balance_cents: String(1460 * 60), balance_segments: 1460, converted_segments: 1460 });
      const rows = await ledger(t, 'conversion');
      expect(rows.map((r) => r.amount_cents)).toEqual(['28200', '60000']);
      // And down: 60 more are sent by an old process that is still stopping.
      await q(`update tenant_message_balances set balance_segments = balance_segments - 60 where tenant_id = $1`, [t.tenantId]);
      await credits.reserve(t.tenantId, 1, { reason: 'lifecycle', messageClass: 'lifecycle' });
      expect(await cents(t)).toBe(1399 * 60);
      // Every shilling is explained by the rows since the conversion.
      const [{ sum }] = await q<{ sum: string }>(
        `select sum(case when direction = 'credit' then amount_cents else -amount_cents end) from tenant_message_ledger where tenant_id = $1 and note is distinct from 'test fixture'`,
        [t.tenantId],
      );
      expect(Number(sum)).toBe(1399 * 60);
    });

    it('compares both figures for every ISP without changing anything', () => {
      const out = execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/cli/message-balances.ts'], { cwd: join(__dirname, '..'), env: process.env, encoding: 'utf8' });
      expect(out).toContain(a.slug);
      expect(out).toMatch(/\d+ ISPs, \d+ SMS, KES [\d.]+ as money, KES [\d.]+ now/);
    });
  });

  describe('charging', () => {
    it('takes parts x price, and never more than there is when sends race', async () => {
      await setCents(a, 300);
      const r = await Promise.all(Array.from({ length: 12 }, () => credits.reserve(a.tenantId, 1, { reason: 'lifecycle', messageClass: 'lifecycle', failMode: 'soft' })));
      expect(r.filter((x) => x.ok)).toHaveLength(5);
      expect(await cents(a)).toBe(0);
      const c = await customer(a);
      await setCents(a, 60_000);
      const long = await message(a, c, ok(), { message: 'x'.repeat(200) });
      expect(long).toMatchObject({ segments: 2, charged_cents: 120, status: 'sent' });
      expect(await cents(a)).toBe(60_000 - 120);
      expect((await ledger(a, 'lifecycle'))[0]).toMatchObject({ amount_cents: '120', price_cents: 60, segments: 2 });
    });

    it('lets a code go to KES -20 and no further; the next top-up pays it back', async () => {
      await setCents(a, 0);
      const code = (n: number) => credits.reserve(a.tenantId, n, { reason: 'otp', messageClass: 'otp' });
      expect((await code(33)).ok).toBe(true); // -19.80
      expect((await code(1)).ok).toBe(false); // would be -20.40
      expect(await cents(a)).toBe(-1980);
      expect((await credits.reserve(a.tenantId, 1, { reason: 'lifecycle', messageClass: 'lifecycle', failMode: 'soft' })).ok).toBe(false);
      await expect(credits.reserve(a.tenantId, 1, { reason: 'broadcast', messageClass: 'broadcast' })).rejects.toMatchObject({ response: { error: 'INSUFFICIENT_SMS_CREDITS' } });
      await credits.credit(a.tenantId, 10_000, { reason: 'mpesa_topup' });
      expect(await cents(a)).toBe(8020);
      expect((await wallet(a)).balance_segments).toBe(133);
    });

    it('gives the exact charge back once when no provider took the message', async () => {
      const c = await customer(a);
      await setCents(a, 60_000);
      jest.spyOn(ctx.sms, 'send').mockRejectedValueOnce(new Error('SMS rejected: InsufficientBalance'));
      const m = await message(a, c, refused);
      expect(m.status).toBe('failed');
      expect(await cents(a)).toBe(60_000);
      const [charge] = await ledger(a, 'lifecycle');
      // The price changes later: what comes back is what was taken.
      await credits.setPricing(a.tenantId, { priceKes: 0.9 });
      expect(await Promise.all([1, 2, 3].map(() => credits.refund(a.tenantId, charge.id as string)))).toEqual([false, false, false]);
      await credits.setPricing(a.tenantId, { priceKes: 0.6 });
      expect(await cents(a)).toBe(60_000);
      expect((await ledger(a, 'refund')).filter((r) => r.ref_id === charge.id)).toHaveLength(1);
      await expect(credits.refund(b.tenantId, charge.id as string)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('a provider that does not answer', () => {
    it('stops, keeps the charge, and never sends the same message by itself again', async () => {
      const c = await customer(a);
      await setCents(a, 60_000);
      const before = ctx.sms.sent.length;
      send.mockClear();
      const m = await message(a, c, silent);
      expect(m).toMatchObject({ status: 'unknown', charged_cents: 60 });
      expect(ctx.sms.sent.length).toBe(before); // the next provider was not asked
      expect(await cents(a)).toBe(59_940);
      const list = await ctx.http().get('/messaging/credits/ledger').set(auth(a.ownerToken)).expect(200);
      expect(list.body.data[0]).toMatchObject({ direction: 'debit', amountKes: 0.6, balanceAfterKes: 599.4, note: expect.stringContaining('did not answer') });
      const again = await router.send({ tenantId: a.tenantId, to: c.phone, message: 'x', messageClass: 'lifecycle', key: m.message_key });
      expect(again.duplicate).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('a sign-in code goes on to the next provider, charged once, text never kept', async () => {
      const c = await customer(a);
      await setCents(a, 60_000);
      const m = await message(a, c, silent, { messageClass: 'otp', message: '123456 is your code' });
      expect(m).toMatchObject({ provider: 'capture', status: 'sent', body_enc: null, body_hidden: true });
      expect(await cents(a)).toBe(59_940);
    });
  });

  describe('top-ups', () => {
    it.each([
      [500, 50_000],
      [1_000, 103_000],
      [5_000, 530_000],
      [10_000, 1_100_000],
    ])('KES %i adds %i cents', async (amountKes, credit) => {
      const est = await ctx.http().post('/saas-billing/sms-credits/estimate').set(auth(a.ownerToken)).send({ amountKes }).expect(201);
      expect(est.body).toMatchObject({ amountKes, creditKes: credit / 100, bonusKes: credit / 100 - amountKes, messages: Math.floor(credit / 60) });
    });

    it('someone with only the message balance sees and pays top-ups, not the plan bill', async () => {
      const from = (await ctx.http().get('/roles').set(auth(a.ownerToken)).expect(200)).body.data.find((x: { slug: string }) => x.slug === 'marketing') as { id: string };
      const role = await ctx.http().post('/roles/clone').set(auth(a.ownerToken)).send({ sourceRoleId: from.id, name: uniq('Role ') }).expect(201);
      await ctx.http().put(`/roles/${role.body.id}/permissions`).set(auth(a.ownerToken)).send({ permissions: ['messages.wallet'] }).expect(200);
      const acc = await inviteStaffWithRoles(ctx, a, [role.body.id]);
      const as = auth(acc.token);
      await ctx.http().get('/saas-billing/sms-credits').set(as).expect(200);
      await ctx.http().get('/messaging/credits').set(as).expect(200);
      await ctx.http().get('/saas-billing').set(as).expect(403);
      await ctx.http().get('/messaging/delivery-logs').set(as).expect(403);
      await ctx.http().post('/messaging/resend').set(as).send({ ids: [a.tenantId] }).expect(403);
      await ctx.http().patch('/messaging/settings').set(as).send({ platformFallback: false }).expect(403);
      await ctx.http().get('/messaging/warnings').set(as).expect(200);
      const mk = async (kind: string) => (await q<{ id: string }>(`insert into platform_payments (tenant_id, kind, method, provider, status, amount_kes) values ($1, $2, 'mpesa_stk', 'mpesa', 'processing', 100) returning id`, [a.tenantId, kind]))[0].id;
      const [sms, ai] = [await mk('sms_credits'), await mk('ai_credits')];
      await ctx.http().get(`/saas-billing/payments/${sms}`).set(as).expect(200);
      await ctx.http().get(`/saas-billing/payments/${ai}`).set(as).expect(404);
      await ctx.http().get(`/saas-billing/payments/${ai}`).set(auth(a.ownerToken)).expect(200);
      await ctx.http().get(`/saas-billing/payments/${sms}`).set(auth(b.ownerToken)).expect(404);
    });
  });

  describe('the Messages page', () => {
    const list = (t: TenantFixture, query: Record<string, string>) => ctx.http().get('/messaging/delivery-logs').query(query).set(auth(t.ownerToken)).expect(200);

    it('shows who got what and how it ended, in plain words, for this ISP only', async () => {
      await setCents(a, 60_000);
      const c = await customer(a);
      const arrived = await message(a, c, ok());
      await q(`update message_delivery_logs set dlr_status = 'delivered', dlr_at = now() where id = $1`, [arrived.id]);
      const off = await message(a, c, ok());
      await q(`update message_delivery_logs set dlr_status = 'failed', dlr_at = now() where id = $1`, [off.id]);
      const unsure = await message(a, c, silent);
      const code = await message(a, c, ok(), { messageClass: 'otp', message: '654321 is your code' });
      await setCents(a, 0);
      const unpaid = await message(a, c, ok());
      await setCents(a, 60_000);

      const res = await list(a, { search: c.phone.replace(/^254/, '0') });
      const by = new Map((res.body.data as Record<string, any>[]).map((r) => [r.id, r]));
      expect(by.get(arrived.id)).toMatchObject({ result: 'delivered', text: 'Your internet is back on.', costKes: 0.6, canResend: false, customer: { id: c.id } });
      expect(by.get(off.id)).toMatchObject({ result: 'not_delivered', canResend: true, reason: expect.stringContaining('phone') });
      expect(by.get(unsure.id)).toMatchObject({ result: 'unsure', canResend: true, reason: expect.stringContaining('twice') });
      expect(by.get(unpaid.id)).toMatchObject({ result: 'no_balance', canResend: true, costKes: null });
      expect(by.get(code.id)).toMatchObject({ hidden: true, text: null, canResend: false, type: 'code' });
      const problems = await list(a, { search: c.phone, result: 'problem' });
      expect((problems.body.data as { id: string }[]).map((r) => r.id).sort()).toEqual([off.id, unsure.id, unpaid.id].sort());
      expect((await list(b, { search: c.phone })).body.data).toEqual([]);
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });
      expect((await list(a, { search: c.phone, from: today, to: today })).body.data).toHaveLength(5);
      expect((await list(a, { search: c.phone, to: '2020-01-01' })).body.data).toEqual([]);

      const csv = await ctx.http().get('/messaging/delivery-logs/export.csv').query({ search: c.phone }).set(auth(a.ownerToken)).expect(200);
      expect(csv.text.split('\r\n')).toHaveLength(6);
      expect(csv.text).not.toContain(c.phone);
      expect(csv.text).not.toContain('internet is back');
    });

    it('a message tried at two providers is one line, with how it ended', async () => {
      const c = await customer(a);
      await message(a, c, refused); // the last resort takes it
      const res = await list(a, { search: c.phone, type: 'notice' });
      expect(res.body.data).toEqual([expect.objectContaining({ result: 'sent', canResend: false })]);
    });

    it('settings: the sender name and the backup, by whoever looks after gateways', async () => {
      const res = await ctx.http().patch('/messaging/settings').set(auth(a.ownerToken)).send({ senderId: null, platformFallback: true }).expect(200);
      expect(res.body).toEqual({ senderId: null, platformFallback: true });
    });
  });

  describe('warning the ISP before messages stop', () => {
    let warnings: WalletWarningsService;
    let w: TenantFixture;
    let holder: { id: string; token: string; email: string };
    type Mail = { to: string; subject: string; text: string; key: string };
    const found: { mails: Mail[]; sms: SmsJob[] } = { mails: [], sms: [] };
    /** Warnings go out just after the charge, so look a moment longer, then let the timed check run as well. */
    const told = async (t: TenantFixture) => {
      const mine = (key: unknown) => typeof key === 'string' && key.startsWith(`msgbal:${t.tenantId}:`);
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (i === 10) await warnings.sweep();
        found.mails.push(...ctx.queue.take('notifications', 'email').map((j) => j.data as unknown as Mail).filter((d) => mine(d.key)));
        found.sms.push(...ctx.queue.take('notifications', 'sms').map((j) => j.data as unknown as SmsJob).filter((d) => mine(d.key)));
      }
      const out = { mails: found.mails, sms: found.sms };
      found.mails = [];
      found.sms = [];
      return out;
    };
    const spend = (t: TenantFixture, n: number) => Promise.all(Array.from({ length: n }, () => credits.reserve(t.tenantId, 1, { reason: 'lifecycle', messageClass: 'lifecycle', failMode: 'soft' })));
    const save = (body: Record<string, unknown>, token = w.ownerToken) => ctx.http().patch('/messaging/warnings').set(auth(token)).send(body);
    const ownerEmail = async (t: TenantFixture) => (await q<{ owner_email: string }>('select owner_email from tenants where id = $1', [t.tenantId]))[0].owner_email.toLowerCase();

    beforeAll(async () => {
      warnings = ctx.app.get(WalletWarningsService);
      w = await setupTenant(ctx);
      const roles = (await ctx.http().get('/roles').set(auth(w.ownerToken)).expect(200)).body.data as { id: string; slug: string }[];
      const staff = await inviteStaffWithRoles(ctx, w, [roles.find((r) => r.slug === 'accounting')!.id]);
      const [row] = await q<{ id: string; email: string }>('select u.id, u.email from staff_users u where u.tenant_id = $1 and not u.is_owner', [w.tenantId]);
      holder = { id: row.id, email: row.email.toLowerCase(), token: staff.token };
      await told(w);
    });

    it('starts at the level it always had, with the urgent one at half, and accepts only sensible levels', async () => {
      const res = await ctx.http().get('/messaging/warnings').set(auth(holder.token)).expect(200);
      expect(res.body).toMatchObject({ lowBalanceKes: 60, urgentBalanceKes: 30, staffIds: [], sms: false, priceKes: 0.6, perDayKes: null, used: true });
      expect(res.body.staff).toEqual([expect.objectContaining({ id: holder.id })]);
      await save({ lowBalanceKes: 5 }).expect(400);
      await save({ lowBalanceKes: 100_001 }).expect(400);
      await save({ lowBalanceKes: 60, urgentBalanceKes: 60 }).expect(400);
      await save({ urgentBalanceKes: 0 }).expect(400);
      expect((await save({ lowBalanceKes: 20 }).expect(200)).body).toMatchObject({ lowBalanceKes: 20, urgentBalanceKes: 10 });
      expect((await save({ lowBalanceKes: 60, urgentBalanceKes: 30 }, holder.token).expect(200)).body).toMatchObject({ lowBalanceKes: 60, urgentBalanceKes: 30 });
    });

    it('needs the message balance permission, and only own staff who hold it can be chosen', async () => {
      const roles = (await ctx.http().get('/roles').set(auth(w.ownerToken)).expect(200)).body.data as { id: string; slug: string }[];
      const cs = await inviteStaffWithRoles(ctx, w, [roles.find((r) => r.slug === 'customer_service')!.id]);
      await ctx.http().get('/messaging/warnings').set(auth(cs.token)).expect(403);
      await save({ lowBalanceKes: 50 }, cs.token).expect(403);
      const [other] = await q<{ id: string }>('select id from staff_users where tenant_id = $1 and is_owner', [b.tenantId]);
      const [none] = await q<{ id: string }>('select id from staff_users where tenant_id = $1 and not is_owner and id <> $2', [w.tenantId, holder.id]);
      await save({ staffIds: [other.id] }).expect(400);
      await save({ staffIds: [none.id] }).expect(400);
      await save({ lowBalanceKes: 70 }, b.ownerToken).expect(200);
      expect(Number((await wallet(w)).low_threshold_cents)).toBe(6_000);
      await save({ lowBalanceKes: 60, urgentBalanceKes: 30 }, b.ownerToken).expect(200);
    });

    it('tells the owner and the chosen staff once per level, however many messages go at the same moment', async () => {
      await save({ staffIds: [holder.id] }).expect(200);
      await setCents(w, 6_600);
      await spend(w, 5);
      expect((await told(w)).mails).toEqual([]);
      await spend(w, 20); // 66 -> 51
      const low = await told(w);
      expect(low.mails.map((m) => m.to).sort()).toEqual([await ownerEmail(w), holder.email].sort());
      expect(low.mails[0].subject).toContain('low');
      expect(low.sms).toEqual([]);
      await spend(w, 50); // 51 -> 21
      const urgent = await told(w);
      expect(urgent.mails).toHaveLength(2);
      expect(urgent.mails[0].subject).toContain('Urgent');
      await spend(w, 40); // used up; the last ones are refused
      const empty = await told(w);
      expect(await cents(w)).toBe(0);
      expect(empty.mails).toHaveLength(2);
      expect(empty.mails[0].text).toContain('Messages have stopped');
      await spend(w, 10);
      expect((await told(w)).mails).toEqual([]);
      const res = await ctx.http().get('/messaging/credits').set(auth(holder.token)).expect(200);
      expect(res.body).toMatchObject({ level: 'empty', lowBalance: true });
    });

    it('the email leaves with an empty balance', async () => {
      await setCents(w, 60);
      await q('update tenant_message_balances set warned_stage = 2 where tenant_id = $1', [w.tenantId]);
      await spend(w, 1);
      const { mails } = await told(w);
      expect(await cents(w)).toBe(0);
      for (const m of mails) await messaging.processEmailJob(m);
      const sent = await q(`select status, ledger_id from message_delivery_logs where tenant_id = $1 and channel = 'email' and message_key like 'msgbal:%' order by created_at desc limit 2`, [w.tenantId]);
      expect(sent).toEqual([{ status: 'sent', ledger_id: null }, { status: 'sent', ledger_id: null }]);
      expect(await cents(w)).toBe(0);
    });

    it('warns again after a top-up, but not after a charge was given back', async () => {
      await credits.credit(w.tenantId, 6_060, { reason: 'topup' });
      const [r] = await spend(w, 1); // 60.00: at the level
      expect((await told(w)).mails).toHaveLength(2);
      await credits.refund(w.tenantId, (r as { ledgerId: string }).ledgerId);
      await spend(w, 1);
      expect((await told(w)).mails).toEqual([]);
      await credits.credit(w.tenantId, 600, { reason: 'topup' });
      await spend(w, 10);
      expect((await told(w)).mails).toHaveLength(2);
      // A small top-up that stays below the level does not repeat the first warning.
      await spend(w, 2);
      await credits.credit(w.tenantId, 60, { reason: 'topup' });
      await spend(w, 2);
      expect((await told(w)).mails).toEqual([]);
    });

    it('a level raised above the balance warns once; the same level saved again does not', async () => {
      await setCents(w, 15_000);
      await q('update tenant_message_balances set warned_stage = 0 where tenant_id = $1', [w.tenantId]);
      await Promise.all([save({ lowBalanceKes: 200 }).expect(200), save({ lowBalanceKes: 200 }).expect(200)]);
      expect((await told(w)).mails).toHaveLength(2);
      await save({ lowBalanceKes: 210 }).expect(200);
      expect((await told(w)).mails).toEqual([]);
      await save({ lowBalanceKes: 100 }).expect(200);
      await save({ lowBalanceKes: 200 }).expect(200);
      expect((await told(w)).mails).toHaveLength(2);
    });

    it('the SMS is extra, paid like any message, and goes only to who may still see the balance', async () => {
      await save({ lowBalanceKes: 60, urgentBalanceKes: null, sms: true }).expect(200);
      await q('update staff_users set phone = $2 where id = $1', [holder.id, nextPhone()]);
      await setCents(w, 6_060);
      await q('update tenant_message_balances set warned_stage = 0 where tenant_id = $1', [w.tenantId]);
      await spend(w, 1);
      const t = await told(w);
      expect(t.mails).toHaveLength(2);
      expect(t.sms.length).toBeGreaterThanOrEqual(1);
      const before = await cents(w);
      await messaging.processSmsJob(t.sms[0]);
      expect(await cents(w)).toBeLessThan(before);

      await q(`update staff_users set status = 'disabled' where id = $1`, [holder.id]);
      await setCents(w, 60);
      await spend(w, 1);
      const last = await told(w);
      expect(last.mails.map((m) => m.to)).toEqual([await ownerEmail(w)]);
      expect(last.sms).toEqual([]);
    });

    it('a warning that could not be queued goes out at the next check', async () => {
      await setCents(w, 5_000);
      await q('update tenant_message_balances set warned_stage = 0 where tenant_id = $1', [w.tenantId]);
      const fail = jest.spyOn(messaging, 'queueEmail').mockRejectedValueOnce(new Error('queue is down'));
      expect(await warnings.check(w.tenantId)).toBe(false);
      fail.mockRestore();
      expect(await warnings.check(w.tenantId)).toBe(true);
      expect((await told(w)).mails).toHaveLength(1);
    });

    it('an ISP whose own gateways send everything hears nothing', async () => {
      const own = jest.spyOn(router, 'platformCarries').mockResolvedValue(false);
      try {
        await q('update tenant_settings set sms_platform_fallback = false where tenant_id = $1', [w.tenantId]);
        await q('update tenant_message_balances set warned_stage = 0, balance_cents = 0 where tenant_id = $1', [w.tenantId]);
        expect(await warnings.check(w.tenantId)).toBe(false);
        expect((await told(w)).mails).toEqual([]);
        const res = await ctx.http().get('/messaging/credits').set(auth(w.ownerToken)).expect(200);
        expect(res.body).toMatchObject({ level: 'ok', lowBalance: false });
      } finally {
        own.mockRestore();
      }
    });

    it('says before a big send what it leaves, and refuses what cannot be paid in full', async () => {
      await setCents(a, 6_100);
      const ask1 = await ctx.http().post('/messaging/credits/estimate').set(auth(a.ownerToken)).send({ message: 'Hello', recipientCount: 2 }).expect(201);
      expect(ask1.body.balanceWarning).toContain('KES 59.80');
      await expect(messaging.mustAfford(a.tenantId, 'broadcast', 1, 102)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'INSUFFICIENT_SMS_CREDITS' }) });
      await expect(messaging.mustAfford(a.tenantId, 'broadcast', 1, 101)).resolves.toBeUndefined();
      await setCents(a, 60_000);
    });
  });

  describe('sending again', () => {
    const resend = (t: TenantFixture, ids: string[]) => ctx.http().post('/messaging/resend').set(auth(t.ownerToken)).send({ ids });

    it('goes to the phone the customer has now, once, however often it is clicked', async () => {
      await setCents(a, 60_000);
      const c = await customer(a);
      const m = await message(a, c, silent);
      const phone = nextPhone();
      await q('update customers set phone = $2 where id = $1', [c.id, phone]);
      const pre = await ctx.http().post('/messaging/resend/preview').set(auth(a.ownerToken)).send({ ids: [m.id] }).expect(201);
      expect(pre.body).toMatchObject({ messages: 1, costKes: 0.6, enough: true, mayArriveTwice: 1, refused: [] });
      ctx.queue.take('notifications', 'sms');
      send.mockClear();
      const clicks = await Promise.all([resend(a, [m.id, m.id]), resend(a, [m.id]), resend(a, [m.id])]);
      expect(clicks.reduce((n, r) => n + (r.body.queued as number), 0)).toBe(1);
      const jobs = ctx.queue.take('notifications', 'sms');
      expect(jobs).toHaveLength(1);
      for (let i = 0; i < 2; i++) await messaging.processSmsJob(jobs[0].data as unknown as SmsJob);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][1]).toMatchObject({ to: phone, message: 'Your internet is back on.' });
      const [copy] = await logs(`resend:${m.id}`);
      expect(copy).toMatchObject({ resend_of_id: m.id, customer_id: c.id, status: 'sent', charged_cents: 60 });
    });

    it('refuses what arrived, codes, erased texts, another ISP and customers who are gone', async () => {
      await setCents(a, 60_000);
      const c = await customer(a);
      const arrived = await message(a, c, ok());
      await q(`update message_delivery_logs set dlr_status = 'delivered' where id = $1`, [arrived.id]);
      const code = await message(a, c, ok(), { messageClass: 'password_reset', message: 'Reset: 123456' });
      await q(`update message_delivery_logs set status = 'failed' where id = $1`, [code.id]);
      const link = await message(a, c, silent, { message: 'Set your password: https://x.example/set-password?token=abcdefgh12345678abcd' });
      expect(link).toMatchObject({ body_enc: null, body_hidden: true });
      const old = await message(a, c, silent);
      await q(`update message_delivery_logs set body_enc = null where id = $1`, [old.id]);
      const gone = await customer(a);
      const late = await message(a, gone, silent);
      await q('update customers set deleted_at = now() where id = $1', [gone.id]);
      const ids = [arrived.id, code.id, link.id, old.id, late.id] as string[];
      const r = await resend(a, ids).expect(201);
      expect(r.body.queued).toBe(0);
      expect(Object.fromEntries((r.body.refused as { id: string; code: string }[]).map((x) => [x.id, x.code]))).toEqual({
        [arrived.id]: 'delivered',
        [code.id]: 'hidden',
        [link.id]: 'hidden',
        [old.id]: 'no_text',
        [late.id]: 'customer_gone',
      });
      const mine = await message(a, c, silent);
      expect((await resend(b, [mine.id as string]).expect(201)).body).toMatchObject({ queued: 0, refused: [{ code: 'not_found' }] });
    });

    it('an offer needs the customer to still want offers, and everything needs the balance', async () => {
      await setCents(a, 60_000);
      const c = await customer(a);
      await q('update customers set marketing_consent = true where id = $1', [c.id]);
      const offer = await message(a, c, silent, { messageClass: 'marketing', relatedType: 'broadcast', customerId: c.id });
      expect(offer.customer_id).toBe(c.id);
      await q('update customers set marketing_consent = false where id = $1', [c.id]);
      expect((await resend(a, [offer.id as string])).body.refused[0].code).toBe('no_consent');
      const notice = await message(a, c, silent);
      await setCents(a, 59);
      const poor = await resend(a, [notice.id as string]).expect(400);
      expect(poor.body.error).toBe('INSUFFICIENT_SMS_CREDITS');
      await setCents(a, 60);
      expect((await resend(a, [notice.id as string])).body.queued).toBe(1);
    });

    it('a message that could not be queued can be sent again later', async () => {
      await setCents(a, 60_000);
      const m = await message(a, await customer(a), silent);
      jest.spyOn(messaging, 'queueSms').mockRejectedValueOnce(new Error('redis down'));
      expect((await resend(a, [m.id as string])).body.queued).toBe(0);
      expect((await resend(a, [m.id as string])).body.queued).toBe(1);
    });
  });

  describe('texts are not kept for ever', () => {
    it('go after 90 days, and when the customer is erased', async () => {
      await setCents(a, 60_000);
      const c = await customer(a);
      const [old, fresh] = [await message(a, c, ok()), await message(a, c, ok())];
      expect(old.body_enc).not.toContain('internet');
      await q(`update message_delivery_logs set created_at = now() - interval '91 days' where id = $1`, [old.id]);
      await ctx.app.get(RetentionService).run();
      const text = async (id: string) => (await q('select body_enc from message_delivery_logs where id = $1', [id]))[0].body_enc;
      expect(await text(old.id as string)).toBeNull();
      expect(await text(fresh.id as string)).not.toBeNull();
      await q(`update customers set deleted_at = now() - interval '400 days' where id = $1`, [c.id]);
      await ctx.app.get(RecycleService).eraseExpired();
      expect(await text(fresh.id as string)).toBeNull();
    });
  });

  describe('whether it arrived', () => {
    const results = () => ctx.app.get(DeliveryResultsService);
    const due = (id: unknown) => q(`update message_delivery_logs set check_at = now() - interval '1 second' where id = $1`, [id]);
    const row = async (id: unknown) => (await q('select * from message_delivery_logs where id = $1', [id]))[0];

    it('asks the provider three times at most, stops when it is final, and gives nothing back', async () => {
      await setCents(a, 60_000);
      const c = await customer(a);
      const m = await message(a, c, ok('tx-1'));
      expect(m.check_at).not.toBeNull();
      expect(await results().run()).toMatchObject({ asked: 0 }); // not due yet
      ask.mockResolvedValue({ success: true, status: 'sent' });
      for (let i = 0; i < 3; i++) {
        await due(m.id);
        await results().run();
      }
      expect(await row(m.id)).toMatchObject({ checks: 3, check_at: null, dlr_status: 'sent' });
      expect(ask.mock.calls[0][1]).toMatchObject({ ref: 'tx-1' });

      const n = await message(a, c, ok('tx-2'));
      const before = await cents(a);
      ask.mockResolvedValue({ success: true, status: 'failed' });
      await due(n.id);
      await Promise.all([results().run(), results().run()]);
      expect(ask).toHaveBeenCalledTimes(4);
      expect(await row(n.id)).toMatchObject({ dlr_status: 'failed', check_at: null });
      expect(await cents(a)).toBe(before);

      const odd = await message(a, c, ok('tx-3'));
      ask.mockRejectedValueOnce(new Error('HTTP 500'));
      await due(odd.id);
      await results().run();
      expect((await row(odd.id)).dlr_status).toBeNull();
      expect((await row(odd.id)).check_at).not.toBeNull();
    });

    it("takes reports for NetPort's own Africa's Talking line with the secret address only", async () => {
      const id = uniq('ATXid_');
      const [m] = await q(`insert into message_delivery_logs (tenant_id, channel, message_class, to_masked, status, provider, provider_message_id) values ($1, 'sms', 'lifecycle', '2547***11', 'sent', 'africastalking', $2) returning id`, [a.tenantId, id]);
      const report = (token: string, status: string) => ctx.http().post(`/webhooks/sms/platform/${token}/dlr`).type('form').send({ id, status });
      await report('wrong-token-wrong-token-wrong-token-wrong-to', 'Success').expect(404);
      await report('x', 'Success').expect(404);
      const token = process.env.SMS_INBOUND_TOKEN!;
      await report(token, 'Buffered').expect(200);
      expect((await row(m.id)).dlr_status).toBe('Buffered');
      await report(token, 'Success').expect(200);
      await report(token, 'Failed').expect(200); // late or repeated: the first final result stands
      expect((await row(m.id)).dlr_status).toBe('delivered');
    });
  });

  it('tells the owner once when the stock no longer covers what ISPs paid for', async () => {
    const stock = ctx.app.get(SmsStockService);
    const notify = jest.spyOn(ctx.app.get(AlertsService), 'notify').mockResolvedValue(undefined);
    const resolve = jest.spyOn(ctx.app.get(AlertsService), 'resolve').mockResolvedValue(undefined);
    ask.mockResolvedValue({ success: true, sms_balance: 12 });
    const low = await stock.refresh();
    expect(low).toMatchObject({ stockSms: 12, short: true });
    expect(low.soldSms).toBeGreaterThan(12);
    expect(notify).toHaveBeenCalledTimes(1);
    ask.mockResolvedValue({ success: true, sms_balance: '9000000' });
    expect(await stock.refresh()).toMatchObject({ short: false });
    expect(resolve).toHaveBeenCalled();
    ask.mockResolvedValue({ success: false });
    const odd = await stock.refresh();
    expect(odd.providers[0]).toMatchObject({ stockSms: 9_000_000, error: expect.stringContaining('did not say') });
    await ctx.http().get('/platform/resale/sms-stock').set(auth(a.ownerToken)).expect(403);
  });

  it('tells the owner when one provider is below its level, or has not said what is left for a day', async () => {
    const stock = ctx.app.get(SmsStockService);
    const alerts = ctx.app.get(AlertsService);
    const notify = jest.spyOn(alerts, 'notify').mockResolvedValue(undefined);
    const resolve = jest.spyOn(alerts, 'resolve').mockResolvedValue(undefined);
    const keys = () => notify.mock.calls.map(([p]) => p.key).filter((k) => k?.startsWith('sms.stock_level:') || k?.startsWith('sms.stock_unread:'));
    ask.mockResolvedValue({ success: true, sms_balance: 9_000_000 });
    const [p] = (await stock.refresh()).providers;
    notify.mockClear();
    expect((await stock.setLevel(p.id, 9_500_000)).providers[0]).toMatchObject({ low: true, lowSms: 9_500_000, unread: false });
    expect(keys()).toEqual([`sms.stock_level:${p.id}`]);
    // Changing the key or price of the provider keeps the level.
    await ctx.app.get(PlatformSmsService).save(p.id, { provider: 'texin', costKesPerSegment: 0.3 });
    expect((await stock.overview()).providers[0].lowSms).toBe(9_500_000);

    notify.mockClear();
    resolve.mockClear();
    const open = jest.spyOn(alerts, 'open').mockResolvedValue(new Set([`sms.stock_level:${p.id}`, 'sms.stock_level:gone']));
    await stock.setLevel(p.id, null);
    expect(keys()).toEqual([]);
    expect(resolve.mock.calls.map(([k]) => k).sort()).toEqual([`sms.stock_level:${p.id}`, 'sms.stock_level:gone'].sort());
    open.mockRestore();

    ask.mockRejectedValue(new Error('HTTP 401'));
    expect((await stock.refresh()).providers[0]).toMatchObject({ unread: false, error: 'HTTP 401' });
    expect(keys()).toEqual([]);
    await q(`update platform_sms_gateways set stock_failing_since = now() - interval '25 hours' where id = $1`, [p.id]);
    expect((await stock.refresh()).providers[0]).toMatchObject({ unread: true, stockSms: 9_000_000 });
    expect(keys()).toEqual([`sms.stock_unread:${p.id}`]);
    ask.mockResolvedValue({ success: true, sms_balance: 9_000_000 });
    expect((await stock.refresh()).providers[0]).toMatchObject({ unread: false, error: null });
    await ctx.http().put(`/platform/resale/sms-stock/${p.id}/level`).set(auth(a.ownerToken)).send({ lowSms: 5 }).expect(403);
  });
});
