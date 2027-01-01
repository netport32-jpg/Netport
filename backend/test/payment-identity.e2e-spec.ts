import { UsageService } from '../src/usage/usage.service';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SubscriberPrincipal } from '../src/common/principal';
import { encryptSecret } from '../src/common/crypto';
import { DatabaseService, type Tx } from '../src/database/database.service';
import { ADAPTERS } from '../src/payments/gateways/gateway-providers';
import { MpesaCallbacksService } from '../src/payments/mpesa/callbacks.service';
import { PaymentsProcessor } from '../src/payments/payments.processor';
import { PaymentsService } from '../src/payments/payments.service';
import { SaasInvoicingService } from '../src/platform/saas-invoicing.service';
import { auth, createCustomer, createTestContext, enrollTotp, inviteStaff, receipt, setupTenant, staffLogin, stepUp, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(180_000);

type Row = Record<string, any>;
type Customer = { id: string; accountNumber: string; phone: string };

/**
 * Which payment is which: only the provider's code identifies one, typed codes are claims, and a
 * payment that may be a repeat waits for a person. Numbers are the cases of the payment integrity plan.
 */
describe('Payments: identity', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let b: TenantFixture;

  let started = new Date(0);

  const rows = async (q: string, p: unknown[] = []) => (await ctx.admin.query(q, p)).rows as Row[];
  const one = async (id: string) => (await rows('select * from payments where id = $1', [id]))[0];
  const byCode = async (code: string) => rows('select * from payments where provider_receipt = $1', [code]);
  const balance = async (c: Customer) => (await rows('select coalesce(sum(amount), 0)::int as n from customer_credits where customer_id = $1', [c.id]))[0].n as number;
  const post = (path: string, body: object, token = t.ownerToken) => ctx.http().post(path).set(auth(token)).send(body);
  const get = async (path: string, token = t.ownerToken) => (await ctx.http().get(path).set(auth(token)).expect(200)).body;
  const eat = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString().replace(/\D/g, '').slice(0, 14);

  /** A Paybill message from M-Pesa, sent now unless a time is given. */
  const paybill = (o: { code: string; amount: number | string; ref: string; phone?: string; at?: Date; shortcode?: string }, isp = t) =>
    ctx
      .http()
      .post(`/webhooks/lnm/c2b/${isp.webhookToken}/confirm`)
      .send({
        TransactionType: 'Pay Bill',
        TransID: o.code,
        TransTime: eat(o.at ?? new Date()),
        TransAmount: String(o.amount),
        BusinessShortCode: o.shortcode ?? t.shortcode,
        BillRefNumber: o.ref,
        MSISDN: o.phone ?? '254700000000',
        FirstName: 'JANE',
      })
      .expect(200);
  const stk = (checkout: string, o: { amount: number; code: string; phone: string }, isp = t) =>
    ctx.http().post(`/webhooks/lnm/stk/${isp.webhookToken}`).send(stkCallback(checkout, { amount: o.amount, receipt: o.code, phone: o.phone })).expect(200);

  async function prompt(c: Customer, amount: number) {
    const res = await post('/payments/initiate', { idempotencyKey: uniq('idem-'), customerId: c.id, amount }).expect(201);
    return { id: res.body.id as string, checkout: ctx.daraja.pushes.at(-1)!.checkoutRequestId };
  }
  /** Paid by prompt and credited on M-Pesa's answer to a status check, which carries no code. */
  async function paidWithoutCode(c: Customer, amount: number) {
    const p = await prompt(c, amount);
    await ctx.admin.query(`update payments set created_at = now() - interval '2 minutes' where id = $1`, [p.id]);
    ctx.daraja.queryResults.set(p.checkout, { resultCode: '0', resultDesc: 'ok' });
    await ctx.app.get(PaymentsService).queryStk(t.tenantId, p.id);
    expect(await one(p.id)).toMatchObject({ status: 'success', provider_receipt: null });
    return p;
  }
  const claim = async (c: Customer, code: string, amount: number) =>
    (await post('/me/payments/claim', { provider: 'mpesa', reference: code, amount }, await subscriberLogin(ctx, t, c.phone)).expect(201)).body as Row;
  const repeatCheck = (mode: 'off' | 'compare' | 'on', isp = t) =>
    ctx.admin.query(
      `insert into payment_rules (tenant_id, repeat_check) values ($1, $2) on conflict (tenant_id) do update set repeat_check = excluded.repeat_check`,
      [isp.tenantId, mode],
    );
  const emails = (subject: RegExp) => ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === t.ownerEmail && subject.test(String(j.data.subject)));
  const statement = (lines: { code: string; amount: number | string; ref: string; at?: Date }[]) =>
    ['Receipt No.,Completion Time,Paid In,A/C No.,Transaction Status', ...lines.map((l) => `${l.code},${(l.at ?? new Date()).toISOString()},${l.amount},${l.ref},Completed`)].join('\n');
  const importCsv = async (csv: string) => (await post('/payments/statements/import', { csv, provider: 'mpesa' }).expect(201)).body as Row;

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: 1500 });
    b = await setupTenant(ctx, { planPrice: 1500 });
  });
  afterAll(async () => ctx?.close());

  beforeEach(() => {
    started = new Date();
  });

  /** The sums that must hold after every test, whatever happened in it. */
  afterEach(async () => {
    for (const isp of [t, b]) {
      // One credit line of the received amount for each credited payment, none for any other.
      expect(
        await rows(
          `select p.id, p.status from payments p left join customer_credits c on c.payment_id = p.id and c.kind = 'payment'
            where p.tenant_id = $1 group by p.id
           having coalesce(sum(c.amount), 0) <> case when p.credited_at is null then 0 else p.amount_received end or count(c.id) > 1`,
          [isp.tenantId],
        ),
      ).toEqual([]);
      // "Successful" means credited.
      expect(await rows(`select id from payments where tenant_id = $1 and status in ('success', 'reversed') and credited_at is null`, [isp.tenantId])).toEqual([]);
      // No refund larger than the payment, and each approved one has its line.
      expect(
        await rows(
          `select r.payment_id from reversal_requests r join payments p on p.id = r.payment_id where r.tenant_id = $1 and r.status in ('approved', 'completed')
            group by r.payment_id, p.amount_received having sum(r.amount) > p.amount_received
               or sum(r.amount) <> (select -coalesce(sum(c.amount), 0) from customer_credits c where c.payment_id = r.payment_id and c.kind = 'reversal')`,
          [isp.tenantId],
        ),
      ).toEqual([]);
      // Money moved between customers adds up to nothing, and all lines together are the money received less refunds and use.
      const [sum] = await rows(
        `select coalesce(sum(amount) filter (where kind = 'transfer'), 0)::int as moved,
                coalesce(sum(amount) filter (where kind in ('payment', 'reversal')), 0)::int as net from customer_credits where tenant_id = $1`,
        [isp.tenantId],
      );
      expect(sum.moved).toBe(0);
      const [net] = await rows(
        `select (select coalesce(sum(amount_received), 0) from payments where tenant_id = $1 and credited_at is not null)::int
              - (select coalesce(sum(amount), 0) from reversal_requests where tenant_id = $1 and status in ('approved', 'completed'))::int as n`,
        [isp.tenantId],
      );
      expect(sum.net).toBe(net.n);
      // The balance staff see is the sum of the customer's lines (customers this test touched).
      for (const r of await rows(`select customer_id, sum(amount)::int as total from customer_credits where tenant_id = $1 group by 1 having max(created_at) >= $2`, [isp.tenantId, started])) {
        const res = await ctx.http().get(`/customers/${r.customer_id}`).set(auth(isp.ownerToken));
        if (res.status === 200) expect({ id: r.customer_id, credit: res.body.credit }).toEqual({ id: r.customer_id, credit: r.total });
      }
    }
  });

  // ---------------------------------------------------------------- Same payment heard more than once

  it('1: the same prompt message 20 times at once credits once', async () => {
    const c = await createCustomer(ctx, t);
    const p = await prompt(c, 300);
    const code = receipt();
    await Promise.all(Array.from({ length: 20 }, () => stk(p.checkout, { amount: 300, code, phone: c.phone })));
    expect(await balance(c)).toBe(300);
  });

  it('2: prompt message, status check and Paybill message together credit once', async () => {
    const c = await createCustomer(ctx, t);
    const p = await prompt(c, 310);
    const code = receipt();
    await ctx.admin.query(`update payments set created_at = now() - interval '2 minutes' where id = $1`, [p.id]);
    ctx.daraja.queryResults.set(p.checkout, { resultCode: '0', resultDesc: 'ok' });
    await Promise.all([
      stk(p.checkout, { amount: 310, code, phone: c.phone }),
      ctx.app.get(PaymentsService).queryStk(t.tenantId, p.id),
      paybill({ code, amount: 310, ref: c.accountNumber, phone: c.phone }),
    ]);
    // A message that lost a race is finished by the recovery job, as in real life.
    await ctx.admin.query(`update mpesa_callbacks set created_at = now() - interval '2 minutes' where result in ('received', 'error')`);
    await ctx.app.get(MpesaCallbacksService).retryUnfinished();
    expect(await balance(c)).toBe(310);
    expect(await byCode(code)).toHaveLength(1);
  });

  // ---------------------------------------------------------------- Claims

  it('3: a claimed code is credited once when the payment arrives, and the claim is closed', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    const cl = await claim(c, code, 500);
    expect(cl).toMatchObject({ status: 'pending_approval', providerRef: null, claimedRef: code });
    await paybill({ code, amount: 450, ref: c.accountNumber });
    // The real amount counts, not the claimed one.
    expect(await balance(c)).toBe(450);
    expect(await byCode(code)).toHaveLength(1);
    expect(await rows(`select id from payments where customer_id = $1 and status = 'pending_approval'`, [c.id])).toEqual([]);
    await post(`/payments/${cl.id}/approve`, {}).expect(409);
    expect(await balance(c)).toBe(450);
  });

  it('3: a payment to a wrong account number goes to the only customer who claimed its code', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    await claim(c, code, 400);
    await paybill({ code, amount: 400, ref: 'TYPO-1' });
    expect(await balance(c)).toBe(400);
    expect(await byCode(code)).toMatchObject([{ status: 'success', customer_id: c.id }]);
  });

  it('3: a payment by prompt closes the claim made for it', async () => {
    const c = await createCustomer(ctx, t);
    const p = await prompt(c, 320);
    const code = receipt();
    const cl = await claim(c, code, 320);
    await stk(p.checkout, { amount: 320, code, phone: c.phone });
    expect(await balance(c)).toBe(320);
    expect(await one(p.id)).toMatchObject({ status: 'success', provider_receipt: code });
    expect(await one(cl.id)).toMatchObject({ status: 'duplicate', duplicate_of_id: p.id });
  });

  it('3: approving a claim first, then hearing from M-Pesa, credits once', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    const cl = await claim(c, code, 600);
    await post(`/payments/${cl.id}/approve`, {}).expect(201);
    await paybill({ code, amount: 600, ref: c.accountNumber });
    await paybill({ code, amount: 600, ref: c.accountNumber });
    expect(await balance(c)).toBe(600);
  });

  it('4: a payment is credited although a claim with its code was rejected', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    const cl = await claim(c, code, 700);
    await post(`/payments/${cl.id}/reject`, { reason: 'Not found yet' }).expect(201);
    await paybill({ code, amount: 700, ref: c.accountNumber });
    expect(await balance(c)).toBe(700);
    expect((await one(cl.id)).status).toBe('failed');
  });

  it("5: someone else's claim does not stop the real payer from being credited", async () => {
    const payer = await createCustomer(ctx, t);
    const stranger = await createCustomer(ctx, t);
    const code = receipt();
    const cl = await claim(stranger, code, 800);
    await paybill({ code, amount: 800, ref: payer.accountNumber, phone: payer.phone });
    expect(await balance(payer)).toBe(800);
    expect(await balance(stranger)).toBe(0);
    expect((await one(cl.id)).status).toBe('failed');
    await post(`/payments/${cl.id}/approve`, {}).expect(409);
  });

  it('5: two customers may claim one code; staff can credit it only once', async () => {
    const c1 = await createCustomer(ctx, t);
    const c2 = await createCustomer(ctx, t);
    const code = receipt();
    const a = await claim(c1, code, 250);
    const z = await claim(c2, code, 250);
    await post(`/payments/${a.id}/approve`, {}).expect(201);
    expect((await post(`/payments/${z.id}/approve`, {}).expect(409)).body.error).toBe('PAYMENT_ALREADY_RECORDED');
    expect([await balance(c1), await balance(c2)]).toEqual([250, 0]);
  });

  it('5: a payment claimed by two customers waits for staff', async () => {
    const c1 = await createCustomer(ctx, t);
    const c2 = await createCustomer(ctx, t);
    const code = receipt();
    await claim(c1, code, 260);
    const z = await claim(c2, code, 260);
    await paybill({ code, amount: 260, ref: 'NOBODY' });
    expect([await balance(c1), await balance(c2)]).toEqual([0, 0]);
    const waiting = (await get('/payments/suspense')).data.find((p: Row) => p.providerRef === code);
    expect(waiting).toBeDefined();
    // Approving either the claim or the payment credits that customer once.
    await post(`/payments/${z.id}/approve`, {}).expect(201);
    expect([await balance(c1), await balance(c2)]).toEqual([0, 260]);
    expect(await byCode(code)).toMatchObject([{ status: 'success', customer_id: c2.id }]);
  });

  it('5: a claim approved for the wrong customer is reported when the payment names another', async () => {
    const payer = await createCustomer(ctx, t);
    const stranger = await createCustomer(ctx, t);
    const code = receipt();
    const cl = await claim(stranger, code, 270);
    await post(`/payments/${cl.id}/approve`, {}).expect(201);
    await paybill({ code, amount: 270, ref: payer.accountNumber });
    expect([await balance(payer), await balance(stranger)]).toEqual([0, 270]);
    expect(emails(new RegExp(code))).toHaveLength(1);
  });

  it('a code recorded by staff or by another system does not reserve it either', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    const m = (await post('/payments/manual', { customerId: c.id, amount: 330, provider: 'mpesa', reference: code }).expect(201)).body;
    await paybill({ code, amount: 330, ref: c.accountNumber });
    expect(await balance(c)).toBe(330);
    await post(`/payments/${m.id}/approve`, {}).expect(409);
    expect(await balance(c)).toBe(330);
  });

  it('a payment credited by another system is confirmed, not repeated, by M-Pesa', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    const record = () =>
      ctx.app
        .get(DatabaseService)
        .withTenant(t.tenantId, () => ctx.app.get(PaymentsService).recordFromApi(t.tenantId, { id: 'k1', name: 'Shop' }, { customerId: c.id, amount: 340, provider: 'mpesa', reference: code }, true));
    expect(await record()).toMatchObject({ status: 'success', providerRef: code });
    await expect(record()).rejects.toMatchObject({ response: { error: 'REFERENCE_ALREADY_USED' } });
    await paybill({ code, amount: 340, ref: c.accountNumber });
    expect(await balance(c)).toBe(340);
    expect(emails(new RegExp(code))).toHaveLength(0);
  });

  it('moves only the typed codes of payments that were never credited when it is released', async () => {
    const c = await createCustomer(ctx, t);
    const insert = async (method: string, status: string, code: string, credited = false) =>
      (
        await rows(
          `insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, provider_receipt, credited_at) values ($1, $2, 'bank', $3, $4, 90, $5, $6, $7) returning id`,
          [t.tenantId, c.id, method, status, credited ? 90 : null, code, credited ? new Date() : null],
        )
      )[0].id as string;
    const waiting = await insert('claim', 'pending_approval', receipt());
    const rejected = await insert('manual', 'failed', receipt());
    const real = await insert('c2b', 'pending_approval', receipt());
    const done = await insert('claim', 'success', receipt(), true);
    await ctx.admin.query(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id) values ($1, $2, 90, 'payment', $3)`, [t.tenantId, c.id, done]);
    const before = await Promise.all([waiting, rejected, real, done].map(one));
    const sqlFile = readFileSync(resolve(__dirname, '../drizzle/0047_payment_codes.sql'), 'utf8');
    // The whole file, twice: it must be safe to run again.
    for (let i = 0; i < 2; i++) for (const q of sqlFile.split('--> statement-breakpoint')) await ctx.admin.query(q);
    const after = await Promise.all([waiting, rejected, real, done].map(one));
    for (const i of [0, 1]) expect(after[i]).toEqual({ ...before[i], provider_receipt: null, claimed_reference: before[i].provider_receipt });
    expect(after.slice(2)).toEqual(before.slice(2));
    expect(await rows(`select data->>'reference' as code from payment_events where payment_id = $1 and type = 'code_to_claim'`, [waiting])).toEqual([{ code: before[0].provider_receipt }]);
    expect(await balance(c)).toBe(90);
  });

  // ---------------------------------------------------------------- Equal payments

  it('6a: two equal payments with different codes are both credited', async () => {
    const c = await createCustomer(ctx, t);
    const at = new Date();
    const codes = [receipt(), receipt()];
    await Promise.all(codes.map((code) => paybill({ code, amount: 350, ref: c.accountNumber, at })));
    expect(await balance(c)).toBe(700);
  });

  it('6a: a second equal payment whose code went to the first prompt is still credited', async () => {
    const c = await createCustomer(ctx, t);
    const first = await paidWithoutCode(c, 360);
    const [x, y] = [receipt(), receipt()];
    await paybill({ code: y, amount: 360, ref: c.accountNumber });
    // The prompt's own message shows that y was another payment.
    await stk(first.checkout, { amount: 360, code: x, phone: c.phone });
    await stk(first.checkout, { amount: 360, code: x, phone: c.phone });
    expect(await balance(c)).toBe(720);
    expect(await byCode(x)).toHaveLength(1);
    expect(await byCode(y)).toHaveLength(1);
  });

  describe('possible repeats', () => {
    beforeAll(() => repeatCheck('on'));
    afterAll(() => repeatCheck('off'));

    async function held(amount: number) {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, amount);
      const code = receipt();
      await paybill({ code, amount, ref: c.accountNumber });
      const [h] = await byCode(code);
      return { c, first, code, held: h };
    }

    it('6b: an equal payment is held while the first has no code, and the ISP sees it', async () => {
      const { c, first, code, held: h } = await held(410);
      expect(await balance(c)).toBe(410);
      expect(h).toMatchObject({ status: 'pending_approval', customer_id: c.id, held_against_id: first.id, credited_at: null });
      expect((await one(first.id)).provider_receipt).toBeNull();
      const list = await get('/payments/held');
      expect(list.data.find((p: Row) => p.id === h.id)).toMatchObject({ providerRef: code, heldAgainst: { id: first.id, amount: 410 }, customerName: 'Jane Subscriber' });
      // Not decided by the ordinary buttons, which do not ask the question.
      expect((await post(`/payments/${h.id}/approve`, {}).expect(409)).body.error).toBe('PAYMENT_HELD');
      await post(`/payments/${h.id}/reject`, { reason: 'not ours' }).expect(409);
    });

    it('6c: decided "separate", it is credited once', async () => {
      const { c, held: h } = await held(420);
      expect((await post(`/payments/${h.id}/held`, { decision: 'separate' }).expect(201)).body.status).toBe('success');
      expect((await post(`/payments/${h.id}/held`, { decision: 'same' }).expect(409)).body.error).toBe('PAYMENT_NOT_HELD');
      expect(await balance(c)).toBe(840);
      expect(await rows('select kind, decided_by_id is not null as person from payment_decisions where payment_id = $1', [h.id])).toEqual([{ kind: 'held_separate', person: true }]);
    });

    it('6c: decided "same", the first payment gets the code and nothing is credited', async () => {
      const { c, first, code, held: h } = await held(430);
      await post(`/payments/${h.id}/held`, { decision: 'same' }).expect(201);
      expect(await balance(c)).toBe(430);
      expect(await one(h.id)).toMatchObject({ status: 'duplicate', duplicate_of_id: first.id });
      expect((await one(first.id)).provider_receipt).toBe(code);
      await paybill({ code, amount: 430, ref: c.accountNumber });
      await stk(first.checkout, { amount: 430, code, phone: c.phone });
      expect(await balance(c)).toBe(430);
    });

    it('29: after 24 hours the ISP is told once; the money stays visible and is not income', async () => {
      const { held: h, code } = await held(440);
      const before = (await get('/analytics/admin')).revenue30;
      const sweep = () => ctx.app.get(PaymentsProcessor).sweep();
      await sweep();
      expect(emails(/waiting for your decision/)).toHaveLength(0);
      await ctx.admin.query(`update payments set held_at = now() - interval '25 hours' where id = $1`, [h.id]);
      await sweep();
      await sweep();
      expect(emails(/waiting for your decision/)).toHaveLength(1);
      expect(String(emails(/waiting for your decision/)[0].data.text)).toContain(code);
      expect((await get('/analytics/admin')).revenue30).toBe(before);
      expect((await get('/payments/held')).data.map((p: Row) => p.id)).toContain(h.id);
    });

    it('30: two employees deciding at the same time: one decision counts', async () => {
      const { c, held: h } = await held(450);
      const other = await inviteStaff(ctx, t, 'accounting');
      await enrollTotp(ctx, other.token, other.email);
      const res = await Promise.all([post(`/payments/${h.id}/held`, { decision: 'separate' }), post(`/payments/${h.id}/held`, { decision: 'same' }, other.token)]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      const [d] = await rows('select kind from payment_decisions where payment_id = $1', [h.id]);
      expect(await balance(c)).toBe(d.kind === 'held_separate' ? 900 : 450);
    });

    it("31: when the first payment's code arrives and differs, the held one is credited by itself", async () => {
      const { c, first, held: h } = await held(460);
      await stk(first.checkout, { amount: 460, code: receipt(), phone: c.phone });
      expect(await balance(c)).toBe(920);
      expect((await one(h.id)).status).toBe('success');
      expect(await rows('select kind, decided_by_id from payment_decisions where payment_id = $1', [h.id])).toEqual([{ kind: 'held_separate', decided_by_id: null }]);
    });

    it("31: when the first payment's code arrives and is the same, the held one is closed", async () => {
      const { c, first, code, held: h } = await held(470);
      await stk(first.checkout, { amount: 470, code, phone: c.phone });
      expect(await balance(c)).toBe(470);
      expect(await one(h.id)).toMatchObject({ status: 'duplicate', duplicate_of_id: first.id });
      expect((await one(first.id)).provider_receipt).toBe(code);
    });

    it('32: two customers paying the same amount in the same minute each get their own', async () => {
      const [c1, c2] = [await createCustomer(ctx, t), await createCustomer(ctx, t)];
      await paidWithoutCode(c1, 480);
      const at = new Date();
      await Promise.all([paybill({ code: receipt(), amount: 480, ref: c2.accountNumber, at })]);
      expect([await balance(c1), await balance(c2)]).toEqual([480, 480]);
    });

    it('a payment made long before or after the first is not a possible repeat', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 490);
      await ctx.admin.query(`update payments set created_at = now() - interval '3 hours' where id = $1`, [first.id]);
      await paybill({ code: receipt(), amount: 490, ref: c.accountNumber });
      expect(await balance(c)).toBe(980);
    });
  });

  it('compare: acts as today and records what the new rule would have done', async () => {
    await repeatCheck('compare');
    const c = await createCustomer(ctx, t);
    const first = await paidWithoutCode(c, 510);
    const code = receipt();
    await paybill({ code, amount: 510, ref: c.accountNumber });
    await repeatCheck('off');
    expect(await balance(c)).toBe(510);
    expect((await one(first.id)).provider_receipt).toBe(code);
    expect(await rows(`select data->>'code' as code from payment_events where payment_id = $1 and type = 'would_hold'`, [first.id])).toEqual([{ code }]);
  });

  // ---------------------------------------------------------------- Statement files

  it('7: a statement line for a payment credited without a code is not credited again', async () => {
    const c = await createCustomer(ctx, t);
    const first = await paidWithoutCode(c, 520);
    const code = receipt();
    const res = await importCsv(statement([{ code, amount: 520, ref: c.accountNumber }]));
    expect(await balance(c)).toBe(520);
    // It could also be a second payment, so it is held for staff.
    expect(res).toMatchObject({ credited: 0, held: 1 });
    const [h] = await byCode(code);
    await post(`/payments/${h.id}/held`, { decision: 'same' }).expect(201);
    expect(await balance(c)).toBe(520);
    expect((await one(first.id)).provider_receipt).toBe(code);
  });

  it('7: a statement line confirms the prompt that is still waiting, once', async () => {
    const c = await createCustomer(ctx, t);
    const p = await prompt(c, 530);
    const code = receipt();
    await importCsv(statement([{ code, amount: 530, ref: c.accountNumber }]));
    await stk(p.checkout, { amount: 530, code, phone: c.phone });
    expect(await balance(c)).toBe(530);
    expect(await one(p.id)).toMatchObject({ status: 'success', provider_receipt: code });
  });

  it('8: importing the same file twice changes nothing', async () => {
    const c = await createCustomer(ctx, t);
    const claimed = receipt();
    await claim(c, claimed, 540);
    const csv = statement([
      { code: claimed, amount: 540, ref: '' },
      { code: receipt(), amount: 550, ref: c.accountNumber },
      { code: receipt(), amount: 560, ref: 'UNKNOWN' },
    ]);
    expect(await importCsv(csv)).toMatchObject({ rows: 3, credited: 2, matchedClaims: 1, unmatched: 1, duplicates: 0 });
    const state = () => rows(`select id, status, amount_received, provider_receipt from payments where tenant_id = $1 order by id`, [t.tenantId]);
    const before = await state();
    expect(await importCsv(csv)).toMatchObject({ rows: 3, credited: 0, matchedClaims: 0, unmatched: 0, duplicates: 3 });
    expect(await state()).toEqual(before);
    expect(await balance(c)).toBe(1090);
  });

  // ---------------------------------------------------------------- Order and amounts

  it('9 and 10: success after the prompt expired is credited once; a later failure changes nothing', async () => {
    const c = await createCustomer(ctx, t);
    const p = await prompt(c, 570);
    await ctx.app.get(PaymentsService).expireStk(t.tenantId, p.id);
    const code = receipt();
    await stk(p.checkout, { amount: 570, code, phone: c.phone });
    await stk(p.checkout, { amount: 570, code, phone: c.phone });
    await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(p.checkout, { amount: 570, receipt: code, phone: c.phone, resultCode: 1032 })).expect(200);
    expect((await one(p.id)).status).toBe('success');
    expect(await balance(c)).toBe(570);
  });

  it('15 and 16: too little waits as credit, the rest pays the period, too much stays as credit', async () => {
    const c = await createCustomer(ctx, t, t.planId);
    await subscriberLogin(ctx, t, c.phone);
    await post(`/customers/${c.id}/subscription`, { planId: t.planId });
    await paybill({ code: receipt(), amount: 1000, ref: c.accountNumber });
    expect(await balance(c)).toBe(1000);
    await paybill({ code: receipt(), amount: 700, ref: c.accountNumber });
    expect(await balance(c)).toBe(200);
    expect((await get(`/customers/${c.id}`)).subscription.status).toBe('active');
  });

  it('18: cents are kept exactly; whole shillings are credited and the rest is shown', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    await paybill({ code, amount: '1499.75', ref: c.accountNumber });
    const [p] = await byCode(code);
    expect(p).toMatchObject({ amount_received: 1499, amount_received_cents: '149975' });
    expect(await balance(c)).toBe(1499);
    expect(await get(`/payments/${p.id}`)).toMatchObject({ amountReceived: 1499, amountReceivedExact: 1499.75 });

    const line = receipt();
    await importCsv(statement([{ code: line, amount: '80.40', ref: c.accountNumber }]));
    expect((await byCode(line))[0]).toMatchObject({ amount_received: 80, amount_received_cents: '8040' });

    // Less than a shilling is recorded, not dropped.
    const small = receipt();
    await paybill({ code: small, amount: '0.40', ref: c.accountNumber });
    expect((await byCode(small))[0]).toMatchObject({ status: 'pending_approval', amount_received_cents: '40' });
  });

  // ---------------------------------------------------------------- Income

  it('the command for the setting reports without changing anything, and sets it for one ISP', async () => {
    const run = (...args: string[]) => execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/cli/payment-rules.ts', ...args], { cwd: resolve(__dirname, '..'), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, stdio: 'pipe' });
    const mode = async () => (await rows(`select repeat_check from payment_rules where tenant_id = $1`, [b.tenantId]))[0]?.repeat_check;
    const before = await mode();
    expect(run('report')).toContain(b.slug);
    expect(await mode()).toBe(before);
    run('set', b.slug, 'compare');
    expect(await mode()).toBe('compare');
    expect(() => run('set', b.slug, 'maybe')).toThrow(/usage/);
    expect(() => run('set', 'no-such-isp', 'on')).toThrow(/No ISP/);
    await repeatCheck('off', b);
  });

  it('19: a repeat is not income anywhere, old repeats included', async () => {
    const isp = await setupTenant(ctx, { planPrice: 1500 });
    const c = await createCustomer(ctx, isp);
    const insert = (amount: number, status: string, raw: object | null, provider = 'mpesa') =>
      ctx.admin.query(
        `insert into payments (tenant_id, customer_id, provider, method, status, amount, amount_received, paid_at, credited_at, raw)
         values ($1, $2, $3, 'stk', $4, $5, $5, now(), $6, $7) returning id`,
        [isp.tenantId, c.id, provider, status, amount, status === 'success' && !raw ? new Date() : null, raw],
      );
    const first = (await insert(1000, 'success', null)).rows[0].id as string;
    await insert(1000, 'success', { duplicateOf: first, receipt: 'OLD0001' });
    await insert(1000, 'duplicate', null);
    await insert(200, 'success', null, 'pesapal');
    // Part of a payment given back is not income either.
    await ctx.admin.query(`insert into reversal_requests (tenant_id, payment_id, amount, reason, status, requested_by_id) values ($1, $2, 300, 'x', 'approved', gen_random_uuid())`, [isp.tenantId, first]);

    const day = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const biz = await ctx.http().get('/analytics/business').query({ from: day, to: day }).set(auth(isp.ownerToken)).expect(200);
    expect(biz.body.money).toMatchObject({ revenue: 900, payments: 2 });
    expect((await get('/analytics/admin', isp.ownerToken)).revenue30).toBe(900);
    const today = await get('/dashboard/today', isp.ownerToken);
    expect(JSON.stringify(today)).toContain('900');
    expect(JSON.stringify(today)).not.toContain('2200');
    const service: unknown = ctx.app.get(SaasInvoicingService);
    const invoicing = service as { basis(tx: Tx, id: string, from: Date, to: Date): Promise<{ collectionsKes: number }> };
    const basis = await ctx.app.get(DatabaseService).asSystem((tx) => invoicing.basis(tx, isp.tenantId, new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000)));
    expect(basis.collectionsKes).toBe(900);

    const report = await get('/finance/payment-duplicates', isp.ownerToken);
    expect(report).toMatchObject({ meta: { total: 1 }, overstated: 1000, recordedSince: 1 });
    expect(report.data[0]).toMatchObject({ amount: 1000, firstPaymentId: first });
    await ctx.admin.query('delete from tenants where id = $1', [isp.tenantId]);
  });

  // ---------------------------------------------------------------- Recovery and refusals

  it('22 and 39: messages kept but not processed, or sent again after a restore, credit once', async () => {
    const c = await createCustomer(ctx, t);
    const codes = [receipt(), receipt()];
    for (const code of codes) await paybill({ code, amount: 580, ref: c.accountNumber });
    expect(await balance(c)).toBe(1160);
    await ctx.admin.query(`update mpesa_callbacks set result = 'received', attempts = 1, created_at = now() - interval '5 minutes' where trans_id = any($1)`, [codes]);
    await ctx.app.get(MpesaCallbacksService).retryUnfinished();
    for (const code of codes) await paybill({ code, amount: 580, ref: c.accountNumber });
    expect(await balance(c)).toBe(1160);
  });

  it('23: when the message cannot be saved, the provider is not told it was accepted', async () => {
    const c = await createCustomer(ctx, t);
    const callbacks: unknown = ctx.app.get(MpesaCallbacksService);
    const save = jest.spyOn(callbacks as { log: () => Promise<string> }, 'log').mockRejectedValueOnce(new Error('database refused'));
    const res = await ctx
      .http()
      .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
      .send({ TransID: receipt(), TransAmount: '100', BusinessShortCode: t.shortcode, BillRefNumber: c.accountNumber });
    save.mockRestore();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await balance(c)).toBe(0);
  });

  it("26 and 27: a message at another ISP's address, or for another receiving account, credits nobody", async () => {
    const c = await createCustomer(ctx, t);
    const p = await prompt(c, 590);
    await stk(p.checkout, { amount: 590, code: receipt(), phone: c.phone }, b);
    await paybill({ code: receipt(), amount: 590, ref: c.accountNumber }, b);
    await paybill({ code: receipt(), amount: 590, ref: c.accountNumber, shortcode: '111222' });
    expect(await balance(c)).toBe(0);
    expect((await one(p.id)).status).toBe('processing');
  });

  it('33: a payment without a known account waits; the phone number never decides', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    await paybill({ code, amount: 610, ref: 'WHO-KNOWS', phone: c.phone });
    expect(await balance(c)).toBe(0);
    expect(await byCode(code)).toMatchObject([{ status: 'pending_approval', customer_id: null }]);
  });

  // ---------------------------------------------------------------- Refunds

  const refund = async (paymentId: string, body: object, token = t.ownerToken) => (await post(`/payments/${paymentId}/reversals`, { reason: 'Paid by mistake', ...body }, token).expect(201)).body as Row;

  it('34 and 35: a refund keeps the first line and links its own; part refunds stop at the amount received', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    await paybill({ code, amount: 900, ref: c.accountNumber });
    const [p] = await byCode(code);
    const maker = await inviteStaff(ctx, t, 'accounting');
    for (let i = 0; i < 3; i++) {
      const r = await refund(p.id, { amount: 300 }, maker.token);
      await post(`/payments/reversals/${r.id}/approve`, {}).expect(201);
      if (i < 2) expect((await one(p.id)).status).toBe('success');
      await post(`/payments/reversals/${r.id}/complete`, { reference: `REF${i}000` }).expect(201);
    }
    await post(`/payments/${p.id}/reversals`, { amount: 1, reason: 'one too many' }).expect(409);
    expect(await balance(c)).toBe(0);
    expect((await one(p.id)).status).toBe('reversed');
    const lines = await rows(`select kind, amount, reversal_id is not null as linked from customer_credits where payment_id = $1 order by created_at`, [p.id]);
    expect(lines).toEqual([{ kind: 'payment', amount: 900, linked: false }, ...Array.from({ length: 3 }, () => ({ kind: 'reversal', amount: -300, linked: true }))]);
    const [r] = await rows('select requested_by_id, decided_by_id, self_approved from reversal_requests where payment_id = $1 limit 1', [p.id]);
    expect(r.requested_by_id).toBe(maker.id);
    expect(r.decided_by_id).not.toBe(maker.id);
    expect(r.self_approved).toBe(false);
  });

  it('25: two refunds at once cannot pass the amount', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    await paybill({ code, amount: 620, ref: c.accountNumber });
    const [p] = await byCode(code);
    const res = await Promise.all([1, 2].map(() => post(`/payments/${p.id}/reversals`, { amount: 400, reason: 'Paid twice' })));
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('the only person at an ISP may approve their own refund after confirming it is them, and it says so', async () => {
    const solo = await setupTenant(ctx, { planPrice: 1500 });
    const c = await createCustomer(ctx, solo);
    const code = receipt();
    await ctx.http().post(`/webhooks/lnm/c2b/${solo.webhookToken}/confirm`).send({ TransID: code, TransTime: eat(new Date()), TransAmount: '500', BusinessShortCode: solo.shortcode, BillRefNumber: c.accountNumber }).expect(200);
    const [p] = await byCode(code);
    const r = await refund(p.id, {}, solo.ownerToken);

    await ctx.admin.query(`update sessions set step_up_at = null where staff_user_id in (select id from staff_users where tenant_id = $1)`, [solo.tenantId]).catch(() => undefined);
    const fresh = await staffLogin(ctx, solo.slug, solo.ownerEmail);
    const blocked = await post(`/payments/reversals/${r.id}/approve`, {}, fresh);
    if (blocked.status !== 201) {
      expect(blocked.body.error).toBe('STEP_UP_REQUIRED');
      await stepUp(ctx, fresh, solo.ownerEmail);
      await post(`/payments/reversals/${r.id}/approve`, {}, fresh).expect(201);
    }
    expect(await rows('select self_approved, requested_by_id = decided_by_id as same from reversal_requests where id = $1', [r.id])).toEqual([{ self_approved: true, same: true }]);
    expect((await get('/payments/reversals', fresh)).data[0]).toMatchObject({ id: r.id, selfApproved: true });
    expect(await balance(c)).toBe(0);

    // With a second person, the rule of two applies again.
    await inviteStaff(ctx, solo, 'accounting');
    const code2 = receipt();
    await ctx.http().post(`/webhooks/lnm/c2b/${solo.webhookToken}/confirm`).send({ TransID: code2, TransTime: eat(new Date()), TransAmount: '500', BusinessShortCode: solo.shortcode, BillRefNumber: c.accountNumber }).expect(200);
    const r2 = await refund((await byCode(code2))[0].id, {}, fresh);
    expect((await post(`/payments/reversals/${r2.id}/approve`, {}, fresh).expect(403)).body.error).toBe('MAKER_CHECKER');
  });

  it('24: a reversal by the provider after success takes the credit back once and tells the ISP', async () => {
    const secret = 'whsec_identity_test_0001';
    const acc = await ctx
      .http()
      .post('/tenant/collection-accounts')
      .set(auth(b.ownerToken))
      .send({ type: 'paystack', displayName: 'Paystack', collectionMode: 'stk_live', paystackSecretKey: 'sk_test_0123456789abcdefABCDEF', paystackWebhookSecret: secret, isDefault: true })
      .expect(201);
    const path = new URL(acc.body.paystackWebhookUrl).pathname;
    const send = (body: object) => {
      const raw = JSON.stringify(body);
      const at = Math.floor(Date.now() / 1000);
      return ctx
        .http()
        .post(path)
        .set('Content-Type', 'application/json')
        .set('Paystack-Signature', `t=${at},v1=whk_test:${createHmac('sha512', secret).update(`${at}.`).update(raw).digest('hex')}`)
        .send(raw)
        .expect(200);
    };
    const c = await createCustomer(ctx, b);
    const res = await post('/payments/initiate', { idempotencyKey: uniq('idem-'), customerId: c.id, amount: 1000 }, b.ownerToken).expect(201);
    const ref = (await one(res.body.id)).checkout_request_id as string;
    // 27: another currency credits nobody, and is on the record.
    await send({ event: 'charge.success', data: { id: 77001, status: 'success', reference: ref, amount: 100_000, currency: 'USD' } });
    expect(await balance(c)).toBe(0);
    expect(await rows(`select 1 from payment_events where payment_id = $1 and type = 'paystack_currency_mismatch'`, [res.body.id])).toHaveLength(1);
    await send({ event: 'charge.success', data: { id: 77001, status: 'success', reference: ref, amount: 100_000, currency: 'KES' } });
    expect(await balance(c)).toBe(1000);

    const partial = { event: 'refund.processed', data: { transaction_reference: ref, refund_reference: 'RF-1', amount: 40_000, currency: 'KES', status: 'processed' } };
    await send(partial);
    await send(partial);
    expect(await balance(c)).toBe(600);
    expect((await one(res.body.id)).status).toBe('success');

    const full = { event: 'charge.reversed', data: { id: 77001, status: 'reversed', reference: ref, amount: 100_000, currency: 'KES' } };
    await send(full);
    await send(full);
    expect(await balance(c)).toBe(0);
    expect((await one(res.body.id)).status).toBe('reversed');
    expect(await rows('select source, amount, status from reversal_requests where payment_id = $1 order by created_at', [res.body.id])).toEqual([
      { source: 'provider', amount: 400, status: 'completed' },
      { source: 'provider', amount: 600, status: 'completed' },
    ]);
    expect(ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === b.ownerEmail && /taken back/.test(String(j.data.subject)))).toHaveLength(2);
  });

  it('24: a checkout reversed at the gateway after success takes the credit back once', async () => {
    const c = await createCustomer(ctx, t);
    const token = uniq('gw').padEnd(24, '0');
    await ctx.admin.query(`insert into payment_gateways (tenant_id, provider, secrets_enc, webhook_token) values ($1, 'pesapal', $2, $3)`, [t.tenantId, encryptSecret('{}', t.tenantId), token]);
    const [p] = await rows(
      `insert into payments (tenant_id, customer_id, provider, method, status, amount, checkout_request_id, expires_at) values ($1, $2, 'pesapal', 'checkout', 'processing', 700, $3, now() + interval '1 hour') returning id`,
      [t.tenantId, c.id, `trk-${token}`],
    );
    const verify = jest.spyOn(ADAPTERS.pesapal, 'verify');
    const message = () => ctx.http().get(`/webhooks/gateways/${token}`).query({ OrderTrackingId: `trk-${token}` }).expect(200);
    verify.mockResolvedValue({ state: 'paid', currency: 'KES', amount: 700.5, receipt: `PES${token.slice(0, 8)}`, paidAt: new Date() });
    await message();
    expect(await balance(c)).toBe(700);
    verify.mockResolvedValue({ state: 'reversed' });
    await message();
    await message();
    verify.mockRestore();
    expect(await balance(c)).toBe(0);
    expect(await one(p.id as string)).toMatchObject({ status: 'reversed', amount_received: 700, amount_received_cents: '70050' });
    await ctx.admin.query('delete from payment_gateways where webhook_token = $1', [token]);
  });

  // ---------------------------------------------------------------- Corrections

  it('36: moving a payment to the right customer makes two linked lines and edits nothing', async () => {
    const [wrong, right] = [await createCustomer(ctx, t), await createCustomer(ctx, t)];
    const code = receipt();
    await paybill({ code, amount: 630, ref: wrong.accountNumber });
    const [before] = await byCode(code);
    await post(`/payments/${before.id}/move`, { customerId: right.id, reason: 'Paid with the wrong account number' }).expect(201);
    expect([await balance(wrong), await balance(right)]).toEqual([0, 630]);
    const [after] = await byCode(code);
    expect(after).toEqual({ ...before, updated_at: after.updated_at });
    const lines = await rows(`select customer_id, amount, decision_id from customer_credits where kind = 'transfer' and payment_id = $1 order by amount`, [before.id]);
    expect(lines).toMatchObject([{ customer_id: wrong.id, amount: -630 }, { customer_id: right.id, amount: 630 }]);
    expect(lines[0].decision_id).toBe(lines[1].decision_id);
    expect(await rows('select kind, from_customer_id, to_customer_id, reason from payment_decisions where id = $1', [lines[0].decision_id])).toEqual([
      { kind: 'moved', from_customer_id: wrong.id, to_customer_id: right.id, reason: 'Paid with the wrong account number' },
    ]);
    expect((await post(`/payments/${before.id}/move`, { customerId: right.id, reason: 'again' }).expect(409)).body.error).toBe('PAYMENT_ALREADY_THERE');
    // Another ISP sees nothing of it, and cannot be given it.
    await post(`/payments/${before.id}/move`, { customerId: wrong.id, reason: 'not mine' }, b.ownerToken).expect(404);
    await post(`/payments/${before.id}/move`, { customerId: (await createCustomer(ctx, b)).id, reason: 'not theirs' }).expect(404);
    await post(`/payments/${before.id}/move`, { customerId: wrong.id, reason: 'no right' }, (await inviteStaff(ctx, t, 'marketing')).token).expect(403);

    // The payments list, its spreadsheet and the customer's own list follow the money.
    const listed = async (c: Customer) => ((await get(`/payments?customerId=${c.id}`)).data as Row[]);
    expect(await listed(wrong)).toEqual([]);
    expect(await listed(right)).toMatchObject([{ id: before.id, customerId: right.id, customerAccountNumber: right.accountNumber, movedFrom: { accountNumber: wrong.accountNumber } }]);
    const csv = (await ctx.http().get(`/payments/export.csv?customerId=${right.id}`).set(auth(t.ownerToken)).expect(200)).text;
    expect(csv.split('\n').find((l) => l.includes(code))).toContain(right.accountNumber);
    const own = async (c: Customer) => ((await get('/me/payments', await subscriberLogin(ctx, t, c.phone))).data as Row[]);
    expect(await own(wrong)).toEqual([]);
    expect(await own(right)).toMatchObject([{ id: before.id, phone: null, payerName: null, accountReference: null }]);

    // Statements and histories follow the money.
    const statement = (c: Customer) => ctx.app.get(UsageService).statementCsv(t.tenantId, c.id, new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000));
    const titles = async (c: Customer) => ((await get(`/customers/${c.id}/timeline`)).data as Row[]).map((i) => i.title as string);
    expect(await statement(wrong)).not.toContain(code);
    expect(await statement(right)).toContain(code);
    expect(await titles(wrong)).toContain('KES 630 moved to another customer');
    expect(await titles(right)).toContain('KES 630 moved here from another customer');

    // A refund after that comes from the customer who has the money.
    const maker = await inviteStaff(ctx, t, 'accounting');
    const part = await refund(before.id, { amount: 130 }, maker.token);
    await post(`/payments/reversals/${part.id}/approve`, {}).expect(201);
    await post(`/payments/reversals/${part.id}/complete`, { reference: receipt() }).expect(201);
    expect((await statement(right)).split('\r\n').find((l) => l.includes(code))).toMatch(/,500,.*KES 130 refunded/);
    const r = await refund(before.id, {}, maker.token);
    await post(`/payments/reversals/${r.id}/approve`, {}).expect(201);
    expect([await balance(wrong), await balance(right)]).toEqual([0, 0]);
  });

  it('36: two moves at once: one counts', async () => {
    const [wrong, x, y] = [await createCustomer(ctx, t), await createCustomer(ctx, t), await createCustomer(ctx, t)];
    const code = receipt();
    await paybill({ code, amount: 640, ref: wrong.accountNumber });
    const [p] = await byCode(code);
    await Promise.all([x, y].map((c) => post(`/payments/${p.id}/move`, { customerId: c.id, reason: 'Wrong account', fromCustomerId: wrong.id })));
    expect(await balance(wrong)).toBe(0);
    expect((await balance(x)) + (await balance(y))).toBe(640);
    expect(await rows(`select 1 from payment_decisions where payment_id = $1`, [p.id])).toHaveLength(1);
  });

  it('37: the application cannot change or delete a decision, whatever rights it is given', async () => {
    const app = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c app.bypass_rls=on', max: 1 });
    try {
      await ctx.admin.query('grant select, insert, update, delete on payment_decisions to netport_app');
      for (const q of [`update payment_decisions set amount = 1`, `delete from payment_decisions`, `update payment_decisions set reason = 'x' where kind = 'moved'`]) {
        await expect(app.query(q)).rejects.toThrow(/cannot be changed/);
      }
      await expect(ctx.admin.query('delete from payment_decisions')).rejects.toThrow(/cannot be changed/);
    } finally {
      await app.end();
    }
  });

  it("38: erasing a customer's personal data keeps every balance and total", async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    await paybill({ code, amount: 650, ref: c.accountNumber, phone: c.phone });
    const [before] = await byCode(code);
    expect(before.phone).toBe(c.phone);
    await ctx.admin.query(`update customers set full_name = 'Erased customer', phone = 'erased-' || id, deleted_at = now() - interval '31 days', erased_at = now() where id = $1`, [c.id]);
    await ctx.app.get(PaymentsProcessor).sweep();
    const [after] = await byCode(code);
    expect(after).toMatchObject({ phone: null, payer_name: null, amount_received: 650, status: 'success', credited_at: before.credited_at });
    expect(JSON.stringify(after.raw)).not.toContain(c.phone);
    expect(JSON.stringify(after.raw)).not.toContain('JANE');
    expect(await balance(c)).toBe(650);
  });

  // ---------------------------------------------------------------- Any order

  it('40: random orders of payments, repeats, claims, decisions and refunds keep the sums true', async () => {
    // PAYMENT_ORDERS=1000 runs the full number of the plan; it takes some minutes.
    const orders = Number(process.env.PAYMENT_ORDERS ?? 200);
    await repeatCheck('on');
    let seed = 20261231;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) >>> 8) % n;
    const people = await Promise.all([0, 1, 2].map(() => createCustomer(ctx, t)));
    const tokens = new Map<string, string>();
    for (const c of people) tokens.set(c.id, await subscriberLogin(ctx, t, c.phone));
    const maker = await inviteStaff(ctx, t, 'accounting');
    const heard: { code: string; amount: number; ref: string }[] = [];
    const prompts: { checkout: string; c: Customer; amount: number; code: string; id: string }[] = [];
    const paid = new Map<string, number>();
    const pay = (code: string, amount: number) => paid.set(code, amount);

    for (let i = 0; i < orders; i++) {
      const c = people[rnd(3)];
      const amount = [100, 200][rnd(2)];
      switch (rnd(8)) {
        case 0:
        case 1: {
          const m = { code: receipt(), amount, ref: rnd(4) ? c.accountNumber : 'LOST' };
          heard.push(m);
          pay(m.code, amount);
          await paybill(m);
          break;
        }
        case 2:
          if (heard.length) await paybill(heard[rnd(heard.length)]);
          break;
        case 3: {
          // Not over HTTP, where prompts are limited per minute; made older so the limit per phone is not met either.
          const by = { type: 'subscriber', id: c.id, tenantId: t.tenantId } as SubscriberPrincipal;
          const { id } = await ctx.app.get(DatabaseService).withTenant(t.tenantId, () => ctx.app.get(PaymentsService).initiate(by, { idempotencyKey: uniq('idem-'), amount }));
          await ctx.admin.query(`update payments set created_at = now() - interval '11 minutes' where id = $1`, [id]);
          prompts.push({ id, checkout: ctx.daraja.pushes.at(-1)!.checkoutRequestId, c, amount, code: receipt() });
          break;
        }
        case 4:
          if (prompts.length) {
            const p = prompts[rnd(prompts.length)];
            pay(p.code, p.amount);
            ctx.daraja.queryResults.set(p.checkout, { resultCode: '0', resultDesc: 'ok' });
            await ctx.app.get(PaymentsService).queryStk(t.tenantId, p.id);
            if (rnd(2)) await stk(p.checkout, { amount: p.amount, code: p.code, phone: p.c.phone });
            if (rnd(2)) {
              const m = { code: p.code, amount: p.amount, ref: p.c.accountNumber };
              heard.push(m);
              await paybill(m);
            }
          }
          break;
        case 5:
          if (heard.length) await post('/me/payments/claim', { provider: 'mpesa', reference: heard[rnd(heard.length)].code, amount }, tokens.get(c.id));
          break;
        case 6: {
          const waiting = (await get('/payments/held')).data as Row[];
          if (waiting.length) await post(`/payments/${waiting[rnd(waiting.length)].id}/held`, { decision: rnd(2) ? 'same' : 'separate' }).expect(201);
          break;
        }
        case 7: {
          const [p] = await rows(`select id from payments where customer_id = any($1) and status = 'success' order by md5(id::text || $2) limit 1`, [people.map((x) => x.id), String(i)]);
          if (!p) break;
          const r = await post(`/payments/${p.id}/reversals`, { reason: 'Random refund', amount: 50 }, maker.token);
          if (r.status === 201) {
            await post(`/payments/reversals/${r.body.id}/approve`, {}).expect(201);
            await post(`/payments/reversals/${r.body.id}/complete`, { reference: `RND${i}` }).expect(201);
          }
          break;
        }
      }
    }
    // Never more credited than was really paid, and each code is on one payment only.
    const total = [...paid.values()].reduce((s, n) => s + n, 0);
    const [credited] = await rows(`select coalesce(sum(amount_received), 0)::int as n from payments where customer_id = any($1) and credited_at is not null`, [people.map((x) => x.id)]);
    expect(credited.n).toBeLessThanOrEqual(total);
    for (const code of paid.keys()) expect((await byCode(code)).length).toBeLessThanOrEqual(1);
    // Everything the provider named is on record, credited or waiting where staff can see it.
    for (const m of heard) expect(await byCode(m.code)).toMatchObject([{ status: expect.stringMatching(/^(success|reversed|pending_approval)$/) }]);
    await repeatCheck('off');
  }, 900_000);
});
