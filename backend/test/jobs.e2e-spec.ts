import sharp from 'sharp';
import { HubClient } from '../src/network/hub.client';
import { QUEUES } from '../src/queues/queue.service';
import type { SmsJob } from '../src/messaging/messaging.service';
import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

const picture = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } }).png().toBuffer();

/** MASTER_PLAN §8.3: technician jobs, "on the way", GPS check-in, customer sign-off, outage tasks. */
describe('Technician jobs (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let tech: { id: string; token: string; email: string };
  let otherTech: { id: string; token: string; email: string };
  let cs: { id: string; token: string; email: string };

  beforeAll(async () => {
    ctx = await createTestContext();
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    tech = await inviteStaff(ctx, a, 'tech_support');
    otherTech = await inviteStaff(ctx, a, 'tech_support');
    cs = await inviteStaff(ctx, a, 'customer_service');
    await ctx.admin.query(`update staff_users set full_name = 'Peter Mwangi', phone = '254711000333' where id = $1`, [tech.id]);
  });
  afterAll(() => ctx.close());

  const sms = (to: string) => ctx.queue.jobs.filter((j) => j.queue === QUEUES.notifications && j.name === 'sms' && (j.data as SmsJob).to === to).map((j) => String((j.data as SmsJob).message));

  it('runs an install from plan to the customer’s sign-off code', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const sub = await subscriberLogin(ctx, a, c.phone);
    await ctx.http().post('/jobs').set(auth(cs.token)).send({ type: 'install', customerId: c.id, title: 'New install' }).expect(403);

    const created = await ctx
      .http()
      .post('/jobs')
      .set(auth(a.ownerToken))
      .send({ type: 'install', customerId: c.id, title: 'Install at Roysambu', assigneeId: tech.id, address: 'Roysambu, Lumumba Dr', priority: 'high' })
      .expect(201);
    const job = created.body;
    expect(job).toMatchObject({ ref: expect.stringMatching(/^JOB-\d+$/), status: 'scheduled', priority: 'high', needsSignOff: true, assignee: { id: tech.id } });
    expect(job.checklist.length).toBeGreaterThan(3);
    expect(sms('254711000333')[0]).toMatch(new RegExp(`^${job.ref} Installation: Install at Roysambu at Roysambu, Lumumba Dr\\. http`));
    expect(ctx.queue.jobs.some((j) => j.name === 'email' && j.data.to === tech.email && String(j.data.subject).startsWith(`${job.ref} assigned to you`))).toBe(true);

    // Front-line staff see it; the technician sees it under "mine"; another technician can't work it.
    expect((await ctx.http().get('/jobs').set(auth(cs.token)).expect(200)).body.data.map((j: { id: string }) => j.id)).toContain(job.id);
    const mine = await ctx.http().get('/jobs?mine=true').set(auth(tech.token)).expect(200);
    expect(mine.body.data).toEqual([expect.objectContaining({ id: job.id, assigneeName: 'Peter Mwangi', checklistDone: 0 })]);
    await ctx.http().post(`/jobs/${job.id}/status`).set(auth(otherTech.token)).send({ status: 'en_route' }).expect(403);

    // On the way: the customer is told, with a first name only.
    await ctx.http().post(`/jobs/${job.id}/status`).set(auth(tech.token)).send({ status: 'en_route' }).expect(201);
    const note = await ctx.admin.query(`select title, body from notifications where customer_id = $1 and title = 'Technician on the way'`, [c.id]);
    expect(note.rows[0].body).toMatch(new RegExp(`^Peter from .+ is on the way for your installation \\(${job.ref}\\)\\.$`));
    expect(sms(c.phone).some((m) => m.startsWith('Peter from'))).toBe(true);
    const app = await ctx.http().get('/me/jobs').set(auth(sub)).expect(200);
    expect(app.body[0]).toMatchObject({ ref: job.ref, status: 'en_route', technician: 'Peter', canConfirm: false });
    expect(JSON.stringify(app.body)).not.toContain('Mwangi');

    // Can't finish before arriving; arriving records where.
    await ctx.http().post(`/jobs/${job.id}/complete`).set(auth(tech.token)).send({}).expect(409);
    const onSite = await ctx.http().post(`/jobs/${job.id}/status`).set(auth(tech.token)).send({ status: 'on_site', at: { lat: -1.2185, lng: 36.8869, accuracyM: 12 } }).expect(201);
    expect(onSite.body.checkIn).toMatchObject({ lat: -1.2185, lng: 36.8869, accuracyM: 12 });
    const item = onSite.body.checklist[0].id as string;
    const ticked = await ctx.http().put(`/jobs/${job.id}/checklist/${item}`).set(auth(tech.token)).send({ done: true }).expect(200);
    expect(ticked.body.checklist[0]).toMatchObject({ done: true, doneAt: expect.any(String) });
    await ctx.http().put(`/jobs/${job.id}/materials`).set(auth(tech.token)).send({ materials: [{ item: 'Cat6 cable', qty: 25, unit: 'm' }, { item: 'LHG 5', qty: 1 }] }).expect(200);

    // Photos: real images only, private to staff who can see the job.
    const up = await ctx.http().post(`/jobs/${job.id}/photos`).set(auth(tech.token)).field('caption', 'Mount').attach('file', await picture(), { filename: 'm.png', contentType: 'image/png' }).expect(201);
    expect(up.body.photos).toEqual([expect.objectContaining({ index: 0, caption: 'Mount' })]);
    await ctx.http().post(`/jobs/${job.id}/photos`).set(auth(tech.token)).attach('file', Buffer.from('<svg onload=alert(1)>'), { filename: 'x.png', contentType: 'image/png' }).expect(400);
    const img = await ctx.http().get(`/jobs/${job.id}/photos/0`).set(auth(tech.token)).expect(200);
    // Stored as a freshly drawn JPEG, never the bytes that were sent.
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect((img.body as Buffer).subarray(0, 3).toString('hex')).toBe('ffd8ff');
    await ctx.http().get(`/jobs/${job.id}/photos/0`).set(auth(b.ownerToken)).expect(404);

    // Sign-off: no code → refused; wrong code counts; the right one closes it.
    await ctx.http().post(`/jobs/${job.id}/complete`).set(auth(tech.token)).send({}).expect(422);
    await ctx.http().post(`/jobs/${job.id}/confirm-code`).set(auth(tech.token)).expect(201);
    await ctx.http().post(`/jobs/${job.id}/confirm-code`).set(auth(tech.token)).expect(409); // resend wait
    const text = sms(c.phone).find((m) => m.includes('give them this code'))!;
    const code = /code: (\d{6})/.exec(text)![1];
    const wrong = code === '000000' ? '111111' : '000000';
    const bad = await ctx.http().post(`/jobs/${job.id}/complete`).set(auth(tech.token)).send({ code: wrong }).expect(422);
    expect(bad.body.message).toMatch(/4 tries left/);
    const done = await ctx.http().post(`/jobs/${job.id}/complete`).set(auth(tech.token)).send({ code, notes: 'Signal -58 dBm, 48 Mbps' }).expect(201);
    expect(done.body).toMatchObject({ status: 'done', confirmedVia: 'code', completionNotes: 'Signal -58 dBm, 48 Mbps', materials: [{ item: 'Cat6 cable', qty: 25, unit: 'm' }, { item: 'LHG 5', qty: 1 }] });
    expect(done.body.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['created', 'assigned', 'status', 'check_in', 'checklist', 'materials', 'photo', 'code_sent', 'confirmed']));
    await ctx.http().post(`/jobs/${job.id}/status`).set(auth(tech.token)).send({ status: 'en_route' }).expect(409);

    // Other tenants can't see it at all.
    await ctx.http().get(`/jobs/${job.id}`).set(auth(b.ownerToken)).expect(404);
  });

  it('lets the customer confirm in the app, or a manager close with a reason', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const sub = await subscriberLogin(ctx, a, c.phone);
    const j = (await ctx.http().post('/jobs').set(auth(a.ownerToken)).send({ type: 'repair', customerId: c.id, title: 'No signal', assigneeId: tech.id }).expect(201)).body;
    await ctx.http().post(`/me/jobs/${j.id}/confirm`).set(auth(sub)).expect(409);
    await ctx.http().post(`/jobs/${j.id}/status`).set(auth(tech.token)).send({ status: 'on_site' }).expect(201);
    expect((await ctx.http().get('/me/jobs').set(auth(sub)).expect(200)).body[0].canConfirm).toBe(true);
    await ctx.http().post(`/me/jobs/${j.id}/confirm`).set(auth(sub)).expect(201);
    const done = await ctx.http().post(`/jobs/${j.id}/complete`).set(auth(tech.token)).send({}).expect(201);
    expect(done.body).toMatchObject({ status: 'done', confirmedVia: 'app' });

    const k = (await ctx.http().post('/jobs').set(auth(a.ownerToken)).send({ type: 'repair', customerId: c.id, title: 'Router swap', assigneeId: tech.id }).expect(201)).body;
    await ctx.http().post(`/jobs/${k.id}/status`).set(auth(tech.token)).send({ status: 'on_site' }).expect(201);
    await ctx.http().post(`/jobs/${k.id}/complete`).set(auth(tech.token)).send({ skipSignOffReason: 'Customer not home' }).expect(422);
    const closed = await ctx.http().post(`/jobs/${k.id}/complete`).set(auth(a.ownerToken)).send({ skipSignOffReason: 'Customer not home, spouse present' }).expect(201);
    expect(closed.body.status).toBe('done');
    expect(closed.body.customerConfirmedAt).toBeNull();
    await ctx.http().post(`/jobs/${k.id}/status`).set(auth(tech.token)).send({ status: 'cancelled' }).expect(403);
  });

  it('creates one outage task for the on-call technician when an outage is confirmed', async () => {
    const site = await ctx.http().post('/network/sites').set(auth(a.ownerToken)).send({ name: 'Githurai', kind: 'tower' }).expect(201);
    const router = await ctx.http().post('/network/routers').set(auth(a.ownerToken)).send({ name: 'Githurai core', role: 'pppoe', mode: 'radius' }).expect(201);
    await ctx.admin.query(`update nas_devices set site_id = $2 where id = $1`, [router.body.router.id, site.body.id]);
    await ctx.http().put(`/incidents/on-call/sites/${site.body.id}`).set(auth(a.ownerToken)).send({ staffId: tech.id }).expect(200);
    const inc = await ctx.http().post('/incidents').set(auth(a.ownerToken)).send({ title: 'Mast down', siteId: site.body.id }).expect(201);
    await ctx.http().patch(`/incidents/${inc.body.id}`).set(auth(a.ownerToken)).send({ status: 'confirmed' }).expect(200);
    await ctx.http().patch(`/incidents/${inc.body.id}`).set(auth(a.ownerToken)).send({ status: 'mitigating' }).expect(200);

    const tasks = (await ctx.admin.query(`select id, status, assignee_id, priority, title from jobs where incident_id = $1`, [inc.body.id])).rows;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: 'scheduled', assignee_id: tech.id, title: expect.stringMatching(/^INC-\d+: Mast down$/) });
    const list = await ctx.http().get('/jobs?mine=true').set(auth(tech.token)).expect(200);
    expect(list.body.data.some((j: { id: string; type: string }) => j.id === tasks[0].id && j.type === 'incident')).toBe(true);

    await ctx.http().patch(`/incidents/${inc.body.id}`).set(auth(a.ownerToken)).send({ status: 'resolved' }).expect(200);
    const d = await ctx.http().get(`/jobs/${tasks[0].id}`).set(auth(tech.token)).expect(200);
    expect(d.body.needsSignOff).toBe(false);
    expect(d.body.events[0].body).toMatch(/resolved: routers are reporting again/);
  });
});
