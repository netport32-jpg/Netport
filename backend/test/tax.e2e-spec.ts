import type { AxiosInstance } from 'axios';
import { hashPassword } from '../src/auth/passwords';
import { QUEUES } from '../src/queues/queue.service';
import { TaxDays } from '../src/tax/tax-days.service';
import { TaxPractice } from '../src/tax/tax-practice.service';
import { TaxProvider } from '../src/tax/tax-provider';
import { addDays, kenyaDay } from '../src/tax/tax-rules';
import { TaxSender } from '../src/tax/tax-sender.service';
import { DataExportService } from '../src/workspace/data-export.service';
import { FakeDigiTax } from './fixtures/fake-digitax';
import { auth, createCustomer, createTestContext, enrollAtSignIn, enrollTotp, inviteStaff, PASSWORD, receipt, setupTenant, stepUp, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

/** Tax invoices through KRA's eTIMS: hidden until NetPort's owner opens them, and one invoice for each payment whatever goes wrong. */
describe('Tax invoices (eTIMS)', () => {
  let ctx: TestContext;
  let kra: FakeDigiTax;
  let t: TenantFixture;
  let other: TenantFixture;
  let root: string;
  let customer: { id: string; phone: string };
  const MIN = 60_000;
  let clock = Date.now();

  const q = async <T = Record<string, any>>(text: string, args: unknown[] = []) => (await ctx.admin.query(text, args)).rows as T[];
  const isp = (method: 'get' | 'put' | 'post' | 'delete', path = '', body?: object, token = t.ownerToken) => {
    const r = ctx.http()[method](`/tax${path}`).set(auth(token));
    return body ? r.send(body) : r;
  };
  const np = (method: 'get' | 'put' | 'post', path = '', body?: object) => {
    const r = ctx.http()[method](`/platform/tax${path}`).set(auth(root));
    return body ? r.send(body) : r;
  };
  const stage = (to: string, withoutChecks = true) => np('put', '/stage', { stage: to, reason: 'Testing the stages', withoutChecks });
  /** Lets minutes pass and gives the sender its turn. */
  const tick = (minutes = 2) => ctx.app.get(TaxSender).tick(new Date((clock += minutes * MIN)));
  const docs = (tenant = t) => q(`select * from tax_documents where tenant_id = $1 and environment = 'live' order by number`, [tenant.tenantId]);
  const doc = async (payment: string) => (await q(`select * from tax_documents where source_key = $1`, [`payment:${payment}`]))[0];
  /** Money that arrived and was credited, as the payment code leaves it. */
  const paid = async (amount = 1160, over: Record<string, unknown> = {}) => {
    const row = { tenant_id: t.tenantId, customer_id: customer.id, amount, amount_received: amount, provider: 'mpesa', method: 'c2b', status: 'success', provider_receipt: receipt(), paid_at: new Date(Date.now() - 60_000), credited_at: new Date(Date.now() - 60_000), idempotency_key: uniq('tax-'), ...over };
    const k = Object.keys(row);
    const [p] = await q<{ id: string }>(`insert into payments (${k.join(',')}) values (${k.map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(row));
    // Every counted payment has its line on the customer's account: other test files check the whole database's books.
    await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id) select tenant_id, customer_id, amount_received, 'payment', id from payments where id = $1 and credited_at is not null`, [p.id]);
    return p.id;
  };
  const refund = async (payment: string, amount: number) => {
    const [r] = await q<{ id: string }>(`insert into reversal_requests (tenant_id, payment_id, amount, reason, status, decided_at, completed_at) values ($1, $2, $3, 'Test refund', 'completed', now(), now()) returning id`, [t.tenantId, payment, amount]);
    await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, payment_id, reversal_id) select tenant_id, customer_id, -$2::int, 'reversal', id, $3 from payments where id = $1`, [payment, amount, r.id]);
  };

  beforeAll(async () => {
    kra = await new FakeDigiTax().start();
    ctx = await createTestContext();
    (ctx.app.get<unknown>(TaxProvider) as { http: AxiosInstance }).http.defaults.baseURL = kra.url;
    const email = `${uniq('root')}@netport.test`;
    await q(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root Person', $2)`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body;
    root = (await enrollAtSignIn(ctx, challenge, email)).body.accessToken as string;
    t = await setupTenant(ctx);
    other = await setupTenant(ctx);
    for (const x of [t, other]) await stepUp(ctx, x.ownerToken, x.ownerEmail);
    customer = await createCustomer(ctx, t, t.planId);
  });
  afterAll(async () => {
    // Hidden again, as every other test file expects to find it.
    await q(`update tax_stage set stage = 'hidden'`);
    await ctx.close();
    await kra.stop();
  });

  describe('hidden', () => {
    it('nobody at an ISP can find a trace of it', async () => {
      const accountant = await inviteStaff(ctx, t, 'accounting');
      const tech = await inviteStaff(ctx, t, 'tech_support');
      for (const token of [t.ownerToken, accountant.token, tech.token]) {
        const unknown = await ctx.http().get('/taxx').set(auth(token)).expect(404);
        const hidden = await ctx.http().get('/tax').set(auth(token)).expect(404);
        expect({ ...hidden.body, requestId: '', message: hidden.body.message.replace('/tax', '/taxx') }).toEqual({ ...unknown.body, requestId: '' });
        await ctx.http().put('/tax/mode').set(auth(token)).send({ mode: 'by_hand' }).expect(404);
        expect(JSON.stringify((await ctx.http().get('/auth/me').set(auth(token)).expect(200)).body)).not.toContain('tax.');
      }
      for (const path of ['/roles', '/permissions']) expect(JSON.stringify((await ctx.http().get(path).set(auth(t.ownerToken)).expect(200)).body)).not.toMatch(/tax\.(view|manage)|eTIMS/);
      const c = await subscriberLogin(ctx, t, customer.phone);
      expect((await ctx.http().get('/me/tax').set(auth(c)).expect(200)).body).toEqual({ available: false, kraPin: null, invoices: [] });
      await ctx.http().put('/me/tax/pin').set(auth(c)).send({ kraPin: 'A001234567Z' }).expect(404);
      expect((await ctx.http().get('/tax/from-netport').set(auth(t.ownerToken)).expect(200)).body.data).toEqual([]);
      const zip = (await ctx.app.get(DataExportService).build(t.tenantId)).zip.toString('latin1');
      expect(zip).not.toMatch(/tax_(sellers|documents|lines|day_checks)\.csv/);
    });

    it('roles can still be given and edited by somebody who is not the owner, and keep what was not shown', async () => {
      const admin = await inviteStaff(ctx, t, 'super_admin');
      await enrollTotp(ctx, admin.token, admin.email);
      const roles = (await ctx.http().get('/roles').set(auth(admin.token)).expect(200)).body.data as { id: string; slug: string; permissions: string[] }[];
      const accounting = roles.find((r) => r.slug === 'accounting')!;
      await ctx.http().post('/staff/invite').set(auth(admin.token)).send({ fullName: 'New Accountant', email: `${uniq('acc')}@isp.test`, roleIds: [accounting.id] }).expect(201);
      const save = (permissions: string[]) => ctx.http().put(`/roles/${accounting.id}/permissions`).set(auth(admin.token)).send({ permissions });
      const refused = await save([...accounting.permissions, 'tax.view']);
      expect(refused.status).toBe(400);
      expect((await save(accounting.permissions)).status).toBe(200);
      expect(await q(`select permission_code from staff_role_permissions where role_id = $1 and permission_code like 'tax.%' order by 1`, [accounting.id])).toEqual([{ permission_code: 'tax.manage' }, { permission_code: 'tax.view' }]);
      const clone = (await ctx.http().post('/roles/clone').set(auth(admin.token)).send({ sourceRoleId: accounting.id, name: uniq('Books ') }).expect(201)).body;
      expect(await q(`select 1 from staff_role_permissions where role_id = $1 and permission_code like 'tax.%'`, [clone.id])).toEqual([]);
    });

    it('no background work and no message to the provider', async () => {
      await paid();
      expect(await tick()).toEqual({ sellers: 0, planned: 0, handled: 0 });
      expect(await q(`select 1 from tax_documents`)).toEqual([]);
      expect(kra.requests).toEqual([]);
    });
  });

  describe('the stages', () => {
    it('open one step at a time, name what is missing, and keep a history that cannot be changed', async () => {
      expect((await stage('netport').expect(409)).body.error).toBe('TAX_ONE_STEP');
      await ctx.http().put('/platform/tax/stage').set(auth(t.ownerToken)).send({ stage: 'practice', reason: 'Let me in please' }).expect(403);
      await stage('practice', false).expect(200);
      const r = await stage('netport', false).expect(422);
      expect(r.body.details.missing).toEqual(['The last practice run passed', 'The accountant approved the tax rules for each case']);
      await isp('get').expect(404);
      await expect(ctx.admin.query(`set role netport_app; update tax_stage_log set reason = 'x'`)).rejects.toThrow(/permission denied/);
      await ctx.admin.query('reset role');
    });

    it('a practice run: 200 payments, double messages, lost answers and a day without the provider', async () => {
      const run = (await np('post', '/practice').expect(200)).body;
      expect(run.status).toBe('running');
      expect((await np('post', '/practice').expect(409)).body.error).toBe('TAX_PRACTICE_RUNNING');
      const [job] = ctx.queue.take(QUEUES.billing, 'tax-practice');
      const from = Date.now();
      await ctx.app.get(TaxPractice).execute((job.data as { runId: string }).runId);
      const done = (await np('get').expect(200)).body.runs[0];
      if (done.status !== 'passed') console.error(JSON.stringify(done.results, null, 1));
      expect(done.results.filter((c: { ok: boolean }) => !c.ok)).toEqual([]);
      expect(done).toMatchObject({ status: 'passed', payments: 200 });
      expect(Date.now() - from).toBeLessThan(120_000);
      expect(kra.requests).toEqual([]);
      const [{ n }] = await q<{ n: number }>(`select count(*)::int as n from tax_practice_receipts where kind = 'invoice'`);
      expect(n).toBe(200);
    }, 180_000);

    it('the accountant\'s yes opens the next step, without any ISP seeing it', async () => {
      await np('put', '/proofs', { key: 'accountant_rules', confirmed: true, note: 'Checked with the accountant' }).expect(200);
      expect((await stage('netport', false).expect(200)).body.stage).toBe('netport');
      await isp('get').expect(404);
    });

    it('chosen ISPs only, by name, and never a demo ISP', async () => {
      const skipped = await stage('chosen', true).expect(200);
      expect(skipped.body.log[0]).toMatchObject({ what: 'stage', from: 'netport', to: 'chosen', byName: 'Root Person' });
      expect(skipped.body.log[0].missing.length).toBe(3);
      await isp('get').expect(404);
      await np('put', `/isps/${t.tenantId}`, { allowed: true, reason: 'First ISP to try it' }).expect(200);
      await isp('get').expect(200);
      await isp('get', '', undefined, other.ownerToken).expect(404);
      await q(`update tenants set demo_since = now() where id = $1`, [other.tenantId]);
      expect((await np('put', `/isps/${other.tenantId}`, { allowed: true, reason: 'Should not work' }).expect(400)).body.error).toBe('DEMO_ISP');
      await q(`update tenants set demo_since = null where id = $1`, [other.tenantId]);
      expect((await ctx.http().get('/auth/me').set(auth(t.ownerToken)).expect(200)).body.permissions).toEqual(expect.arrayContaining(['tax.view', 'tax.manage']));
    });
  });

  describe('setting up an ISP', () => {
    it('is guided, checks the key with the provider, and does not start half ready', async () => {
      expect((await isp('put', '/mode', { mode: 'automatic' }).expect(422)).body.details.missing).toContain('details');
      await isp('put', '/details', { kraPin: '051234567X' }).expect(400);
      await isp('put', '/details', { kraPin: 'p051234567x', registeredName: 'Savanna Net Ltd', address: 'Moi Avenue, Nairobi', vatRegistered: true, chargesExcise: false }).expect(200);
      const lines = (await isp('get', '/lines').expect(200)).body.data as { key: string; taxCode: string | null; classCode: string }[];
      expect(lines.map((l) => l.taxCode)).toEqual(lines.map(() => null));
      await isp('put', '/lines', { lines: lines.map((l) => ({ key: l.key, taxCode: 'B', classCode: l.classCode })) }).expect(200);
      for (const step of ['accountant', 'agreement', 'kra_signup']) await isp('put', '/steps', { step, done: true }).expect(200);

      expect((await isp('put', '/connection', { environment: 'live', apiKey: 'wrong-key-0001' }).expect(422)).body.error).toBe('TAX_KEY_REFUSED');
      kra.keys['stranger-key-1'] = { pin: 'P099999999Q', test: false };
      expect((await isp('put', '/connection', { environment: 'live', apiKey: 'stranger-key-1' }).expect(422)).body.error).toBe('TAX_OTHER_BUSINESS');
      await isp('put', '/connection', { environment: 'test', apiKey: 'test-key-0001' }).expect(200);
      const sent = (await isp('post', '/test').expect(200)).body;
      expect(sent).toMatchObject({ status: 'accepted', amount: 10, tax: 1.38, environment: 'test', kraUrl: expect.stringContaining('etims-sbx.kra.go.ke') });
      expect((await isp('put', '/mode', { mode: 'automatic' }).expect(422)).body.details.missing).toEqual(['live']);

      const live = await isp('put', '/connection', { environment: 'live', apiKey: 'live-key-0001' }).expect(200);
      expect(live.body.canStart).toEqual({ automatic: true, by_hand: true });
      expect(JSON.stringify(live.body)).not.toContain('live-key-0001');
      const [row] = await q(`select api_key_enc from tax_sellers where tenant_id = $1`, [t.tenantId]);
      expect(row.api_key_enc).toMatch(/^v1\./);
    });

    it('starts today, and holds the first real invoice for NetPort to look at', async () => {
      const old = await paid(500, { paid_at: new Date(Date.now() - 3 * 86_400_000), credited_at: new Date(Date.now() - 3 * 86_400_000) });
      expect((await isp('put', '/mode', { mode: 'automatic' }).expect(200)).body).toMatchObject({ mode: 'automatic', startDate: kenyaDay(new Date()), holdUp: 'first_check' });
      expect(await doc(old)).toBeUndefined();
      await tick();
      expect(kra.sales.filter((s) => !s.trader_invoice_number.includes('-I000001'))).toEqual([]);
      const first = (await np('get').expect(200)).body.waitingFirst;
      expect(first).toHaveLength(1);
      expect(first[0].document).toMatchObject({ amount: 1160, tax: 160, sellerPin: 'P051234567X' });
      await np('post', `/sellers/${first[0].sellerId}/approve-first`).expect(200);
      await tick();
      expect((await docs()).map((d) => d.status)).toEqual(['accepted']);
    });
  });

  describe('one payment, one invoice', () => {
    it('from a real M-Pesa payment, with the amounts KRA expects', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      await q(`update customers set kra_pin = 'A001234567Z', full_name = 'Wanjiku Traders' where id = $1`, [c.id]);
      const token = await subscriberLogin(ctx, t, c.phone);
      const pay = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('pay-'), planId: t.planId }).expect(201);
      const push = ctx.daraja.pushes.at(-1)!;
      const message = stkCallback(push.checkoutRequestId, { amount: push.amount, receipt: receipt(), phone: c.phone });
      message.Body.stkCallback.CallbackMetadata!.Item.find((i) => i.Name === 'TransactionDate')!.Value = Number(`${kenyaDay(new Date()).replace(/-/g, '')}000001`);
      for (let i = 0; i < 2; i++) await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(message).expect(200);
      await Promise.all([tick(), tick(0)]);
      const d = await doc(pay.body.paymentId ?? pay.body.id);
      expect(d).toMatchObject({ status: 'accepted', kind: 'invoice', buyer_pin: 'A001234567Z', tax_code: 'B', kra_signature: 'SIGNATURE0000001', amount_differs: false });
      const [sale] = kra.of(d.number);
      expect(kra.of(d.number)).toHaveLength(1);
      const cents = push.amount * 100;
      expect(sale.body).toMatchObject({ customer_tin: 'A001234567Z', customer_name: 'Wanjiku Traders', payment_type_code: '06', sale_date: kenyaDay(new Date()), invoice_status_code: '02' });
      expect(sale.body.items[0]).toMatchObject({ quantity: 1, is_stockable: false, item_tax_type_code: 'B', total_amount: push.amount, tax_amount: Math.round((cents * 16) / 116) / 100 });
      expect(sale.body.callback_url).toMatch(/\/webhooks\/tax\/[0-9a-f]{64}$/);

      const mine = (await ctx.http().get('/me/tax').set(auth(token)).expect(200)).body;
      expect(mine).toMatchObject({ available: true, kraPin: 'A001234567Z' });
      expect(mine.invoices).toHaveLength(1);
      expect(mine.invoices[0]).toMatchObject({ number: d.number, kraUrl: expect.stringMatching(/^https:\/\/etims\.kra\.go\.ke/) });
      expect(Object.keys(mine.invoices[0])).not.toContain('tries');
    });

    it('without a KRA PIN no name is sent', async () => {
      const p = await paid();
      await tick();
      const d = await doc(p);
      expect(kra.of(d.number)[0].body).not.toHaveProperty('customer_name');
      expect(d.buyer_name).toBeTruthy();
    });

    it('a lost answer, silence, errors and "too many" never make a second one, and nothing is dropped', async () => {
      for (const fault of ['lost', 'silent', '500', '429'] as const) {
        const p = await paid();
        kra.faults = [fault];
        await tick();
        expect((await doc(p)).status).toBe('waiting');
        await tick(5);
        const d = await doc(p);
        expect([fault, d.status, kra.of(d.number).length]).toEqual([fault, 'accepted', 1]);
      }
    });

    it('a server that stopped half way finds its own invoice again', async () => {
      const p = await paid();
      kra.faults = ['lost'];
      await tick();
      // As if it died before it could write down anything after sending.
      await q(`update tax_documents set unsure = true, claimed_until = $2 where source_key = $1`, [`payment:${p}`, new Date(clock + 3 * MIN)]);
      await tick(1);
      expect((await doc(p)).status).toBe('waiting');
      await tick(5);
      const d = await doc(p);
      expect([d.status, kra.of(d.number).length]).toEqual(['accepted', 1]);
    });

    it('waits for KRA, and believes the provider\'s message only after asking', async () => {
      kra.slow = 1;
      const p = await paid();
      await tick();
      const d = await doc(p);
      expect(d.status).toBe('sent');
      const [{ callback_token: secret }] = await q(`select callback_token from tax_sellers where tenant_id = $1`, [t.tenantId]);
      const tell = (token: string) => ctx.http().post(`/webhooks/tax/${token}`).send({ event: 'sale.sync', data: { trader_invoice_number: d.number, queue_status: 'completed' } });
      await tell('0'.repeat(64)).expect(200);
      await tell(secret).expect(200);
      expect((await doc(p)).status).toBe('sent');
      await tick();
      await tick();
      expect((await doc(p)).status).toBe('accepted');
      kra.slow = 0;
    });

    it('a refused one says why, can be put right, and keeps its number', async () => {
      const p = await paid();
      await q(`update customers set kra_pin = 'A009999999B' where id = $1`, [customer.id]);
      kra.faults = ['refuse'];
      await tick();
      const d = await doc(p);
      expect(d).toMatchObject({ status: 'refused', problem: 'KRA said: Invalid customer PIN' });
      await isp('post', `/documents/${d.id}/retry`, { buyerPin: null }).expect(200);
      await tick();
      expect(await doc(p)).toMatchObject({ status: 'accepted', number: d.number, buyer_pin: null });
      expect(kra.of(d.number).map((s) => s.status)).toEqual(['failed', 'completed']);
      expect((await isp('post', `/documents/${d.id}/retry`, {}).expect(409)).body.error).toBe('TAX_NOT_REFUSED');
      const again = await paid();
      kra.faults = ['400'];
      await tick();
      expect((await doc(again)).problem).toBe('customer_tin: unknown taxpayer');
      await isp('post', `/documents/${(await doc(again)).id}/retry`, {}).expect(200);
      await tick();
    });

    it('what is not new income gets none', async () => {
      const ids = [
        await paid(300, { provider: 'credit', method: 'credit' }),
        await paid(300, { provider: 'voucher', method: 'voucher' }),
        await paid(300, { status: 'pending', credited_at: null }),
        await paid(300, { raw: JSON.stringify({ duplicateOf: 'x' }) }),
      ];
      await tick();
      for (const id of ids) expect(await doc(id)).toBeUndefined();
    });

    it('refunds: part, then the rest; each after its invoice', async () => {
      const p = await paid(1000, { amount_received_cents: 100_050 });
      await refund(p, 400);
      await refund(p, 600);
      await tick();
      await tick();
      const notes = await q(`select * from tax_documents where kind = 'credit_note' and payment_id = $1 order by number`, [p]);
      expect(notes.map((n) => [Number(n.amount_cents), n.status])).toEqual([[40_000, 'accepted'], [60_050, 'accepted']]);
      const whole = await paid(700);
      await tick();
      await refund(whole, 700);
      await tick();
      const [n] = await q(`select * from tax_documents where kind = 'credit_note' and payment_id = $1`, [whole]);
      expect(n.status).toBe('accepted');
      expect(kra.requests.filter((r) => r.path === '/credit-notes/express').map((r) => r.body.trader_invoice_number)).toEqual([n.number]);
    });

    it('a payment moved to another customer: credit note, then a new invoice for the right one', async () => {
      const p = await paid(900);
      await tick();
      const c = await createCustomer(ctx, t, t.planId);
      await q(`insert into payment_decisions (tenant_id, payment_id, kind, from_customer_id, to_customer_id, amount) values ($1, $2, 'moved', $3, $4, 900)`, [t.tenantId, p, customer.id, c.id]);
      await refund(p, 900);
      await tick();
      await tick();
      const all = await q(`select kind, customer_id, status, source_key from tax_documents where payment_id = $1 order by right(number, 6)`, [p]);
      expect(all.map((d) => [d.kind, d.customer_id, d.status])).toEqual([['invoice', customer.id, 'accepted'], ['credit_note', customer.id, 'accepted'], ['invoice', c.id, 'accepted'], ['credit_note', c.id, 'accepted']]);
    });

    it('a new package waits for its tax code instead of going out wrong', async () => {
      const [plan] = await q<{ id: string }>(`insert into plans (tenant_id, name, speed_mbps, price) values ($1, 'Night 50', 50, 800) returning id`, [t.tenantId]);
      const [inv] = await q<{ id: string }>(`insert into invoices (description, period_days, kind, tenant_id, customer_id, plan_id, amount, subtotal, discount, status, due_at, number) select description, period_days, kind, tenant_id, customer_id, $2, 800, 1000, 200, 'paid', now(), $3 from invoices where customer_id = $1 limit 1 returning id`, [customer.id, plan.id, uniq('INV-')]);
      const p = await paid(800, { invoice_id: inv.id });
      await q(`insert into customer_credits (tenant_id, customer_id, amount, kind, invoice_id) values ($1, $2, -800, 'invoice_settlement', $3)`, [t.tenantId, customer.id, inv.id]);
      await tick();
      expect(await doc(p)).toMatchObject({ status: 'needs_details', problem: expect.stringContaining('Night 50'), discount_cents: '20000', price_cents: '100000' });
      expect((await isp('get').expect(200)).body).toMatchObject({ counts: { toFix: 1 }, canStart: { automatic: false } });
      await isp('put', '/lines', { lines: [{ key: `plan:${plan.id}`, taxCode: 'A', classCode: '83110000' }] }).expect(200);
      await tick();
      const d = await doc(p);
      expect(d).toMatchObject({ status: 'accepted', tax_code: 'A', tax_cents: '0', amount_differs: false });
      expect(kra.of(d.number)[0].body.items[0]).toMatchObject({ total_amount: 1000, discount_amount: 200, taxable_amount: 800 });
    });

    it('sent papers cannot be changed or deleted, not even by a mistake in the code', async () => {
      const [d] = await docs();
      await expect(q(`update tax_documents set amount_cents = 1, price_cents = 1, tax_cents = 0 where id = $1`, [d.id])).rejects.toThrow(/keeps its/);
      await expect(q(`update tax_documents set buyer_name = 'X' where id = $1`, [d.id])).rejects.toThrow(/keeps its buyer_name/);
      await expect(q(`update tax_documents set status = 'waiting' where id = $1`, [d.id])).rejects.toThrow(/cannot be changed/);
      await expect(q(`delete from tax_documents where id = $1`, [d.id])).rejects.toThrow(/cannot be deleted/);
    });
  });

  describe('control', () => {
    it('a pause keeps the queue, tells the ISP\'s owner once, and touches no payment', async () => {
      await np('put', '/pause', { paused: true, reason: 'Wrong code somewhere' }).expect(200);
      await np('put', '/pause', { paused: true, reason: 'Wrong code somewhere' }).expect(200);
      const mails = ctx.queue.take(QUEUES.notifications, 'email').filter((j) => /paused tax invoices/.test(String(j.data.subject)));
      expect(mails.map((m) => m.data.to)).toEqual([t.ownerEmail]);
      const p = await paid();
      const before = kra.requests.length;
      await tick();
      expect((await doc(p)).status).toBe('waiting');
      expect((await isp('get').expect(200)).body.holdUp).toBe('paused');
      expect(kra.requests.length).toBe(before);
      await np('put', '/pause', { paused: false, reason: 'All is fine again' }).expect(200);
      await tick();
      expect((await doc(p)).status).toBe('accepted');
    });

    it('few a day in the first week', async () => {
      const [{ n }] = await q<{ n: number }>(`select count(*)::int as n from tax_documents where tenant_id = $1 and environment = 'live' and first_sent_at is not null`, [t.tenantId]);
      await np('put', '/limit', { limit: n + 1 }).expect(200);
      const [a, b] = [await paid(), await paid()];
      await tick();
      expect([(await doc(a)).status, (await doc(b)).status].sort()).toEqual(['accepted', 'waiting']);
      await np('put', '/limit', { limit: 500 }).expect(200);
      await tick();
      expect((await doc(b)).status).toBe('accepted');
    });

    it('a key that stops working is told, and a new one goes on where it stopped', async () => {
      delete kra.keys['live-key-0001'];
      const p = await paid();
      await tick();
      const o = (await isp('get').expect(200)).body;
      expect(o.connection.problem).toContain('no longer accepts the key');
      expect((await ctx.http().get(`/platform/tenants/${t.tenantId}/problems`).set(auth(root)).expect(200)).body.problems.map((x: { key: string }) => x.key)).toContain('tax.stopped');
      kra.keys['live-key-0002'] = { pin: 'P051234567X', test: false };
      await isp('put', '/connection', { environment: 'live', apiKey: 'live-key-0002' }).expect(200);
      await tick();
      expect((await doc(p)).status).toBe('accepted');
      expect((await isp('get').expect(200)).body.connection.problem).toBeNull();
    });

    it('a test key given as a live one stops before harm is done', async () => {
      await isp('put', '/connection', { environment: 'live', apiKey: 'mixed-key-0001' }).expect(200);
      const p = await paid();
      await tick();
      expect(await doc(p)).toMatchObject({ status: 'refused', provider_id: null, problem: expect.stringContaining('test system') });
      expect((await isp('get').expect(200)).body.connection).toMatchObject({ environment: 'test', problem: expect.stringContaining('test system') });
      await isp('put', '/connection', { environment: 'live', apiKey: 'live-key-0002' }).expect(200);
      await isp('post', `/documents/${(await doc(p)).id}/retry`, {}).expect(200);
      kra.sales.pop();
      await tick();
      expect((await doc(p)).status).toBe('accepted');
    });

    it('each night the payments and KRA are compared, and a difference is named', async () => {
      const days = ctx.app.get(TaxDays);
      const today = kenyaDay(new Date());
      const [seller] = await q(`select * from tax_sellers where tenant_id = $1`, [t.tenantId]);
      await ctx.app.get(TaxSender).tick(new Date((clock += 10 * MIN)));
      await days.run(new Date(Date.now() + 86_400_000));
      const check = async () => (await isp('get', '/days').expect(200)).body.data.find((d: { day: string }) => d.day === today);
      expect(await check()).toMatchObject({ withProvider: true, differences: [] });
      const [d] = (await docs()).filter((x) => x.kind === 'invoice' && x.status === 'accepted');
      const gone = kra.sales.splice(kra.sales.findIndex((s) => s.trader_invoice_number === d.number), 1);
      kra.sales.push({ ...gone[0], id: 'sale_stranger', trader_invoice_number: `${seller.number_prefix}-I999999` });
      await days.run(new Date(Date.now() + 86_400_000));
      expect((await check()).differences).toEqual([{ key: 'missing_at_provider', count: 1, numbers: [d.number] }, { key: 'unknown_at_provider', count: 1, numbers: [`${seller.number_prefix}-I999999`] }]);
    });

    it('the file for the accountant adds up', async () => {
      const day = kenyaDay(new Date());
      const csv = (await isp('get', `/documents.csv?from=${addDays(day, -30)}&to=${day}`).expect(200)).text.split('\r\n');
      const all = (await docs()).filter((d) => d.status !== 'needs_details');
      expect(csv).toHaveLength(all.length + 1);
      const sum = csv.slice(1).reduce((n, l) => n + Number(l.split('","')[9]), 0);
      expect(Math.round(sum * 100)).toBe(all.reduce((n, d) => n + (d.kind === 'invoice' ? 1 : -1) * Number(d.amount_cents), 0));
      await isp('get', '/documents.csv?from=2020-01-01&to=2026-01-01').expect(400);
    });

    it('another ISP sees none of it', async () => {
      await np('put', `/isps/${other.tenantId}`, { allowed: true, reason: 'Second ISP to try it' }).expect(200);
      const [d] = await docs();
      await isp('get', `/documents/${d.id}`, undefined, other.ownerToken).expect(404);
      expect((await isp('get', '/documents', undefined, other.ownerToken).expect(200)).body.meta.total).toBe(0);
      expect((await isp('get', `/customers/${customer.id}`, undefined, other.ownerToken).expect(200)).body).toEqual({ available: false, kraPin: null, invoices: [] });
      await isp('put', `/customers/${customer.id}/pin`, { kraPin: 'A001234567Z' }, other.ownerToken).expect(404);
    });

    it('by hand: the list to type in, and the KRA number written back once', async () => {
      await isp('put', '/details', { kraPin: 'P051111111K', registeredName: 'Other Net', address: 'Nakuru town', vatRegistered: false, chargesExcise: false }, other.ownerToken).expect(200);
      await isp('put', '/steps', { step: 'accountant', done: true }, other.ownerToken).expect(200);
      await isp('put', '/mode', { mode: 'by_hand' }, other.ownerToken).expect(200);
      const c = await createCustomer(ctx, other, other.planId);
      const [a, b] = [await paid(1500, { tenant_id: other.tenantId, customer_id: c.id }), await paid(1500, { tenant_id: other.tenantId, customer_id: c.id })];
      await tick();
      const [x, y] = [await doc(a), await doc(b)];
      expect(x).toMatchObject({ status: 'by_hand', tax_code: 'D', tax_cents: '0' });
      const enter = (id: string, kraNumber: string) => isp('post', `/documents/${id}/by-hand`, { kraNumber, issuedOn: kenyaDay(new Date()) }, other.ownerToken);
      await enter(x.id, 'KRA-100').expect(200);
      expect((await enter(y.id, 'KRA-100').expect(409)).body.error).toBe('TAX_NUMBER_USED');
      await enter(x.id, 'KRA-101').expect(200);
      expect(kra.sales.some((s) => s.trader_invoice_number === x.number)).toBe(false);
    });

    it('closing a stage again hides it from new ISPs, but not from one with real invoices', async () => {
      await stage('hidden').expect(200);
      await isp('get').expect(200);
      await isp('get', '', undefined, other.ownerToken).expect(200);
      const third = await setupTenant(ctx);
      await isp('get', '', undefined, third.ownerToken).expect(404);
    });
  });

  it('NetPort\'s own invoices to ISPs for what they paid', async () => {
    for (const s of ['practice', 'netport']) await stage(s).expect(200);
    await np('put', '/own/details', { kraPin: 'P051234567X', registeredName: 'NetPort', address: 'Nairobi', vatRegistered: true, chargesExcise: false }).expect(200);
    const lines = (await np('get', '/own/lines').expect(200)).body.data as { key: string; classCode: string }[];
    await np('put', '/own/lines', { lines: lines.map((l) => ({ key: l.key, taxCode: 'B', classCode: l.classCode })) }).expect(200);
    for (const step of ['accountant', 'agreement', 'kra_signup']) await np('put', '/own/steps', { step, done: true }).expect(200);
    await np('put', '/own/connection', { environment: 'test', apiKey: 'test-key-0001' }).expect(200);
    await np('post', '/own/test').expect(200);
    await np('put', '/own/connection', { environment: 'live', apiKey: 'live-key-0002' }).expect(200);
    const [p] = await q<{ id: string }>(`insert into platform_payments (tenant_id, kind, status, method, provider, amount_kes, paid_at) values ($1, 'sms_credits', 'success', 'mpesa', 'mpesa', 2320, now()) returning id`, [other.tenantId]);
    await np('put', '/own/mode', { mode: 'automatic' }).expect(200);
    const waiting = (await np('get').expect(200)).body.waitingFirst;
    expect(waiting.map((w: { name: string }) => w.name)).toEqual(['NetPort']);
    await np('post', `/sellers/${waiting[0].sellerId}/approve-first`).expect(200);
    await tick();
    const [d] = await q(`select * from tax_documents where source_key = $1`, [`platform:${p.id}`]);
    expect(d).toMatchObject({ status: 'accepted', tenant_id: null, buyer_tenant_id: other.tenantId, buyer_pin: 'P051111111K', class_code: '81161600', tax_cents: '32000' });
    expect((await ctx.http().get('/tax/from-netport').set(auth(other.ownerToken)).expect(200)).body.data).toEqual([]);
    await stage('chosen').expect(200);
    expect((await ctx.http().get('/tax/from-netport').set(auth(other.ownerToken)).expect(200)).body.data).toHaveLength(1);
    expect((await ctx.http().get('/tax/from-netport').set(auth(t.ownerToken)).expect(200)).body.data).toEqual([]);
  });
});
