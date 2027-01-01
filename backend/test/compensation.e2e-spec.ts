import { eq } from 'drizzle-orm';
import { CompensationService } from '../src/compensation/compensation.service';
import { DatabaseService } from '../src/database/database.service';
import { incidents } from '../src/database/schema';
import { HubClient } from '../src/network/hub.client';
import { QUEUES } from '../src/queues/queue.service';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** MASTER_PLAN §8.2 outage credits, §26 targeted compensation, compliance pack. */
describe('Compensation and compliance (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let cs: { id: string; token: string; email: string };
  let accountant: { id: string; token: string; email: string };
  let comp: CompensationService;

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    comp = ctx.app.get(CompensationService);
    a = await setupTenant(ctx, { planPrice: 3000 });
    // Many customers get credit in one day here; the daily staff limit has its own tests.
    await ctx.http().put('/approvals/credit-limit').set(auth(a.ownerToken)).send({ limitKes: 1_000_000 }).expect(200);
    b = await setupTenant(ctx);
    cs = await inviteStaff(ctx, a, 'customer_service');
    accountant = await inviteStaff(ctx, a, 'accounting');
  });
  afterAll(() => ctx.close());

  /** Router with two paid customers: `online` had a session just before the outage, `idle` didn't. */
  async function routerWithCustomers(name: string) {
    const router = await ctx.http().post('/network/routers').set(auth(a.ownerToken)).send({ name, role: 'pppoe', mode: 'radius' }).expect(201);
    const nasId = router.body.router.id as string;
    await ctx.admin.query(`update nas_devices set onboarding = 'adopted', last_heartbeat_at = now() where id = $1`, [nasId]);
    const people = [];
    for (let i = 0; i < 2; i++) {
      const c = await createCustomer(ctx, a, a.planId);
      await ctx.http().post(`/customers/${c.id}/credit`).set(auth(a.ownerToken)).send({ amount: a.planPrice, note: 'cash' }).expect(201);
      const sa = await ctx
        .http()
        .post('/network/service-accounts')
        .set(auth(a.ownerToken))
        .send({ customerId: c.id, nasId, type: 'pppoe', username: `c${Date.now()}${i}${Math.floor(Math.random() * 1e4)}`, password: 'Initial-pw1' })
        .expect(201);
      people.push({ ...c, serviceAccountId: sa.body.id as string });
    }
    return { nasId, online: people[0], idle: people[1] };
  }

  /** Declare, back-date to `hours` ago, record a session for `online`, then resolve. */
  async function outage(r: Awaited<ReturnType<typeof routerWithCustomers>>, hours: number, opts: { forceMajeure?: boolean } = {}) {
    const inc = await ctx.http().post('/incidents').set(auth(a.ownerToken)).send({ title: 'Mast power cut', nasIds: [r.nasId] }).expect(201);
    const id = inc.body.id as string;
    const mins = Math.round(hours * 60);
    await ctx.admin.query(`update incidents set started_at = now() - make_interval(mins => $2) where id = $1`, [id, mins]);
    await ctx.admin.query(
      `insert into radius_sessions (tenant_id, nas_id, customer_id, service_account_id, acct_session_id, username, started_at, updated_at, stopped_at)
       values ($1, $2, $3, $4, $5, 'u', now() - make_interval(mins => $6 + 120), now() - make_interval(mins => $6), now() - make_interval(mins => $6))`,
      [a.tenantId, r.nasId, r.online.id, r.online.serviceAccountId, `s-${id}`, mins],
    );
    if (opts.forceMajeure) await ctx.http().patch(`/incidents/${id}`).set(auth(a.ownerToken)).send({ forceMajeure: true }).expect(200);
    await ctx.http().patch(`/incidents/${id}`).set(auth(a.ownerToken)).send({ status: 'resolved' }).expect(200);
    return id;
  }
  const expiry = async (customerId: string) => (await ctx.admin.query(`select expires_at from subscriptions where customer_id = $1`, [customerId])).rows[0].expires_at as Date;
  const applyQueued = async () => {
    for (const j of ctx.queue.take(QUEUES.billing, 'compensation-apply')) await comp.processApply(j.data.tenantId as string, j.data.runId as string);
  };

  it('proposes an outage credit on resolve, only for people online, and applies it once after approval', async () => {
    const r = await routerWithCustomers('Kasarani');
    const before = await expiry(r.online.id);
    const idleBefore = await expiry(r.idle.id);
    const incidentId = await outage(r, 5);

    const run = (await ctx.admin.query(`select * from compensation_runs where incident_id = $1`, [incidentId])).rows[0];
    expect(run).toMatchObject({ source: 'incident', status: 'requested', customer_count: 1, total_value: 100 }); // 1 day of KES 3000/30 days
    const list = await ctx.http().get('/compensation?status=open').set(auth(cs.token)).expect(200);
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(run.id);
    const who = await ctx.http().get(`/compensation/${run.id}/customers`).set(auth(cs.token)).expect(200);
    expect(who.body.data).toEqual([expect.objectContaining({ customerId: r.online.id, seconds: 86_400, value: 100, status: 'pending' })]);

    // Customer service may plan but not approve; accounting approves.
    await ctx.http().post(`/compensation/${run.id}/decide`).set(auth(cs.token)).send({ approve: true }).expect(403);
    // Approvers can see what they approve (but can't plan it).
    expect((await ctx.http().get('/compensation?status=requested').set(auth(accountant.token)).expect(200)).body.data.map((x: { id: string }) => x.id)).toContain(run.id);
    await ctx.http().get(`/compensation/${run.id}`).set(auth(accountant.token)).expect(200);
    await ctx.http().post('/compensation/preview').set(auth(accountant.token)).send({ grant: { kind: 'credit', amount: 10 } }).expect(403);
    await ctx.http().post(`/compensation/${run.id}/decide`).set(auth(accountant.token)).send({ approve: true }).expect(201);
    await applyQueued();
    // The customer's timeline shows it.
    const hist = await ctx.http().get(`/compensation/customers/${r.online.id}`).set(auth(cs.token)).expect(200);
    expect(hist.body).toEqual([expect.objectContaining({ kind: 'time', seconds: 86_400 })]);
    const after = await expiry(r.online.id);
    expect(after.getTime() - before.getTime()).toBe(86_400_000);
    expect(await expiry(r.idle.id)).toEqual(idleBefore);
    const ext = await ctx.admin.query(`select reason, seconds from service_extensions where customer_id = $1`, [r.online.id]);
    expect(ext.rows).toEqual([{ reason: 'outage', seconds: 86_400 }]);
    const note = await ctx.admin.query(`select title, body from notifications where customer_id = $1 and title = 'Time added'`, [r.online.id]);
    expect(note.rows[0].body).toMatch(/sorry for the recent outage\. We added 1 day to your package\./);
    const done = await ctx.http().get(`/compensation/${run.id}`).set(auth(a.ownerToken)).expect(200);
    expect(done.body).toMatchObject({ status: 'applied', appliedCount: 1, totalValue: 100, requestedBy: 'NetPort (outage policy)' });

    // Running the job again changes nothing; a second run for the same outage leaves them out.
    await comp.processApply(a.tenantId, run.id);
    expect((await expiry(r.online.id)).getTime()).toBe(after.getTime());
    const again = await ctx
      .http()
      .post('/compensation/preview')
      .set(auth(cs.token))
      .send({ incidentId, filters: {}, grant: { kind: 'time', mode: 'outage', unit: 'hour' } })
      .expect(201);
    expect(again.body).toMatchObject({ customers: 1, alreadyCompensated: 1, seconds: 5 * 3600 }); // only `idle` is new

    // The resolve hook firing again (a retried job, a second worker) never proposes twice.
    const row = await ctx.app.get(DatabaseService).asSystem(async (tx) => (await tx.select().from(incidents).where(eq(incidents.id, incidentId)))[0]);
    expect(await comp.proposeOutageCredit(row)).toBeNull();
    expect((await ctx.admin.query(`select count(*)::int as n from compensation_runs where incident_id = $1`, [incidentId])).rows[0].n).toBe(1);
  });

  it('skips force majeure and short outages; auto-applies within the limit when the policy says so', async () => {
    const r = await routerWithCustomers('Ruiru');
    const fm = await outage(r, 6, { forceMajeure: true });
    const short = await outage(r, 1);
    expect((await ctx.admin.query(`select count(*)::int as n from compensation_runs where incident_id in ($1, $2)`, [fm, short])).rows[0].n).toBe(0);

    await ctx.http().put('/compensation/policy').set(auth(cs.token)).send({ autoApply: true }).expect(403);
    const p = await ctx.http().put('/compensation/policy').set(auth(a.ownerToken)).send({ autoApply: true, unit: 'hour', onlyOnline: false }).expect(200);
    expect(p.body).toMatchObject({ autoApply: true, unit: 'hour', minHours: 4 });
    const before = await expiry(r.idle.id);
    const id = await outage(r, 4.5);
    await applyQueued();
    const run = (await ctx.admin.query(`select status, customer_count from compensation_runs where incident_id = $1`, [id])).rows[0];
    expect(run).toEqual({ status: 'applied', customer_count: 2 });
    expect((await expiry(r.idle.id)).getTime() - before.getTime()).toBe(5 * 3_600_000);
    await ctx.http().put('/compensation/policy').set(auth(a.ownerToken)).send({ autoApply: false, unit: 'day', onlyOnline: true }).expect(200);
  });

  it('targets a manual goodwill credit, needs a second person above the limit, and is tenant-isolated', async () => {
    const r = await routerWithCustomers('Thika');
    // Small credit to one person: inside the limit, applies straight away.
    const small = await ctx
      .http()
      .post('/compensation')
      .set(auth(cs.token))
      .send({ title: 'Sorry for the slow install', filters: { include: [r.idle.id], planIds: ['00000000-0000-4000-8000-000000000000'] }, grant: { kind: 'credit', amount: 50 } })
      .expect(201);
    expect(small.body).toMatchObject({ status: 'draft', ref: expect.stringMatching(/^CMP-\d+$/) });
    const requested = await ctx.http().post(`/compensation/${small.body.id}/request`).set(auth(cs.token)).expect(201);
    expect(requested.body).toMatchObject({ status: 'approved', customerCount: 1, totalValue: 50 });
    await applyQueued();
    const credit = await ctx.admin.query(`select amount, kind from customer_credits where customer_id = $1 and kind = 'compensation'`, [r.idle.id]);
    expect(credit.rows).toEqual([{ amount: 50, kind: 'compensation' }]);

    // Big one: everyone on the router gets 30 days → above KES 5000? Raise the value with a lower limit instead.
    await ctx.http().put('/compensation/policy').set(auth(a.ownerToken)).send({ approvalAbove: 10 }).expect(200);
    const big = await ctx
      .http()
      .post('/compensation')
      .set(auth(cs.token))
      .send({ title: 'Thika goodwill', filters: { nasIds: [r.nasId] }, grant: { kind: 'time', mode: 'fixed', seconds: 2 * 86_400 } })
      .expect(201);
    const req = await ctx.http().post(`/compensation/${big.body.id}/request`).set(auth(cs.token)).expect(201);
    expect(req.body).toMatchObject({ status: 'requested', customerCount: 2, totalValue: 400 });
    // The planner can't approve their own, even with the permission (owner planned → owner can't approve).
    await ctx.http().post(`/compensation/${big.body.id}/decide`).set(auth(cs.token)).send({ approve: true }).expect(403);
    const rejected = await ctx.http().post(`/compensation/${big.body.id}/decide`).set(auth(accountant.token)).send({ approve: false, note: 'Too generous' }).expect(201);
    expect(rejected.body).toMatchObject({ status: 'rejected', decisionNote: 'Too generous' });
    expect((await ctx.admin.query(`select count(*)::int as n from compensation_grants where run_id = $1`, [big.body.id])).rows[0].n).toBe(0);
    await ctx.http().put('/compensation/policy').set(auth(a.ownerToken)).send({ approvalAbove: 5000 }).expect(200);

    // Other tenants see nothing; bad grants are refused.
    await ctx.http().get(`/compensation/${small.body.id}`).set(auth(b.ownerToken)).expect(404);
    expect((await ctx.http().get('/compensation').set(auth(b.ownerToken)).expect(200)).body.data).toEqual([]);
    await ctx.http().post('/compensation/preview').set(auth(cs.token)).send({ filters: {}, grant: { kind: 'time', mode: 'outage', unit: 'day' } }).expect(422);
    await ctx.http().post('/compensation/preview').set(auth(cs.token)).send({ filters: {}, grant: { kind: 'credit', amount: -5 } }).expect(400);
  });

  it('builds the monthly compliance pack with outages, complaints and compensation', async () => {
    const month = new Date().toISOString().slice(0, 7);
    await ctx.http().get(`/compliance/report?month=${month}`).set(auth(cs.token)).expect(403);
    await ctx.http().get('/compliance/report?month=2026-13').set(auth(accountant.token)).expect(400);
    const rep = await ctx.http().get(`/compliance/report?month=${month}`).set(auth(accountant.token)).expect(200);
    expect(rep.body.timezone).toBe('Africa/Nairobi');
    expect(rep.body.summary.outages).toBeGreaterThanOrEqual(4);
    const kas = rep.body.incidents.find((i: { title: string; compensatedCustomers: number }) => i.compensatedCustomers === 1);
    expect(kas).toMatchObject({ ref: expect.stringMatching(/^INC-\d+$/), durationMinutes: expect.any(Number), compensationValue: 100 });
    expect(rep.body.incidents.some((i: { forceMajeure: boolean }) => i.forceMajeure)).toBe(true);
    expect(rep.body.compensation.length).toBeGreaterThanOrEqual(3);
    expect(rep.body.summary.customersCompensated).toBeGreaterThanOrEqual(4);

    const csv = await ctx.http().get(`/compliance/export.csv?month=${month}&section=incidents`).set(auth(accountant.token)).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toBe(`attachment; filename="compliance-${month}-incidents.csv"`);
    expect(csv.text.split('\r\n')[0]).toMatch(/^"Ref","Title","Scope"/);
    const other = await ctx.http().get(`/compliance/report?month=${month}`).set(auth(b.ownerToken)).expect(200);
    expect(other.body.summary).toMatchObject({ outages: 0, compensationRuns: 0 });
  });
});
