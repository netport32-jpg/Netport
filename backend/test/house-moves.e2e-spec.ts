import { MovesService } from '../src/connections/moves.service';
import { moveRefund, refundKey } from '../src/connections/move-rules';
import { nairobiDay } from '../src/connections/connection-rules';
import { auth, createCustomer, createTestContext, receipt, setupTenant, stepUp, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

/** Moving house: asked in the app, priced by the ISP, agreed by the customer, done by the technician. */
describe('Moving house', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;
  let owner: string;
  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
    other = await setupTenant(ctx);
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    owner = (await q<{ id: string }>(`select id from staff_users where tenant_id = $1 and email = $2`, [t.tenantId, t.ownerEmail]))[0].id;
  });
  afterAll(() => ctx.close());

  const q = async <T = Record<string, unknown>>(text: string, args: unknown[] = []) => (await ctx.admin.query(text, args)).rows as T[];
  const staff = (path: string, body: object = {}, token = t.ownerToken) => ctx.http().post(`/house-moves${path}`).set(auth(token)).send(body);
  const where = { area: 'Ruiru', address: 'Flat B4, Sunrise Court', moveDate: nairobiDay(5), phone: '0712345678', lat: -1.145, lng: 36.96, accuracyM: 20 };

  /** A customer with paid days left, living in Kasarani. */
  const home = async () => {
    const c = await createCustomer(ctx, t, t.planId);
    await q(`update invoices set status = 'void' where customer_id = $1`, [c.id]);
    await q(`update subscriptions set status = 'active', started_at = now(), expires_at = now() + interval '20 days' where customer_id = $1`, [c.id]);
    await q(`update customers set status = 'active', area = 'Kasarani', address = 'Plot 7', latitude = -1.22, longitude = 36.89, location_source = 'install', located_at = now() - interval '1 year' where id = $1`, [c.id]);
    const token = await subscriberLogin(ctx, t, c.phone);
    const me = (path: string, body: object = {}) => ctx.http().post(`/me/move${path}`).set(auth(token)).send(body);
    return { ...c, token, me, mine: async () => (await ctx.http().get('/me/move').set(auth(token)).expect(200)).body.move };
  };
  type Home = Awaited<ReturnType<typeof home>>;
  const asked = async (h: Home, over: object = {}) => (await h.me('', { ...where, ...over }).expect(201)).body.move.id as string;
  const agreed = async (h: Home, feeKes: number) => {
    const id = await asked(h);
    await staff(`/${id}/offer`, { feeKes }).expect(200);
    if (feeKes) await h.me(`/${id}/accept`, { feeKes }).expect(200);
    return id;
  };
  /** Pays the bill of the move from the phone, all the way to Safaricom's answer. */
  const pay = async (h: Home) => {
    const { invoiceId } = await h.mine();
    const r = await ctx.http().post('/payments/initiate').set(auth(h.token)).send({ idempotencyKey: uniq('move-pay-'), invoiceId }).expect(201);
    const push = ctx.daraja.pushes.at(-1)!;
    await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(push.checkoutRequestId, { amount: push.amount, receipt: receipt(), phone: h.phone })).expect(200);
    return r.body.amount as number;
  };
  const credit = async (id: string) => Number((await q<{ n: string }>(`select coalesce(sum(amount), 0) as n from customer_credits where customer_id = $1`, [id]))[0].n);
  const place = async (id: string) => (await q(`select area, address, latitude, longitude, location_source from customers where id = $1`, [id]))[0];
  const expiry = async (id: string) => (await q<{ status: string; expires_at: Date }>(`select status, expires_at from subscriptions where customer_id = $1`, [id]))[0];
  const finishJob = async (jobId: string) => {
    await ctx.http().post(`/jobs/${jobId}/status`).set(auth(t.ownerToken)).send({ status: 'en_route' }).expect(201);
    await ctx.http().post(`/jobs/${jobId}/status`).set(auth(t.ownerToken)).send({ status: 'on_site' }).expect(201);
    await ctx.http().post(`/jobs/${jobId}/complete`).set(auth(t.ownerToken)).send({ skipSignOffReason: 'Phone was off' }).expect(201);
  };

  it('from "I am moving" to the new address, which changes only when the job is done', async () => {
    const h = await home();
    const before = await expiry(h.id);
    const id = await asked(h);
    expect((await h.me('', where).expect(409)).body.error).toBe('MOVE_OPEN');
    const list = (await ctx.http().get('/house-moves').set(auth(t.ownerToken)).expect(200)).body;
    expect(list.data[0]).toMatchObject({ id, status: 'new', area: 'Ruiru', from: { area: 'Kasarani', address: 'Plot 7' }, customer: { id: h.id }, lat: -1.145 });
    expect((await ctx.http().get('/live/nav-counts').set(auth(t.ownerToken)).expect(200)).body.counts['/admin/requests']).toBe(1);

    // No visit before the customer agrees to the price they saw.
    expect((await staff(`/${id}/book`).expect(409)).body.error).toBe('MOVE_NOT_AGREED');
    await staff(`/${id}/offer`, { feeKes: 1500 }).expect(200);
    expect((await staff(`/${id}/book`).expect(409)).body.error).toBe('MOVE_NOT_AGREED');
    await staff(`/${id}/offer`, { feeKes: 1000, note: 'New cable included' }).expect(200);
    expect((await h.me(`/${id}/accept`, { feeKes: 1500 }).expect(409)).body.error).toBe('MOVE_FEE_CHANGED');
    await Promise.all([h.me(`/${id}/accept`, { feeKes: 1000 }).expect(200), h.me(`/${id}/accept`, { feeKes: 1000 }).expect(200)]);
    expect(await q(`select amount, status, plan_id from invoices where customer_id = $1 and status <> 'void'`, [h.id])).toEqual([{ amount: 1000, status: 'open', plan_id: null }]);
    expect((await staff(`/${id}/offer`, { feeKes: 5000 }).expect(409)).body.error).toBe('MOVE_STATUS');

    expect(await pay(h)).toBe(1000);
    expect(await h.mine()).toMatchObject({ status: 'accepted', feePaid: true, invoiceId: null });
    expect(await expiry(h.id)).toEqual(before);

    const start = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const [one, two] = await Promise.all([staff(`/${id}/book`, { scheduledStart: start, assigneeId: owner }).expect(200), staff(`/${id}/book`, { scheduledStart: start, assigneeId: owner }).expect(200)]);
    expect(one.body.jobId).toBe(two.body.jobId);
    expect(await q(`select type, address from jobs where customer_id = $1`, [h.id])).toEqual([{ type: 'relocation', address: 'Flat B4, Sunrise Court, Ruiru' }]);
    expect(await place(h.id)).toMatchObject({ area: 'Kasarani', address: 'Plot 7', latitude: -1.22 });
    const job = (await ctx.http().get(`/jobs/${one.body.jobId}`).set(auth(t.ownerToken)).expect(200)).body;
    expect(job.home).toMatchObject({ latitude: -1.145, longitude: 36.96 });

    await finishJob(one.body.jobId);
    expect(await place(h.id)).toEqual({ area: 'Ruiru', address: 'Flat B4, Sunrise Court', latitude: -1.145, longitude: 36.96, location_source: 'customer' });
    expect(await expiry(h.id)).toEqual(before);
    expect(await h.mine()).toMatchObject({ status: 'done', canCancel: false });
    expect((await staff(`/${id}/cancel`, { reason: 'Too late', customerAsked: true }).expect(409)).body.error).toBe('MOVE_STATUS');
    expect(await credit(h.id)).toBe(0);
  });

  it('a free move needs no answer, and a place not covered changes nothing', async () => {
    const h = await home();
    const id = await asked(h);
    await staff(`/${id}/offer`, { feeKes: 0 }).expect(200);
    expect(await h.mine()).toMatchObject({ status: 'accepted', feeKes: 0, invoiceId: null });
    expect((await staff(`/${id}/not-covered`).expect(409)).body.error).toBe('MOVE_STATUS');
    await h.me(`/${id}/cancel`).expect(200);

    const again = await asked(h);
    await staff(`/${again}/not-covered`, { note: 'No mast there' }).expect(200);
    expect(await h.mine()).toMatchObject({ status: 'not_covered' });
    expect(await place(h.id)).toMatchObject({ area: 'Kasarani' });
    await asked(h);
  });

  it('cancelling an unpaid fee withdraws the bill; money that comes later stays theirs', async () => {
    const h = await home();
    const id = await agreed(h, 800);
    const { invoiceId } = await h.mine();
    const r = await ctx.http().post('/payments/initiate').set(auth(h.token)).send({ idempotencyKey: uniq('move-late-'), invoiceId }).expect(201);
    expect(r.body.amount).toBe(800);
    const push = ctx.daraja.pushes.at(-1)!;
    await h.me(`/${id}/cancel`).expect(200);
    expect(await q(`select status from invoices where id = $1`, [invoiceId])).toEqual([{ status: 'void' }]);
    await ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(push.checkoutRequestId, { amount: 800, receipt: receipt(), phone: h.phone })).expect(200);
    expect(await credit(h.id)).toBe(800);
    expect(await h.mine()).toMatchObject({ status: 'cancelled', refundedKes: 0 });
  });

  it('a part payment waits as credit and comes free again when the move is cancelled', async () => {
    const h = await home();
    const id = await agreed(h, 1000);
    await ctx.http().post(`/customers/${h.id}/credit`).set(auth(t.ownerToken)).send({ amount: 400, note: 'Paid part in cash' }).expect(201);
    expect(await h.mine()).toMatchObject({ feePaid: false });
    await ctx.http().post(`/customers/${h.id}/credit`).set(auth(t.ownerToken)).send({ amount: 600, note: 'Paid the rest' }).expect(201);
    expect(await h.mine()).toMatchObject({ feePaid: true });
    expect(await credit(h.id)).toBe(0);
    await h.me(`/${id}/cancel`).expect(200);
    expect(await credit(h.id)).toBe(1000);
  });

  it('a paid fee comes back by the ISP’s rule, once, however often Cancel is pressed', async () => {
    await ctx.http().put('/connection-requests/settings').set(auth(t.ownerToken)).send({ payWhen: 'after_install', remindAfterHours: 2, websiteForm: true, moveRefundPercent: 50 }).expect(200);
    const h = await home();
    const id = await agreed(h, 1001);
    // A rule changed after the customer agreed does not touch what they were promised.
    await ctx.http().put('/connection-requests/settings').set(auth(t.ownerToken)).send({ payWhen: 'after_install', remindAfterHours: 2, websiteForm: true, moveRefundPercent: 0 }).expect(200);
    await pay(h);
    await Promise.all([1, 2, 3].map(() => h.me(`/${id}/cancel`).expect(200)));
    expect(await credit(h.id)).toBe(501);
    expect(await q(`select amount from customer_credits where request_key = $1`, [refundKey(id)])).toEqual([{ amount: 501 }]);

    // The ISP calls it off: everything comes back.
    const g = await home();
    const mine = await agreed(g, 900);
    await pay(g);
    const booked = (await staff(`/${mine}/book`).expect(200)).body;
    await staff(`/${mine}/cancel`, { reason: 'We have no cable this month', customerAsked: false }).expect(200);
    expect(await credit(g.id)).toBe(900);
    expect(await q(`select status from jobs where id = $1`, [booked.jobId])).toEqual([{ status: 'cancelled' }]);
    await ctx.http().put('/connection-requests/settings').set(auth(t.ownerToken)).send({ payWhen: 'after_install', remindAfterHours: 2, websiteForm: true, moveRefundPercent: 100 }).expect(200);
  });

  it('nobody cancels behind a technician who is on the way; a cancelled visit can be booked again', async () => {
    const h = await home();
    const id = await agreed(h, 500);
    const { jobId } = (await staff(`/${id}/book`, { assigneeId: owner }).expect(200)).body;
    await ctx.http().post(`/jobs/${jobId}/status`).set(auth(t.ownerToken)).send({ status: 'en_route' }).expect(201);
    expect(await h.mine()).toMatchObject({ canCancel: false });
    expect((await h.me(`/${id}/cancel`).expect(409)).body.error).toBe('MOVE_STARTED');
    expect((await staff(`/${id}/cancel`, { reason: 'Changed mind', customerAsked: true }).expect(409)).body.error).toBe('MOVE_STARTED');
    await ctx.http().post(`/jobs/${jobId}/status`).set(auth(t.ownerToken)).send({ status: 'cancelled', note: 'Rain' }).expect(201);
    expect(await h.mine()).toMatchObject({ status: 'accepted' });
    const again = (await staff(`/${id}/book`, { assigneeId: owner }).expect(200)).body;
    expect(again.jobId).not.toBe(jobId);
  });

  it('a paused plan keeps its days and comes back when the move is done', async () => {
    const h = await home();
    const before = await expiry(h.id);
    const id = await agreed(h, 0);
    expect((await staff(`/${id}/pause`, { days: 7 }).expect(200)).body.pausedUntil).toBeTruthy();
    await q(`update subscriptions set paused_at = paused_at - interval '3 days' where customer_id = $1`, [h.id]);
    const { jobId } = (await staff(`/${id}/book`, { assigneeId: owner }).expect(200)).body;
    await finishJob(jobId);
    const after = await expiry(h.id);
    expect(after.status).toBe('active');
    expect(Math.round((after.expires_at.getTime() - before.expires_at.getTime()) / 86_400_000)).toBe(3);
  });

  it('a stop between the job and the address is put right by the next sweep', async () => {
    const h = await home();
    const id = await agreed(h, 0);
    const { jobId } = (await staff(`/${id}/book`, { assigneeId: owner }).expect(200)).body;
    await q(`update jobs set status = 'done', completed_at = now() where id = $1`, [jobId]);
    const svc = ctx.app.get(MovesService);
    expect(await svc.catchUp()).toBe(1);
    expect(await svc.catchUp()).toBe(0);
    expect(await place(h.id)).toMatchObject({ area: 'Ruiru' });
  });

  it('a deleted customer has no move left and no bill for it', async () => {
    const h = await home();
    await agreed(h, 700);
    await ctx.http().delete(`/customers/${h.id}`).set(auth(t.ownerToken)).expect(200);
    expect(await q(`select m.status, i.status as bill from house_moves m join invoices i on i.id = m.invoice_id where m.customer_id = $1`, [h.id])).toEqual([{ status: 'cancelled', bill: 'void' }]);
  });

  it('one ISP or customer never reaches another’s move', async () => {
    const [h, g] = [await home(), await home()];
    const id = await asked(h);
    await g.me(`/${id}/cancel`).expect(404);
    await g.me(`/${id}/accept`, { feeKes: 0 }).expect(404);
    for (const [path, body] of [['offer', { feeKes: 0 }], ['cancel', { reason: 'Mine now', customerAsked: true }], ['book', {}], ['not-covered', {}]] as const) await staff(`/${id}/${path}`, body, other.ownerToken).expect(404);
    await ctx.http().get(`/house-moves/${id}`).set(auth(other.ownerToken)).expect(404);
    expect((await ctx.http().get('/house-moves').set(auth(other.ownerToken)).expect(200)).body.data).toEqual([]);
    await ctx.http().get('/house-moves').set(auth(h.token)).expect(403);
    await h.me(`/${id}/cancel`).expect(200);
    await h.me('', { ...where, moveDate: nairobiDay(-1) }).expect(400);
    await h.me('', { ...where, lat: 0, lng: 0 }).expect(422);
  });

  it('refund sums never pass what was paid', () => {
    expect([moveRefund(1001, 50), moveRefund(1000, 100), moveRefund(1000, 0), moveRefund(1, 1), moveRefund(0, 100), moveRefund(500, 140)]).toEqual([501, 1000, 0, 1, 0, 500]);
  });
});
