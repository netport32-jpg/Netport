import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, stepUp, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

/** Private notes on tickets: staff see them, and nothing that reaches a customer does. */
describe('private notes on tickets', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  let other: TenantFixture;
  let customer: { id: string; phone: string };
  let customerToken: string;
  const SECRET = 'PRIVATE-NOTE-owes-two-months';

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
    other = await setupTenant(ctx);
    customer = await createCustomer(ctx, t);
    customerToken = await subscriberLogin(ctx, t, customer.phone);
  });
  afterAll(() => ctx.close());

  type Entry = { id: string; body: string | null; internal?: boolean; type: string; actorName: string | null };
  const open = async () => {
    const categoryId = (await ctx.admin.query<{ id: string }>(`select id from ticket_categories where tenant_id = $1 and slug = 'outage'`, [t.tenantId])).rows[0].id;
    const res = await ctx.http().post('/tickets').set(auth(customerToken)).send({ categoryId, description: 'Net iko down', templateData: { area: 'Kasarani', startedAt: 'Just now', affectsOthers: 'No' } });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const comment = (token: string, id: string, body: object) => ctx.http().post(`/tickets/${id}/comments`).set(auth(token)).send(body);
  const read = async (token: string, id: string) => (await ctx.http().get(`/tickets/${id}`).set(auth(token)).expect(200)).body as { events: Entry[]; updatedAt: string; needsStaffAt?: string | null };
  const row = async (id: string) => (await ctx.admin.query<Record<string, unknown>>('select * from tickets where id = $1', [id])).rows[0];
  /** Everything queued or stored for delivery: SMS, email, push, in-app and webhooks. */
  const outgoing = async () => {
    const stored = await Promise.all(
      ['notifications', 'webhook_deliveries', 'ticket_events'].map(async (table) => JSON.stringify((await ctx.admin.query(`select to_jsonb(x) j from ${table} x`)).rows)),
    );
    return stored.join() + JSON.stringify(ctx.queue.jobs.map((j) => j.data)) + JSON.stringify(ctx.sms.sent);
  };

  it('staff see the note marked as private, in its place in the thread; the customer sees nothing of it', async () => {
    const id = await open();
    await comment(t.ownerToken, id, { body: 'Hello, we are checking' }).expect(201);
    const note = await comment(t.ownerToken, id, { body: SECRET, internal: true }).expect(201);
    expect(note.body).toMatchObject({ body: SECRET, internal: true, actorName: 'Owner Person' });
    await comment(t.ownerToken, id, { body: 'It should be better now' }).expect(201);

    const staff = (await read(t.ownerToken, id)).events.filter((e) => e.type === 'comment');
    expect(staff.map((e) => [e.body, !!e.internal])).toEqual([
      ['Hello, we are checking', false],
      [SECRET, true],
      ['It should be better now', false],
    ]);
    const mine = await ctx.http().get(`/tickets/${id}`).set(auth(customerToken)).expect(200);
    expect(mine.text).not.toContain(SECRET);
    expect(mine.text).not.toContain('internal');
    expect(mine.body.events.map((e: Entry) => e.body)).toEqual(expect.arrayContaining(['Hello, we are checking', 'It should be better now']));
    for (const path of ['/me/tickets', '/me/notifications', '/notifications', '/me']) {
      expect((await ctx.http().get(path).set(auth(customerToken))).text).not.toContain(SECRET);
    }
  });

  it('does not count as a reply, and changes nothing the customer could notice', async () => {
    const id = await open();
    const before = await row(id);
    expect(before.needs_staff_at).not.toBeNull();
    const seen = await read(customerToken, id);
    await comment(t.ownerToken, id, { body: SECRET, internal: true }).expect(201);
    expect(await row(id)).toEqual(before);
    expect(await read(customerToken, id)).toEqual(seen);
    // A reply does count.
    await comment(t.ownerToken, id, { body: 'On our way' }).expect(201);
    expect((await row(id)).needs_staff_at).toBeNull();
  });

  it('sends nothing: no SMS, email, push, in-app message or webhook, now or when the ticket is resolved', async () => {
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    const catalog = (await ctx.http().get('/developers/catalog').set(auth(t.ownerToken)).expect(200)).body as { events: { id: string }[] };
    await ctx.http().post('/developers/webhooks').set(auth(t.ownerToken)).send({ url: 'https://hooks.example.com/netport', events: catalog.events.map((e) => e.id) }).expect(201);
    const key = await ctx.http().post('/developers/keys').set(auth(t.ownerToken)).send({ name: 'Reader', scopes: ['tickets:read'] }).expect(201);

    const id = await open();
    const counts = async () => (await ctx.admin.query<{ n: number }>('select ((select count(*) from notifications) + (select count(*) from webhook_deliveries))::int n')).rows[0].n + ctx.queue.jobs.length + ctx.sms.sent.length;
    const before = await counts();
    await comment(t.ownerToken, id, { body: SECRET, internal: true }).expect(201);
    expect(await counts()).toBe(before);

    await ctx.http().patch(`/tickets/${id}`).set(auth(t.ownerToken)).send({ status: 'resolved' }).expect(200);
    expect(await counts()).toBeGreaterThan(before);
    expect(await outgoing()).not.toContain(SECRET);

    const api = await ctx.http().get('/v1/tickets').set({ Authorization: `Bearer ${key.body.key ?? key.body.secret ?? key.body.token}` });
    expect(api.status).toBe(200);
    expect(api.text).toContain(id);
    expect(api.text).not.toContain(SECRET);
  });

  it('only staff who may answer tickets can write one, and never for another ISP', async () => {
    const id = await open();
    expect((await comment(customerToken, id, { body: 'let me in', internal: true })).status).toBe(403);
    const marketing = await inviteStaff(ctx, t, 'marketing');
    expect((await comment(marketing.token, id, { body: 'x', internal: true })).status).toBe(403);
    expect((await comment(other.ownerToken, id, { body: 'x', internal: true })).status).toBe(404);
    expect((await comment(t.ownerToken, id, { body: '   ', internal: true })).status).toBe(400);
    expect((await ctx.admin.query('select 1 from ticket_notes where ticket_id = $1', [id])).rows).toHaveLength(0);
  });

  it('what staff wrote before stays visible to the customer', async () => {
    const id = await open();
    await comment(t.ownerToken, id, { body: 'An ordinary comment', internal: false }).expect(201);
    expect((await read(customerToken, id)).events.some((e) => e.body === 'An ordinary comment')).toBe(true);
  });
});
