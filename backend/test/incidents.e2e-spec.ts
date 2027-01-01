import { BillingCycleProcessor } from '../src/billing/billing-cycle.processor';
import { CorrelatorService } from '../src/incidents/correlator.service';
import { HubClient } from '../src/network/hub.client';
import type { SmsJob } from '../src/messaging/messaging.service';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** MASTER_PLAN §8.2: heartbeats → incidents, paging, banners, ticket de-duplication, paused suspensions. */
describe('Incident engine (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let tech: { id: string; token: string; email: string };
  let cs: { id: string; token: string; email: string };
  let correlator: CorrelatorService;

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    correlator = ctx.app.get(CorrelatorService);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    tech = await inviteStaff(ctx, a, 'tech_support');
    cs = await inviteStaff(ctx, a, 'customer_service');
    await ctx.admin.query(`update staff_users set phone = '254711000222' where id = $1`, [tech.id]);
  });
  afterAll(() => ctx.close());

  /** An adopted router at a site with one PPPoE customer on it. */
  async function siteWithRouter(t: TenantFixture, name: string) {
    const site = await ctx.http().post('/network/sites').set(auth(t.ownerToken)).send({ name, kind: 'tower' }).expect(201);
    const router = await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: `${name} core`, role: 'pppoe', mode: 'radius' }).expect(201);
    const nasId = router.body.router.id as string;
    await ctx.admin.query(`update nas_devices set site_id = $2, onboarding = 'adopted', last_heartbeat_at = now() where id = $1`, [nasId, site.body.id]);
    const c = await createCustomer(ctx, t, t.planId);
    await ctx.http().post(`/customers/${c.id}/credit`).set(auth(t.ownerToken)).send({ amount: t.planPrice, note: 'cash' }).expect(201);
    await ctx
      .http()
      .post('/network/service-accounts')
      .set(auth(t.ownerToken))
      .send({ customerId: c.id, nasId, type: 'pppoe', username: `u${Date.now()}${Math.floor(Math.random() * 1e4)}`, password: 'Initial-pw1' })
      .expect(201);
    return { siteId: site.body.id as string, nasId, customer: c };
  }
  const incidentOf = async (nasId: string) =>
    (await ctx.admin.query(`select * from incidents where $1 = any(nas_ids) order by created_at desc limit 1`, [nasId])).rows[0] as Record<string, unknown> | undefined;
  const age = (nasId: string, seconds: number) => ctx.admin.query(`update nas_devices set last_heartbeat_at = now() - make_interval(secs => $2) where id = $1`, [nasId, seconds]);

  it('opens, confirms, pages, tells customers, links tickets, pauses suspensions, then resolves itself', async () => {
    const x = await siteWithRouter(a, 'Kasarani');
    const bystander = await createCustomer(ctx, a, a.planId);
    await ctx.http().post(`/customers/${bystander.id}/credit`).set(auth(a.ownerToken)).send({ amount: a.planPrice, note: 'cash' }).expect(201);
    await ctx.http().put(`/incidents/on-call/sites/${x.siteId}`).set(auth(tech.token)).send({ staffId: tech.id }).expect(200);
    const subToken = await subscriberLogin(ctx, a, x.customer.phone);

    // Healthy router: nothing happens.
    await correlator.tick();
    expect(await incidentOf(x.nasId)).toBeUndefined();

    // Router goes silent (two missed heartbeats): suspected, staff-only.
    await age(x.nasId, 200);
    await correlator.tick();
    let inc = (await incidentOf(x.nasId))!;
    expect(inc).toMatchObject({ status: 'suspected', scope: 'site', affected_count: 1, title: 'Kasarani: Kasarani core not reporting' });
    expect((await ctx.http().get('/me/incidents').set(auth(subToken)).expect(200)).body).toEqual([]);

    // A second tick changes nothing (idempotent), and the customer's new ticket joins the incident.
    await correlator.tick();
    expect((await ctx.admin.query(`select count(*)::int as n from incidents where $1 = any(nas_ids)`, [x.nasId])).rows[0].n).toBe(1);
    const cats = await ctx.http().get('/tickets/categories').set(auth(a.ownerToken)).expect(200);
    const categoryId = ((cats.body.data ?? cats.body) as { id: string; slug: string }[]).find((c) => c.slug === 'outage')!.id;
    const ticket = await ctx.http().post('/tickets').set(auth(subToken)).send({ categoryId, description: 'Net iko down', templateData: { area: 'Kasarani', startedAt: 'Just now', affectsOthers: 'Yes' } });
    if (ticket.status !== 201) console.error('ticket', JSON.stringify(ticket.body));
    expect(ticket.status).toBe(201);
    expect(ticket.body.incidentId).toBe(inc.id);

    // Still down after the confirmation window: confirmed → page + in-app notice + banner.
    await ctx.admin.query(`update incidents set started_at = now() - interval '5 minutes' where id = $1`, [inc.id]);
    await correlator.tick();
    inc = (await incidentOf(x.nasId))!;
    expect(inc.status).toBe('confirmed');
    expect(inc.paged_at).not.toBeNull();
    const page = ctx.queue.jobs.find((j) => j.name === 'sms' && (j.data as SmsJob).to === '254711000222');
    expect(String((page!.data as SmsJob).message)).toMatch(/^INC-\d+ MAJOR: Kasarani: Kasarani core not reporting \(Kasarani\) since \d\d:\d\d\. 1 customers affected\./);
    const banner = await ctx.http().get('/me/incidents').set(auth(subToken)).expect(200);
    expect(banner.body).toHaveLength(1);
    expect(banner.body[0].message).toMatch(/^We know about a problem affecting internet in Kasarani since/);
    expect(JSON.stringify(banner.body)).not.toContain('core not reporting');
    const notes = await ctx.admin.query(`select title from notifications where customer_id = $1 and type = 'outage'`, [x.customer.id]);
    expect(notes.rows).toEqual([{ title: 'Service interruption' }]);
    // Captive portal on that router shows it too.
    const portal = await ctx.http().get(`/portal/${x.nasId}/config`).expect(200);
    expect(portal.body.notice?.message).toMatch(/Kasarani/);

    // Lapsed during the outage: not cut off; someone not affected is.
    await ctx.admin.query(`update subscriptions set expires_at = now() - interval '3 days' where customer_id in ($1, $2)`, [x.customer.id, bystander.id]);
    // Fixed times of day: monthly packages are never cut off between 21:00 and 07:00 Nairobi, whenever this test runs.
    const cycleAt = async (utcHour: number) => {
      const now = new Date();
      now.setUTCHours(utcHour, 0, 0, 0);
      await ctx.app.get(BillingCycleProcessor).runTenant(a.tenantId, now);
      const subs = await ctx.admin.query(`select customer_id, status from subscriptions where customer_id in ($1, $2)`, [x.customer.id, bystander.id]);
      return Object.fromEntries(subs.rows.map((r: { customer_id: string; status: string }) => [r.customer_id, r.status])) as Record<string, string>;
    };
    expect((await cycleAt(19))[bystander.id]).toBe('active'); // 22:00 in Nairobi
    const status = await cycleAt(9); // noon
    expect(status[x.customer.id]).toBe('active');
    expect(status[bystander.id]).toBe('expired');

    // Router back: resolved only after it stays healthy, then tickets close and customers hear it's fixed.
    await age(x.nasId, 0);
    await correlator.tick();
    expect((await incidentOf(x.nasId))!.status).toBe('confirmed');
    await ctx.admin.query(`update incidents set clear_since = now() - interval '2 minutes' where id = $1`, [inc.id]);
    await correlator.tick();
    inc = (await incidentOf(x.nasId))!;
    expect(inc).toMatchObject({ status: 'resolved', resolved_by: 'system' });
    const t = await ctx.admin.query(`select status from tickets where id = $1`, [ticket.body.id]);
    expect(t.rows[0].status).toBe('resolved');
    const restored = await ctx.admin.query(`select title from notifications where customer_id = $1 and type = 'outage' order by created_at`, [x.customer.id]);
    expect(restored.rows.map((r: { title: string }) => r.title)).toEqual(['Service interruption', 'Service restored']);
    expect((await ctx.http().get('/me/incidents').set(auth(subToken)).expect(200)).body).toEqual([]);

    // Flapping: down again within 15 minutes reopens the same incident instead of a new one.
    await age(x.nasId, 200);
    await correlator.tick();
    const again = (await incidentOf(x.nasId))!;
    expect(again.id).toBe(inc.id);
    expect(again.status).toBe('confirmed');
    const events = await ctx.http().get(`/incidents/${String(inc.id)}`).set(auth(cs.token)).expect(200);
    expect(events.body.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['detected', 'confirmed', 'paged', 'notified', 'resolved', 'reopened']));
    await ctx.http().patch(`/incidents/${String(inc.id)}`).set(auth(tech.token)).send({ status: 'resolved' }).expect(200);
  });

  it('lets technicians declare and run an incident; customer service can only watch', async () => {
    const y = await siteWithRouter(a, 'Roysambu');
    const declared = await ctx
      .http()
      .post('/incidents')
      .set(auth(tech.token))
      .send({ title: 'Fibre cut on Thika Road', siteId: y.siteId })
      .expect(201);
    expect(declared.body).toMatchObject({ status: 'confirmed', affectedCount: 1, scope: 'site', signal: 'manual' });

    await ctx.http().patch(`/incidents/${declared.body.id}`).set(auth(cs.token)).send({ status: 'mitigating' }).expect(403);
    const eta = new Date(Date.now() + 2 * 3600_000).toISOString();
    const upd = await ctx
      .http()
      .patch(`/incidents/${declared.body.id}`)
      .set(auth(tech.token))
      .send({ status: 'mitigating', eta, publicMessage: 'A fibre cable was cut near Roysambu. The crew is splicing it now.' })
      .expect(200);
    expect(upd.body).toMatchObject({ status: 'mitigating', eta });
    const back = await ctx.http().patch(`/incidents/${declared.body.id}`).set(auth(tech.token)).send({ status: 'suspected' });
    expect(back.body.error).toBe('INVALID_TRANSITION');

    const est = await ctx.http().get(`/incidents/${declared.body.id}/notify-estimate`).set(auth(tech.token)).expect(200);
    expect(est.body).toMatchObject({ recipients: 1, segmentsPerMessage: 1, update: true });
    // They were told in the app when it was declared: this is the update with the time.
    expect(est.body.message).toMatch(/^A fibre cable was cut near Roysambu\. The crew is splicing it now\. We now expect it fixed by \d\d:\d\d/);
    const sent = await ctx.http().post(`/incidents/${declared.body.id}/notify`).set(auth(tech.token)).send({ inApp: true, sms: true }).expect(201);
    expect(sent.body).toEqual({ recipients: 1, sent: 1 });
    // Sending the same update twice tells nobody twice.
    const twice = await ctx.http().post(`/incidents/${declared.body.id}/notify`).set(auth(tech.token)).send({ inApp: true, sms: true }).expect(201);
    expect(twice.body).toEqual({ recipients: 1, sent: 0 });
    expect(ctx.queue.jobs.filter((j) => j.name === 'sms' && (j.data as SmsJob).to === y.customer.phone && String((j.data as SmsJob).message).includes('fibre cable'))).toHaveLength(1);

    const list = await ctx.http().get('/incidents').set(auth(cs.token)).expect(200);
    expect(list.body.data.map((i: { id: string }) => i.id)).toContain(declared.body.id);
    const affected = await ctx.http().get(`/incidents/${declared.body.id}/affected`).set(auth(cs.token)).expect(200);
    expect(affected.body.data[0]).toMatchObject({ id: y.customer.id, accountNumber: y.customer.accountNumber });

    // Root cause can still be written after resolving; nothing else can change.
    await ctx.http().patch(`/incidents/${declared.body.id}`).set(auth(tech.token)).send({ status: 'resolved' }).expect(200);
    await ctx.http().patch(`/incidents/${declared.body.id}`).set(auth(tech.token)).send({ rootCause: 'Road works', forceMajeure: true }).expect(200);
    const late = await ctx.http().patch(`/incidents/${declared.body.id}`).set(auth(tech.token)).send({ title: 'Changed' });
    expect(late.body.error).toBe('INCIDENT_RESOLVED');

    // Another ISP sees none of it.
    await ctx.http().get(`/incidents/${declared.body.id}`).set(auth(b.ownerToken)).expect(404);
    expect((await ctx.http().get('/incidents?status=all').set(auth(b.ownerToken)).expect(200)).body.data).toEqual([]);
  });

  it('flags a failed uplink as staff-only, and a burst of dropped sessions behind a live router', async () => {
    const z = await siteWithRouter(a, 'Githurai');
    await ctx.admin.query(
      `insert into router_heartbeats (tenant_id, nas_id, received_at, wan) values ($1, $2, now(), '[{"name":"ether1-safaricom","up":false},{"name":"lte1","up":true}]')`,
      [a.tenantId, z.nasId],
    );
    await correlator.tick();
    const wan = (await ctx.admin.query(`select * from incidents where signal = 'wan_down' and $1 = any(nas_ids)`, [z.nasId])).rows[0];
    expect(wan).toMatchObject({ scope: 'uplink', customer_impact: false, affected_count: 0, title: 'Githurai core: uplink ether1-safaricom down (running on backup link)' });

    // 12 customers online for an hour, then all drop with Lost-Carrier.
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await createCustomer(ctx, a, a.planId)).id);
    for (const [i, id] of ids.entries()) {
      await ctx.admin.query(
        `insert into radius_sessions (tenant_id, nas_id, customer_id, acct_session_id, username, started_at, updated_at, stopped_at, terminate_cause)
         values ($1, $2, $3, $4, $5, now() - interval '1 hour', now() - interval '1 minute', now() - interval '1 minute', 'Lost-Carrier')`,
        [a.tenantId, z.nasId, id, `s-${i}-${Date.now()}`, `user${i}`],
      );
    }
    await correlator.tick();
    const drop = (await ctx.admin.query(`select * from incidents where signal = 'session_drop' and $1 = any(nas_ids)`, [z.nasId])).rows[0];
    expect(drop).toMatchObject({ scope: 'node', status: 'suspected', affected_count: 12 });

    // They reconnect: it clears.
    for (const [i, id] of ids.entries()) {
      await ctx.admin.query(`insert into radius_sessions (tenant_id, nas_id, customer_id, acct_session_id, username) values ($1, $2, $3, $4, $5)`, [a.tenantId, z.nasId, id, `r-${i}-${Date.now()}`, `user${i}`]);
    }
    await correlator.tick();
    await ctx.admin.query(`update incidents set clear_since = now() - interval '2 minutes' where id = $1`, [drop.id]);
    await correlator.tick();
    expect((await ctx.admin.query(`select status from incidents where id = $1`, [drop.id])).rows[0].status).toBe('resolved');
  });

  it('respects the tenant switches', async () => {
    const w = await siteWithRouter(a, 'Zimmerman');
    await ctx.http().put('/incidents/settings').set(auth(a.ownerToken)).send({ autoDetect: false }).expect(200);
    await age(w.nasId, 300);
    await correlator.tick();
    expect(await incidentOf(w.nasId)).toBeUndefined();
    const prefs = await ctx.http().put('/incidents/settings').set(auth(a.ownerToken)).send({ autoDetect: true, notifySms: true }).expect(200);
    expect(prefs.body).toMatchObject({ autoDetect: true, notifySms: true, pageOnCall: true });
    await ctx.http().put('/incidents/settings').set(auth(tech.token)).send({ notifySms: false }).expect(403);
  });
});
