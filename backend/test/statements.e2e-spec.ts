import type { PoolClient } from 'pg';
import { DarajaError, type PulledTransaction } from '../src/payments/mpesa/daraja.client';
import { MissedPaymentsService } from '../src/payments/mpesa/missed-payments.service';
import { PaymentsService } from '../src/payments/payments.service';
import { auth, createCustomer, createTestContext, enrollTotp, inviteStaff, receipt, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(180_000);

type Row = Record<string, any>;
type Customer = { id: string; accountNumber: string; phone: string };
type Line = { code: string; amount?: number | string; out?: number | string; ref?: string; at?: Date };

/** Statement uploads: preview, import, history, undo and differences, and asking M-Pesa for missed payments. */
describe('Statements and missed payments', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let b: TenantFixture;

  const rows = async (q: string, p: unknown[] = []) => (await ctx.admin.query(q, p)).rows as Row[];
  const byCode = async (code: string) => rows('select * from payments where provider_receipt = $1', [code]);
  const balance = async (c: Customer) => (await rows('select coalesce(sum(amount), 0)::int as n from customer_credits where customer_id = $1', [c.id]))[0].n as number;
  const credits = async (c: Customer) => rows('select kind, amount, payment_id from customer_credits where customer_id = $1 order by created_at', [c.id]);
  const post = (path: string, body: object, token = t.ownerToken) => ctx.http().post(path).set(auth(token)).send(body);
  const get = async (path: string, token = t.ownerToken) => (await ctx.http().get(path).set(auth(token)).expect(200)).body as Row;
  const eat = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString();
  const ago = (min: number) => new Date(Math.floor(Date.now() / 1000) * 1000 - min * 60_000);

  /** As the M-Pesa portal writes it: day-month-year in Kenyan time. */
  const csv = (...lines: Line[]) =>
    [
      `Organisation,TEST ISP,Short Code,${t.shortcode}`,
      'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,Balance,Other Party Info,A/C No.',
      ...lines.map((l) => {
        const at = eat(l.at ?? ago(60));
        return `${l.code},${at.slice(8, 10)}-${at.slice(5, 7)}-${at.slice(0, 4)} ${at.slice(11, 19)},Pay Bill,Completed,"${l.amount ?? ''}",${l.out ?? ''},0,JANE,${l.ref ?? ''}`;
      }),
    ].join('\n');
  const preview = async (text: string) => (await post('/payments/statements/preview', { csv: text }).expect(200)).body as Row;
  const run = async (text: string, extra: object = {}) => (await post('/payments/statements/import', { csv: text, ...extra }).expect(201)).body as Row;
  const counts = (r: Row) => Object.fromEntries(Object.entries(r.totals as Record<string, { count: number }>).filter(([, v]) => v.count).map(([k, v]) => [k, v.count]));
  const claim = async (c: Customer, code: string, amount: number) => (await post('/me/payments/claim', { provider: 'mpesa', reference: code, amount }, await subscriberLogin(ctx, t, c.phone)).expect(201)).body as Row;
  async function paidWithoutCode(c: Customer, amount: number) {
    const id = (await post('/payments/initiate', { idempotencyKey: uniq('idem-'), customerId: c.id, amount }).expect(201)).body.id as string;
    await ctx.admin.query(`update payments set created_at = now() - interval '2 minutes' where id = $1`, [id]);
    ctx.daraja.queryResults.set(ctx.daraja.pushes.at(-1)!.checkoutRequestId, { resultCode: '0', resultDesc: 'ok' });
    await ctx.app.get(PaymentsService).queryStk(t.tenantId, id);
    return id;
  }
  /** Everything about money, to prove that something changed nothing. */
  const snapshot = async () => ({
    payments: (await rows('select id, status, provider_receipt, credited_at, updated_at from payments order by id')).map((r) => JSON.stringify(r)),
    credits: (await rows('select id from customer_credits order by id')).map((r) => r.id as string),
    imports: (await rows('select id from statement_imports')).length,
  });

  /** Payments other test files left in the same database. */
  let earlier: string[] = [];
  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: 1500 });
    b = await setupTenant(ctx, { planPrice: 1500 });
    earlier = (await rows('select id from payments')).map((r) => r.id as string);
  });
  afterAll(async () => ctx?.close());

  /** One credit line for each credited payment, whatever happened in the test. */
  afterEach(async () => {
    expect(
      await rows(
        `select p.id, p.status from payments p left join customer_credits c on c.payment_id = p.id and c.kind = 'payment' where p.id <> all($1) group by p.id
         having coalesce(sum(c.amount), 0) <> case when p.credited_at is null then 0 else p.amount_received end or count(c.id) > 1`,
        [earlier],
      ),
    ).toEqual([]);
  });

  /** A file with one line for every thing that can happen. */
  async function everything() {
    const [plain, known, claimer, twin] = [await createCustomer(ctx, t), await createCustomer(ctx, t), await createCustomer(ctx, t), await createCustomer(ctx, t)];
    const code = { credited: receipt(), recorded: receipt(), claim: receipt(), held: receipt(), unmatched: receipt(), small: receipt() };
    await run(csv({ code: code.recorded, amount: 70, ref: known.accountNumber, at: ago(80) }));
    await claim(claimer, code.claim, 300);
    await paidWithoutCode(twin, 400);
    const text = csv(
      { code: code.credited, amount: '1,000.50', ref: plain.accountNumber },
      { code: code.recorded, amount: 70, ref: known.accountNumber, at: ago(80) },
      { code: code.claim, amount: 300 },
      { code: code.held, amount: 400, ref: twin.accountNumber, at: ago(1) },
      { code: code.unmatched, amount: 55, ref: 'SHOP' },
      { code: code.small, amount: '0.50', ref: plain.accountNumber },
      { code: receipt(), out: 900 },
      { code: receipt(), amount: 'abc' },
    );
    return { text, code, plain, known, claimer, twin };
  }

  it('preview says what each line would do and changes nothing; the import then does exactly that', async () => {
    const e = await everything();
    const before = await snapshot();
    const p = await preview(e.text);
    expect(await snapshot()).toEqual(before);
    expect(counts(p)).toEqual({ credited: 1, recorded: 1, claim: 1, held: 1, unmatched: 1, small: 1, error: 1 });
    expect(p).toMatchObject({ payments: 6, ignored: 1, accountId: expect.any(String), importedBefore: null });
    expect(p.totals.credited.amount).toBe(1000.5);
    const line = (code: string) => (p.lines as Row[]).find((l) => l.code === code)!;
    expect(line(e.code.credited)).toMatchObject({ outcome: 'credited', amount: 1000.5, customer: { id: e.plain.id } });
    expect(line(e.code.claim)).toMatchObject({ outcome: 'claim', customer: { id: e.claimer.id } });

    const r = await run(e.text, { fileName: 'december.csv' });
    expect(r.status).toBe('completed');
    expect(counts(r)).toEqual(counts(p));
    expect(r).toMatchObject({ credited: 2, matchedClaims: 1, duplicates: 1, held: 1, unmatched: 1, skipped: 1, rows: 6, fileName: 'december.csv' });
    expect(r.errors).toHaveLength(1);
    expect([await balance(e.plain), await balance(e.claimer), await balance(e.twin)]).toEqual([1000, 300, 400]);
    expect((await byCode(e.code.credited))[0]).toMatchObject({ amount_received: 1000, amount_received_cents: '100050', method: 'statement' });
  });

  it('works the lines out again at confirm when something changed after the preview', async () => {
    const c = await createCustomer(ctx, t);
    const text = csv({ code: receipt(), amount: 250, ref: c.accountNumber });
    expect(counts(await preview(text))).toEqual({ credited: 1 });
    await run(text);
    expect(counts(await run(text))).toEqual({ recorded: 1 });
    expect(await balance(c)).toBe(250);
  });

  it('a double press, a retry and two people at once credit a payment once', async () => {
    const c = await createCustomer(ctx, t);
    const text = csv(...Array.from({ length: 12 }, () => ({ code: receipt(), amount: 10, ref: c.accountNumber })));
    const requestKey = crypto.randomUUID();
    const same = await Promise.all([1, 2, 3].map(() => post('/payments/statements/import', { csv: text, requestKey })));
    expect(new Set(same.map((r) => r.body.id)).size).toBe(1);
    const others = await Promise.all([1, 2].map(() => post('/payments/statements/import', { csv: text })));
    for (const r of others) expect([201, 409]).toContain(r.status);
    // The same payments in two different files at once.
    const two = await Promise.all([text, `${text}\n`.replace('TEST ISP', 'OTHER')].map((x) => post('/payments/statements/import', { csv: x })));
    for (const r of two) expect([201, 409]).toContain(r.status);
    expect(await balance(c)).toBe(120);
    expect(await credits(c)).toHaveLength(12);
  });

  it('two different files with the same new payments at once credit each once', async () => {
    const c = await createCustomer(ctx, t);
    const lines = Array.from({ length: 8 }, () => ({ code: receipt(), amount: 10, ref: c.accountNumber }));
    const res = await Promise.all([post('/payments/statements/import', { csv: csv(...lines) }), post('/payments/statements/import', { csv: csv(...[...lines].reverse()) })]);
    expect(res.map((r) => r.status)).toEqual([201, 201]);
    expect(res.reduce((n, r) => n + (r.body.credited as number), 0)).toBe(8);
    expect(res.every((r) => r.body.totals.error.count === 0)).toBe(true);
    expect(await balance(c)).toBe(80);
  });

  it('remembers who imported a file and lists past imports with every line', async () => {
    const c = await createCustomer(ctx, t);
    const code = receipt();
    const text = csv({ code, amount: 20, ref: c.accountNumber });
    const r = await run(text, { fileName: 'week1.csv' });
    expect((await preview(text)).importedBefore).toMatchObject({ id: r.id, by: expect.any(String), undone: false });
    const list = await get('/payments/statements?limit=5');
    expect(list.data[0]).toMatchObject({ id: r.id, fileName: 'week1.csv', importedBy: expect.any(String), periodFrom: expect.any(String) });
    const lines = await get(`/payments/statements/${r.id}/lines?outcome=credited`);
    expect(lines.data).toEqual([expect.objectContaining({ line: 3, code, amount: 20, outcome: 'credited', customer: expect.objectContaining({ id: c.id }) })]);
  });

  it('refuses files that are not statements with a clear message', async () => {
    const r = await post('/payments/statements/preview', { csv: 'name,phone\nJane,0712' }).expect(400);
    expect(r.body.error).toBe('STATEMENT_HEADER_NOT_FOUND');
  });

  it('an import cut off by a restart says so and does not block the same file', async () => {
    const c = await createCustomer(ctx, t);
    const text = csv({ code: receipt(), amount: 20, ref: c.accountNumber });
    const r = await run(text);
    await ctx.admin.query(`update statement_imports set status = 'running', updated_at = now() - interval '11 minutes' where id = $1`, [r.id]);
    expect(counts(await run(text))).toEqual({ recorded: 1 });
    expect((await get(`/payments/statements/${r.id}`)).status).toBe('stopped');
  });

  it('only people with the import permission see or use it, and never another ISP’s', async () => {
    const c = await createCustomer(ctx, t);
    const text = csv({ code: receipt(), amount: 20, ref: c.accountNumber });
    const r = await run(text);
    const support = await inviteStaff(ctx, t, 'customer_service');
    for (const path of ['/payments/statements', `/payments/statements/${r.id}`, `/payments/statements/${r.id}/lines`, `/payments/statements/${r.id}/differences`, '/payments/missed']) {
      await ctx.http().get(path).set(auth(support.token)).expect(403);
      if (path.includes(r.id as string)) await ctx.http().get(path).set(auth(b.ownerToken)).expect(404);
    }
    await post('/payments/statements/preview', { csv: text }, support.token).expect(403);
    await post('/payments/statements/import', { csv: text }, support.token).expect(403);
    await post(`/payments/statements/${r.id}/undo`, { reason: 'not mine' }, b.ownerToken).expect(404);
    expect((await get('/payments/statements', b.ownerToken)).data).toEqual([]);
    // The same text at another ISP finds none of these customers.
    expect(counts((await post('/payments/statements/preview', { csv: text }, b.ownerToken).expect(200)).body)).toEqual({ unmatched: 1 });
  });

  it('importing asks for a fresh identity check', async () => {
    const acc = await inviteStaff(ctx, t, 'accounting');
    const c = await createCustomer(ctx, t);
    const text = csv({ code: receipt(), amount: 20, ref: c.accountNumber });
    const r = await post('/payments/statements/import', { csv: text }, acc.token).expect(403);
    expect(r.body.error).toBe('STEP_UP_REQUIRED');
    await enrollTotp(ctx, acc.token, acc.email);
    await post('/payments/statements/import', { csv: text }, acc.token).expect(201);
  });

  describe('undo', () => {
    it('takes back only what the import did, with two people, once', async () => {
      const x = await setupTenant(ctx, { planPrice: 1500 });
      const keep = t;
      t = x;
      try {
        const checker = await inviteStaff(ctx, t, 'accounting');
        await enrollTotp(ctx, checker.token, checker.email);
        const e = await everything();
        const r = await run(e.text);
        const before = await balance(e.known);
        const sms = ctx.sms.sent.length;

        const asked = (await post(`/payments/statements/${r.id}/undo`, { reason: 'Wrong Paybill' }).expect(201)).body as Row;
        expect(asked.undo).toMatchObject({ status: 'requested', reason: 'Wrong Paybill' });
        expect((await get('/payments/statements?undo=requested')).data).toHaveLength(1);
        // Somebody else works here, so the owner needs them.
        expect((await post(`/payments/statements/${r.id}/undo/approve`, {}).expect(403)).body.error).toBe('MAKER_CHECKER');
        const done = await Promise.all([1, 2].map(() => post(`/payments/statements/${r.id}/undo/approve`, {}, checker.token).expect(201)));
        expect(done.map((d) => d.body.undo.status)).toContain('done');
        const u = await get(`/payments/statements/${r.id}`);
        expect(u.undo).toMatchObject({ status: 'done', reversed: 2, withdrawn: 3, kept: 0 });

        expect([await balance(e.plain), await balance(e.claimer), await balance(e.twin), await balance(e.known)]).toEqual([0, 0, 400, before]);
        expect((await credits(e.plain)).map((c) => c.amount)).toEqual([1000, -1000]);
        expect(await rows(`select status, count(*)::int as n from reversal_requests where tenant_id = $1 group by 1`, [t.tenantId])).toEqual([{ status: 'completed', n: 2 }]);
        expect(ctx.sms.sent.length).toBe(sms);

        // The codes can be counted again, by importing the file again.
        const again = await run(e.text);
        expect(again.totals.credited.count + again.totals.claim.count).toBeGreaterThanOrEqual(1);
        expect(await balance(e.plain)).toBe(1000);
      } finally {
        t = keep;
      }
    });

    it('keeps what was refunded, decided by staff or claimed since, and says so', async () => {
      const x = await setupTenant(ctx, { planPrice: 1500 });
      const keep = t;
      t = x;
      try {
        const [c, d] = [await createCustomer(ctx, t), await createCustomer(ctx, t)];
        const [refunded, allocated, free] = [receipt(), receipt(), receipt()];
        const r = await run(csv({ code: refunded, amount: 100, ref: c.accountNumber }, { code: allocated, amount: 200, ref: 'X1' }, { code: free, amount: 300, ref: 'X2' }));
        const [p] = await byCode(refunded);
        await post(`/payments/${p.id}/reversals`, { reason: 'Part back please', amount: 40 }).expect(201);
        const [a] = await byCode(allocated);
        await post(`/payments/${a.id}/approve`, { customerId: d.id }).expect(201);
        await post(`/payments/statements/${r.id}/undo`, { reason: 'Wrong file' }).expect(201);
        // The only person at this ISP may approve their own request.
        const u = (await post(`/payments/statements/${r.id}/undo/approve`, {}).expect(201)).body as Row;
        expect(u.undo).toMatchObject({ status: 'done', reversed: 0, withdrawn: 1, kept: 2 });
        expect([await balance(c), await balance(d)]).toEqual([100, 200]);
        expect(await byCode(free)).toEqual([]);
        const kept = (await get(`/payments/statements/${r.id}/lines`)).data as Row[];
        expect(kept.find((l) => l.code === refunded)!.undoMessage).toMatch(/refund/);
      } finally {
        t = keep;
      }
    });

    it('a request can be refused, and then asked again', async () => {
      const c = await createCustomer(ctx, t);
      const r = await run(csv({ code: receipt(), amount: 100, ref: c.accountNumber }));
      await post(`/payments/statements/${r.id}/undo`, { reason: 'Wrong file' }).expect(201);
      const no = (await post(`/payments/statements/${r.id}/undo/reject`, {}).expect(201)).body as Row;
      expect(no.undo).toBeNull();
      await post(`/payments/statements/${r.id}/undo/approve`, {}).expect(409);
      expect(await balance(c)).toBe(100);
    });
  });

  it('differences: what only NetPort has, what only the statement has, other amounts and daily sums', async () => {
    const x = await setupTenant(ctx, { planPrice: 1500 });
    const keep = t;
    t = x;
    try {
      const c = await createCustomer(ctx, t);
      const [both, mine, edge, last] = [receipt(), receipt(), receipt(), receipt()];
      // Recorded earlier from another file: one in the middle of the period, one just before its end.
      await run(csv({ code: both, amount: 90, ref: c.accountNumber, at: ago(300) }, { code: mine, amount: 30, ref: c.accountNumber, at: ago(200) }, { code: edge, amount: 40, ref: c.accountNumber, at: ago(65) }));
      const r = await run(csv({ code: both, amount: 100, ref: c.accountNumber, at: ago(300) }, { code: last, amount: 5, ref: c.accountNumber, at: ago(60) }, { code: receipt(), amount: 'x', at: ago(100) }));
      const d = await get(`/payments/statements/${r.id}/differences`);
      expect(d.accountKnown).toBe(true);
      expect(d.notInStatement).toMatchObject({ total: 1, rows: [{ code: mine, amount: 30, customer: { id: c.id } }] });
      expect(d.notInNetport.total).toBe(1);
      expect(d.differentAmount).toMatchObject({ total: 1, rows: [{ code: both, amount: 100, recorded: 90 }] });
      const sum = (k: string) => (d.days as Row[]).reduce((n, r) => n + (r[k] as number), 0);
      expect([sum('statement'), sum('credited'), sum('difference')]).toEqual([105, 165, 60]);
    } finally {
      t = keep;
    }
  });

  describe('missed payments (M-Pesa stubbed)', () => {
    let accountId: string;
    const pulled = (code: string, amount: number, ref: string, at = ago(90)): PulledTransaction => ({ code, amount: `${amount}.0`, time: at.toISOString(), billReference: ref, phone: '254712000111', type: 'c2b-pay-bill-debit' });
    const put = (body: object, token = t.ownerToken) => ctx.http().put(`/payments/missed/${accountId}`).set(auth(token)).send(body);
    const makeDue = () => ctx.admin.query(`update missed_payment_checks set last_checked_at = now() - interval '20 minutes' where account_id = $1`, [accountId]);
    const check = () => ctx.app.get(MissedPaymentsService).checkDue();
    const state = async () => ((await get('/payments/missed')).data as Row[]).find((a) => a.accountId === accountId)!;

    beforeAll(async () => {
      accountId = (await rows('select id from tenant_collection_accounts where tenant_id = $1', [t.tenantId]))[0].id as string;
    });
    afterEach(() => {
      ctx.daraja.failPull = null;
      ctx.daraja.pullable.clear();
    });

    it('is off until someone turns it on, and says why it cannot be', async () => {
      expect(await state()).toMatchObject({ enabled: false, lastCheckedAt: null });
      expect(await check()).toEqual({ checked: 0 });
      await put({ enabled: true }).expect(400);
      ctx.daraja.failPull = new DarajaError('Forbidden', undefined, 403);
      const r = await put({ enabled: true, nominatedNumber: '0712000111' }).expect(400);
      expect(r.body.message).toMatch(/approve/);
      expect(await state()).toMatchObject({ enabled: false, lastError: expect.stringContaining('approve') });
      ctx.daraja.failPull = null;
      await put({ enabled: true, nominatedNumber: '0712000111' }, b.ownerToken).expect(404);
      expect((await put({ enabled: true, nominatedNumber: '0712000111' }).expect(200)).body).toMatchObject({ enabled: true, lastError: null, nominatedNumber: '254712000111' });
    });

    it('credits a payment M-Pesa never told about, once, and a late message is harmless', async () => {
      const c = await createCustomer(ctx, t);
      const [code, unknown] = [receipt(), receipt()];
      ctx.daraja.pullable.set(t.shortcode, [pulled(code, 600, c.accountNumber), pulled(unknown, 50, 'NOBODY'), { ...pulled(receipt(), 900, ''), type: 'b2c-payment' }]);
      await makeDue();
      await Promise.all([check(), check()]);
      expect(await balance(c)).toBe(600);
      expect((await byCode(unknown))[0]).toMatchObject({ status: 'pending_approval', customer_id: null });
      expect(await state()).toMatchObject({ recoveredCount: 2, lastError: null, gapFrom: null });
      await makeDue();
      await check();
      await ctx
        .http()
        .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
        .send({ TransactionType: 'Pay Bill', TransID: code, TransTime: eat(ago(90)).replace(/\D/g, '').slice(0, 14), TransAmount: '600', BusinessShortCode: t.shortcode, BillRefNumber: c.accountNumber, MSISDN: '254700000000', FirstName: 'JANE' })
        .expect(200);
      expect(await balance(c)).toBe(600);
      expect((await state()).recoveredCount).toBe(2);
      expect(await rows(`select count(*)::int as n from mpesa_callbacks where trans_id = $1`, [code])).toEqual([{ n: 2 }]);
    });

    it('a payment credited earlier without its code waits for staff, whatever clock M-Pesa used', async () => {
      const c = await createCustomer(ctx, t);
      await paidWithoutCode(c, 700);
      const code = receipt();
      // Kenyan time marked as UTC: in the future, or hours after the payment was made.
      ctx.daraja.pullable.set(t.shortcode, [{ ...pulled(code, 700, c.accountNumber), time: ago(0).toISOString() }]);
      await makeDue();
      await check();
      expect(await balance(c)).toBe(700);
      expect((await byCode(code))[0]).toMatchObject({ status: 'pending_approval' });
      expect((await byCode(code))[0].held_against_id).toBeTruthy();
    });

    it('reads long lists page by page', async () => {
      const c = await createCustomer(ctx, t);
      ctx.daraja.pullable.set(t.shortcode, Array.from({ length: 230 }, () => pulled(receipt(), 1, c.accountNumber)));
      await makeDue();
      await check();
      expect(await balance(c)).toBe(230);
    });

    it('an error is shown in plain words, covers nothing, and time too old to ask about is reported until a statement covers it', async () => {
      const before = await state();
      ctx.daraja.failPull = new DarajaError('timeout of 20000ms exceeded');
      await makeDue();
      await check();
      expect(await state()).toMatchObject({ lastError: expect.stringContaining('could not be reached'), coveredUntil: before.coveredUntil });

      ctx.daraja.failPull = null;
      await ctx.admin.query(`update missed_payment_checks set covered_until = now() - interval '60 hours' where account_id = $1`, [accountId]);
      await makeDue();
      ctx.daraja.pullCalls.length = 0;
      await check();
      const gap = await state();
      expect(gap).toMatchObject({ lastError: null, gapFrom: expect.any(String), gapTo: expect.any(String) });
      expect(Date.now() - ctx.daraja.pullCalls[0].from.getTime()).toBeLessThan(48 * 3_600_000);

      await run(csv({ code: receipt(), amount: 1, at: ago(61 * 60) }, { code: receipt(), amount: 1, at: ago(60) }));
      expect((await state()).gapFrom).toBeNull();
    });

    it('can be switched off, and "check now" then refuses', async () => {
      expect((await put({ enabled: false }).expect(200)).body.enabled).toBe(false);
      await post(`/payments/missed/${accountId}/check`, {}).expect(409);
    });
  });

  describe('staff credit a payment that may already be credited', () => {
    /** Money at the Paybill with an account number nobody has. */
    const stray = async (amount: number, at = ago(30), isp = t) => {
      const code = receipt();
      await ctx
        .http()
        .post(`/webhooks/lnm/c2b/${isp.webhookToken}/confirm`)
        .send({ TransactionType: 'Pay Bill', TransID: code, TransTime: eat(at).replace(/\D/g, '').slice(0, 14), TransAmount: String(amount), BusinessShortCode: isp.shortcode, BillRefNumber: 'WRONG', MSISDN: '254700000000', FirstName: 'JANE' })
        .expect(200);
      return { id: (await byCode(code))[0].id as string, code };
    };
    const older = (id: string, days: number) => ctx.admin.query(`update payments set created_at = created_at - make_interval(days => $2), paid_at = paid_at - make_interval(days => $2) where id = $1`, [id, days]);
    const decisions = (id: string) => rows('select kind, related_payment_id, decided_by_id from payment_decisions where payment_id = $1', [id]);
    const approve = (id: string, body: object, token?: string) => post(`/payments/${id}/approve`, body, token);

    it('refuses with the date of the earlier payment and saves nothing; "same" gives it the code', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 810);
      await older(first, 10);
      const p = await stray(810);
      const no = await approve(p.id, { customerId: c.id }).expect(409);
      expect(no.body).toMatchObject({ error: 'POSSIBLE_REPEAT', details: { payment: { id: first, amount: 810 } } });
      expect(no.body.message).toMatch(/KES 810 on \d{1,2} \w+ \d{4}/);
      expect((await rows('select status, customer_id from payments where id = $1', [p.id]))[0]).toEqual({ status: 'pending_approval', customer_id: null });

      await approve(p.id, { customerId: c.id, sameAs: first }).expect(201);
      expect(await balance(c)).toBe(810);
      expect((await byCode(p.code))[0].id).toBe(first);
      expect((await rows('select status, duplicate_of_id from payments where id = $1', [p.id]))[0]).toEqual({ status: 'duplicate', duplicate_of_id: first });
      expect(await decisions(p.id)).toEqual([{ kind: 'held_same', related_payment_id: first, decided_by_id: expect.any(String) }]);
    });

    it('"separate" credits it and keeps who decided; a second equal one is asked about too', async () => {
      const c = await createCustomer(ctx, t);
      const [one, two] = [await paidWithoutCode(c, 820), await paidWithoutCode(c, 820)];
      const p = await stray(820);
      const ask = await approve(p.id, { customerId: c.id }).expect(409);
      const again = await approve(p.id, { customerId: c.id, separateFrom: [ask.body.details.payment.id] }).expect(409);
      expect(new Set([ask.body.details.payment.id, again.body.details.payment.id])).toEqual(new Set([one, two]));
      await approve(p.id, { customerId: c.id, separateFrom: [one, two] }).expect(201);
      expect(await balance(c)).toBe(2460);
      expect(await decisions(p.id)).toEqual([expect.objectContaining({ kind: 'held_separate', decided_by_id: expect.any(String) })]);
    });

    it('a payment typed in as cash without a code becomes the M-Pesa payment, so M-Pesa naming it again adds nothing', async () => {
      const c = await createCustomer(ctx, t);
      const cash = (await post('/payments/manual', { customerId: c.id, amount: 830, provider: 'manual' }).expect(201)).body.id as string;
      await approve(cash, {}).expect(201);
      const p = await stray(830, ago(3 * 24 * 60));
      await approve(p.id, { customerId: c.id }).expect(409);
      await approve(p.id, { customerId: c.id, sameAs: cash }).expect(201);
      expect((await byCode(p.code))[0]).toMatchObject({ id: cash, provider: 'mpesa' });
      expect(counts(await run(csv({ code: p.code, amount: 830, ref: c.accountNumber })))).toEqual({ recorded: 1 });
      expect(await balance(c)).toBe(830);
    });

    it('a code that was only typed closes the claim but is not given to the prompt', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 840);
      const typed = receipt();
      const p = await claim(c, typed, 840);
      await approve(p.id, {}).expect(409);
      await approve(p.id, { sameAs: first }).expect(201);
      expect(await byCode(typed)).toEqual([]);
      expect(await balance(c)).toBe(840);
    });

    it('does not ask about last month, another amount, or a payment that has its code', async () => {
      const c = await createCustomer(ctx, t);
      await older(await paidWithoutCode(c, 850), 30);
      await paidWithoutCode(c, 851);
      await run(csv({ code: receipt(), amount: 850, ref: c.accountNumber, at: ago(61 * 24 * 60) }));
      await approve((await stray(850)).id, { customerId: c.id }).expect(201);
    });

    it('two staff at once: one answer counts, and one earlier payment answers for one code', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 860);
      const p = await stray(860);
      const res = await Promise.all([approve(p.id, { customerId: c.id, sameAs: first }), approve(p.id, { customerId: c.id, separateFrom: [first] })]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await balance(c)).toBe(res[0].status === 201 ? 860 : 1720);
      expect(await decisions(p.id)).toHaveLength(1);

      const d = await createCustomer(ctx, t);
      const only = await paidWithoutCode(d, 870);
      const [x, y] = [await stray(870), await stray(870)];
      const both = await Promise.all([x, y].map((q) => approve(q.id, { customerId: d.id, sameAs: only })));
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await balance(d)).toBe(870);
    });

    it('another ISP’s payment is never found or accepted as the same', async () => {
      const mine = await createCustomer(ctx, b);
      const theirs = await createCustomer(ctx, t);
      const first = await paidWithoutCode(theirs, 880);
      const p = await stray(880, ago(30), b);
      const r = await approve(p.id, { customerId: mine.id, sameAs: first }, b.ownerToken).expect(409);
      expect(r.body.error).toBe('REPEAT_CHANGED');
      await approve(p.id, { customerId: mine.id, sameAs: first }).expect(404);
      await approve(p.id, { customerId: mine.id }, b.ownerToken).expect(201);
      expect(await balance(theirs)).toBe(880);
    });

    it('deciding a held payment asks about every other equal one, needs a fresh identity check, and a statement asks too', async () => {
      const c = await createCustomer(ctx, t);
      const [one, two] = [await paidWithoutCode(c, 890), await paidWithoutCode(c, 890)];
      await older(one, 12);
      await older(two, 14);
      const code = receipt();
      expect(counts(await run(csv({ code, amount: 890, ref: c.accountNumber })))).toEqual({ held: 1 });
      const [p] = await byCode(code);
      expect(p.held_against_id).toBe(one);
      const acc = await inviteStaff(ctx, t, 'accounting');
      expect((await post(`/payments/${p.id}/held`, { decision: 'separate' }, acc.token).expect(403)).body.error).toBe('STEP_UP_REQUIRED');
      const ask = await post(`/payments/${p.id}/held`, { decision: 'separate' }).expect(409);
      expect(ask.body.details.payment.id).toBe(two);
      await post(`/payments/${p.id}/held`, { decision: 'same', sameAs: two }).expect(201);
      expect((await byCode(code))[0].id).toBe(two);
      expect(await balance(c)).toBe(1780);
    });
  });

  describe('the code of a Till payment arrives after a status check credited it', () => {
    let x: TenantFixture;
    let keep: TenantFixture;
    beforeAll(async () => {
      x = await setupTenant(ctx, { planPrice: 1500 });
      await ctx.admin.query(`update tenant_collection_accounts set type = 'till', till_number = '555111' where tenant_id = $1`, [x.tenantId]);
    });
    beforeEach(() => {
      keep = t;
      t = x;
    });
    afterEach(() => {
      t = keep;
    });
    const buy = async (amount: number, phone: string, at = new Date()) => {
      const code = receipt();
      await ctx
        .http()
        .post(`/webhooks/lnm/c2b/${t.webhookToken}/confirm`)
        .send({ TransactionType: 'Buy Goods', TransID: code, TransTime: eat(at).replace(/\D/g, '').slice(0, 14), TransAmount: String(amount), BusinessShortCode: t.shortcode, BillRefNumber: '', MSISDN: phone, FirstName: 'JANE' })
        .expect(200);
      return code;
    };
    const mask = (phone: string) => `${phone.slice(0, 4)}*****${phone.slice(-3)}`;

    it.each([['the whole number', (p: string) => p], ['a partly hidden number', mask]])('attaches with %s when only one prompt fits', async (_n, as) => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 310);
      const code = await buy(310, as(c.phone));
      expect((await byCode(code))[0].id).toBe(first);
      expect(await balance(c)).toBe(310);
      await buy(310, '254799999999');
      expect(await balance(c)).toBe(310);
    });

    it('waits for staff when two prompts fit, and one that is still open counts', async () => {
      const c = await createCustomer(ctx, t);
      await paidWithoutCode(c, 320);
      await post('/payments/initiate', { idempotencyKey: uniq('idem-'), customerId: c.id, amount: 320 }).expect(201);
      const code = await buy(320, c.phone);
      expect((await byCode(code))[0]).toMatchObject({ status: 'pending_approval', customer_id: c.id, held_against_id: expect.any(String) });
      expect(await balance(c)).toBe(320);
    });

    it('waits without a customer when the phone is hidden; "separate" moves it to unmatched payments', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 330);
      const code = await buy(330, '');
      const [p] = await byCode(code);
      expect(p).toMatchObject({ customer_id: null, held_against_id: first });
      await post(`/payments/${p.id}/held`, { decision: 'separate' }).expect(201);
      expect((await get('/payments/suspense')).data.map((r: Row) => r.id)).toContain(p.id);
      // Asked again about another equal payment, and answered differently.
      const other = await createCustomer(ctx, t);
      const second = await paidWithoutCode(other, 330);
      await post(`/payments/${p.id}/approve`, { customerId: other.id }).expect(409);
      await post(`/payments/${p.id}/approve`, { customerId: other.id, sameAs: second }).expect(201);
      expect((await byCode(code))[0].id).toBe(second);
      expect([await balance(c), await balance(other)]).toEqual([330, 330]);
    });

    it('leaves a payment from another phone or another time alone', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 340);
      await ctx.admin.query(`update payments set created_at = now() - interval '3 hours' where id = $1`, [first]);
      const late = await buy(340, c.phone);
      expect((await byCode(late))[0]).toMatchObject({ status: 'pending_approval', customer_id: null, held_against_id: null });
    });

    it('a statement line gives the code in the same way, and the preview says so', async () => {
      const c = await createCustomer(ctx, t);
      const first = await paidWithoutCode(c, 350);
      const code = receipt();
      const text = csv({ code, amount: 350, at: ago(1) }).replace('JANE', `${mask(c.phone)} - JANE`);
      expect(counts(await preview(text))).toEqual({ recorded: 1 });
      expect(counts(await run(text))).toEqual({ recorded: 1 });
      expect((await byCode(code))[0].id).toBe(first);
    });
  });

  it('takes a statement of 5 MB, and says plainly when one is larger', async () => {
    const lines = Array.from({ length: 5000 }, () => ({ code: receipt(), amount: 10, ref: 'NOBODY' }));
    // Many quotes: inside JSON each one takes two characters.
    const base = csv(...lines);
    const pad = Math.floor((4_990_000 - base.length) / 5000 / 2) - 2;
    const text = base.replace(/JANE/g, `"${'""'.repeat(pad)}"`);
    expect(text.length).toBeGreaterThan(4_900_000);
    expect(JSON.stringify({ csv: text }).length).toBeGreaterThan(6 * 1024 * 1024);
    const res = await post('/payments/statements/preview', { csv: text }).expect(200);
    expect(res.body.payments).toBe(5000);
    const over = await post('/payments/statements/preview', { csv: text.padEnd(5_000_001, ' ') }).expect(400);
    expect(JSON.stringify(over.body)).toContain('over 5 MB');
    const huge = await post('/payments/statements/preview', { csv: 'x'.repeat(12 * 1024 * 1024) }).expect(413);
    expect(huge.body.message).toMatch(/too large to send/);
    // Without a valid sign-in, nobody makes us read megabytes.
    await ctx.http().post('/payments/statements/preview').send({ csv: text }).expect(413);
  });

  it('a line that cannot be saved is reported without technical words, and the rest goes on', async () => {
    const c = await createCustomer(ctx, t);
    const [bad, good] = [receipt(), receipt()];
    const client: PoolClient = await ctx.admin.connect();
    try {
      await client.query(`create or replace function test_fail_code() returns trigger language plpgsql as $f$ begin if new.provider_receipt = '${bad}' then raise exception 'internal detail'; end if; return new; end $f$`);
      await client.query('create trigger test_fail_code before insert on payments for each row execute function test_fail_code()');
      const r = await run(csv({ code: bad, amount: 10, ref: c.accountNumber }, { code: good, amount: 20, ref: c.accountNumber }));
      expect(counts(r)).toEqual({ credited: 1, error: 1 });
      expect(r.errors[0].message).not.toMatch(/internal|insert/i);
      expect(await balance(c)).toBe(20);
    } finally {
      await client.query('drop trigger if exists test_fail_code on payments; drop function if exists test_fail_code()');
      client.release();
    }
  });
});
