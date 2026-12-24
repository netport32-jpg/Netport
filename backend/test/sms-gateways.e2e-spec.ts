import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SmsRouter } from '../src/messaging/gateways/sms-router.service';
import { MessagingService, type SmsJob } from '../src/messaging/messaging.service';
import { auth, createCustomer, createTestContext, setupTenant, stepUp, subscriberLogin, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

interface Hit {
  path: string;
  body: Record<string, unknown>;
  headers: IncomingMessage['headers'];
}

/** A provider on 127.0.0.1 that answers like Celcom/Advanta. `mode` decides success per path. */
function fakeProvider() {
  const hits: Hit[] = [];
  const mode: Record<string, 'ok' | 'fail' | 'reject'> = {};
  let n = 0;
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const path = req.url ?? '/';
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      hits.push({ path, body, headers: req.headers });
      const m = mode[path] ?? 'ok';
      if (m === 'fail') {
        res.writeHead(503).end('down');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ responses: [{ 'response-code': m === 'ok' ? 200 : 1006, messageid: `m${++n}`, echo: body.apikey }] }));
    });
  });
  return { server, hits, mode };
}

/** Generic connector in the Celcom shape, with STOP replies mapped (form fields from/text). */
const connector = (base: string, path: string) => ({
  method: 'POST',
  url: `${base}${path}`,
  bodyFormat: 'json',
  body: { apikey: '{{secret.apiKey}}', partnerID: '{{config.partnerId}}', mobile: '{{to}}', message: '{{message}}', shortcode: '{{sender}}', ref: '{{ref}}' },
  success: { paths: ['responses.0.response-code'], equals: ['200'] },
  messageIdPaths: ['responses.0.messageid'],
  inbound: { from: 'from', text: 'text' },
  dlr: { id: 'id', status: 'status', delivered: ['Success'], failed: ['Failed'] },
});

describe('BYO SMS gateways and marketing consent (e2e, §18, §7.4)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let fake: ReturnType<typeof fakeProvider>;
  let base: string;

  const drainSms = async () => {
    const messaging = ctx.app.get(MessagingService);
    const results = [];
    for (const j of ctx.queue.take('notifications', 'sms')) results.push(await messaging.processSmsJob(j.data as SmsJob).catch((e: Error) => e));
    return results;
  };
  const create = async (t: TenantFixture, name: string, path: string, extra: Record<string, unknown> = {}) => {
    await stepUp(ctx, t.ownerToken, t.ownerEmail);
    const res = await ctx
      .http()
      .post('/sms-gateways')
      .set(auth(t.ownerToken))
      .send({ name, provider: 'http', spec: connector(base, path), config: { partnerId: '42' }, secrets: { apiKey: 'top-secret-key' }, senderId: 'ACME', classes: ['transactional', 'marketing'], ...extra });
    if (res.status !== 201) console.error('create gateway', res.status, JSON.stringify(res.body));
    expect(res.status).toBe(201);
    return res.body as { id: string; isActive: boolean; verifiedAt: string | null; webhooks: { inbound: string; deliveryReports: string } };
  };

  beforeAll(async () => {
    fake = fakeProvider();
    await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(async () => {
    await ctx.close();
    await new Promise((r) => fake.server.close(r));
  });

  it('lists only presets checked against provider docs', async () => {
    const res = await ctx.http().get('/sms-gateways/presets').set(auth(a.ownerToken)).expect(200);
    const keys = (res.body as { key: string; docsUrl: string; checkedOn: string }[]).map((p) => p.key);
    expect(keys).toEqual(['africastalking', 'celcom', 'advanta', 'textsms', 'twilio', 'infobip', 'vonage', 'texin', 'talksasa', 'mobilesasa', 'smsleopard', 'mobitech', 'hostpinnacle']);
  });

  it('creates a gateway switched off, verifies it with a real test SMS, and keeps keys secret', async () => {
    const gw = await create(a, 'Primary', '/primary');
    expect(gw).toMatchObject({ isActive: false, verifiedAt: null });
    expect(JSON.stringify(gw)).not.toContain('top-secret-key');

    const early = await ctx.http().patch(`/sms-gateways/${gw.id}`).set(auth(a.ownerToken)).send({ isActive: true });
    expect(early.body.error).toBe('GATEWAY_NOT_VERIFIED');

    const test = await ctx.http().post(`/sms-gateways/${gw.id}/test`).set(auth(a.ownerToken)).send({ to: '0712000111' }).expect(201);
    expect(test.body).toMatchObject({ ok: true, activated: true, httpStatus: 200 });
    // The provider echoed the key back; the screen never shows it.
    expect(test.body.response).toContain('••••');
    expect(test.body.response).not.toContain('top-secret-key');
    const hit = fake.hits.at(-1)!;
    expect(hit.body).toMatchObject({ apikey: 'top-secret-key', partnerID: '42', mobile: '254712000111', shortcode: 'ACME' });

    // Wrong key: the test fails and says why, without switching anything on.
    const broken = await create(a, 'Broken', '/broken');
    fake.mode['/broken'] = 'reject';
    const bad = await ctx.http().post(`/sms-gateways/${broken.id}/test`).set(auth(a.ownerToken)).send({ to: '0712000111' }).expect(201);
    expect(bad.body).toMatchObject({ ok: false, activated: false, reason: 'Provider said "1006"' });
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    await ctx.http().delete(`/sms-gateways/${broken.id}`).set(auth(a.ownerToken)).expect(200);

    // Changing how it sends clears the verification and switches it off.
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    const changed = await ctx.http().put(`/sms-gateways/${gw.id}/connection`).set(auth(a.ownerToken)).send({ provider: 'http', spec: connector(base, '/primary'), config: { partnerId: '43' } }).expect(200);
    expect(changed.body).toMatchObject({ isActive: false, verifiedAt: null, secretKeys: ['apiKey'] });
    await ctx.http().post(`/sms-gateways/${gw.id}/test`).set(auth(a.ownerToken)).send({ to: '0712000111' }).expect(201);

    // Another ISP can't see or touch it.
    const other = await ctx.http().get('/sms-gateways').set(auth(b.ownerToken)).expect(200);
    expect(other.body).toEqual([]);
    const cross = await ctx.http().patch(`/sms-gateways/${gw.id}`).set(auth(b.ownerToken)).send({ name: 'Mine' });
    expect(cross.status).toBe(404);
  });

  it('needs a second factor to add or re-key a gateway, and refuses connectors missing values', async () => {
    const res = await ctx
      .http()
      .post('/sms-gateways')
      .set(auth(a.ownerToken))
      .send({ name: 'Bad', provider: 'http', spec: connector(base, '/x'), config: {}, secrets: {} });
    // Either step-up is stale or the connector is incomplete; both must refuse.
    expect(['STEP_UP_REQUIRED', 'CONNECTOR_VALUE_MISSING']).toContain(res.body.error);
    await stepUp(ctx, a.ownerToken, a.ownerEmail);
    const missing = await ctx.http().post('/sms-gateways').set(auth(a.ownerToken)).send({ name: 'Bad', provider: 'http', spec: connector(base, '/x'), config: {}, secrets: {} });
    expect(missing.body).toMatchObject({ error: 'CONNECTOR_VALUE_MISSING' });
    const preset = await ctx.http().post('/sms-gateways').set(auth(a.ownerToken)).send({ name: 'Twilio', provider: 'twilio', config: { accountSid: 'nope' }, secrets: { authToken: 'x' }, senderId: '+15550001' });
    expect(preset.body).toMatchObject({ error: 'GATEWAY_FIELD_INVALID' });
  });

  it('routes by message class, fails over without double-sending, and falls back to NetPort only when allowed', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    // OTP is not a class of the gateway: it still goes through NetPort's provider.
    await subscriberLogin(ctx, a, c.phone);

    // A second gateway, tried first, that is down.
    const flaky = await create(a, 'Flaky', '/flaky', { priority: 1 });
    await ctx.http().post(`/sms-gateways/${flaky.id}/test`).set(auth(a.ownerToken)).send({ to: '0712000111' }).expect(201);
    fake.mode['/flaky'] = 'fail';

    const messaging = ctx.app.get(MessagingService);
    await messaging.queueSms(c.phone, 'Your plan renews tomorrow', { tenantId: a.tenantId, messageClass: 'lifecycle', jobId: 'renew-1' });
    const before = fake.hits.length;
    await drainSms();
    const tried = fake.hits.slice(before).map((h) => h.path);
    expect(tried).toEqual(['/flaky', '/primary']);
    const logs = await ctx.admin.query(`select status, attempt, gateway_id is not null as byo from message_delivery_logs where message_key = 'renew-1' order by attempt`);
    expect(logs.rows).toEqual([
      { status: 'failed', attempt: 1, byo: true },
      { status: 'sent', attempt: 2, byo: true },
    ]);

    // A retried job (or a second worker) sends nothing more.
    await messaging.queueSms(c.phone, 'Your plan renews tomorrow', { tenantId: a.tenantId, messageClass: 'lifecycle', jobId: 'renew-1' });
    const again = fake.hits.length;
    await drainSms();
    expect(fake.hits.length).toBe(again);

    // Every own gateway down: NetPort's provider takes over (debiting credits) ...
    fake.mode['/primary'] = 'fail';
    const platformBefore = ctx.sms.sent.length;
    const r = await ctx.app.get(SmsRouter).send({ tenantId: a.tenantId, to: c.phone, message: 'Fallback please', messageClass: 'lifecycle', key: 'fb-1' });
    expect(r).toMatchObject({ sent: true, via: 'capture' });
    expect(ctx.sms.sent.length).toBe(platformBefore + 1);

    // ... unless the ISP turned the fallback off.
    await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ sms: { platformFallback: false } }).expect(200);
    const off = await ctx.app.get(SmsRouter).send({ tenantId: a.tenantId, to: c.phone, message: 'No fallback', messageClass: 'lifecycle', key: 'fb-2' });
    expect(off).toMatchObject({ sent: false, reason: 'delivery_failed' });
    expect(ctx.sms.sent.length).toBe(platformBefore + 1);

    await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ sms: { platformFallback: true } }).expect(200);
    fake.mode['/primary'] = 'ok';
    fake.mode['/flaky'] = 'ok';
    await ctx.http().patch(`/sms-gateways/${flaky.id}`).set(auth(a.ownerToken)).send({ isActive: false }).expect(200);
  });

  it('sends promotions only to customers who opted in, with a working STOP', async () => {
    const yes = await createCustomer(ctx, a, a.planId);
    const no = await createCustomer(ctx, a, a.planId);
    // Opt-in is off by default; staff record consent with how it was given.
    const detail = await ctx.http().get(`/customers/${yes.id}`).set(auth(a.ownerToken)).expect(200);
    expect(JSON.stringify(detail.body)).toContain('"marketingConsent":false');
    await ctx.http().put(`/customers/${yes.id}/marketing-consent`).set(auth(a.ownerToken)).send({ granted: true }).expect(400);
    await ctx.http().put(`/customers/${yes.id}/marketing-consent`).set(auth(a.ownerToken)).send({ granted: true, note: 'Agreed on the phone' }).expect(200);

    const aud = await ctx.http().get('/broadcasts/audience').query({ segment: 'all', type: 'promo', message: 'Double data this weekend!' }).set(auth(a.ownerToken)).expect(200);
    expect(aud.body.recipients).toBeGreaterThanOrEqual(1);
    expect(aud.body.excludedNoConsent).toBeGreaterThanOrEqual(1);
    expect(aud.body).toMatchObject({ optOutFooter: 'Reply STOP to opt out', paidWithCredits: false });

    await ctx.http().post('/broadcasts').set(auth(a.ownerToken)).send({ type: 'promo', title: 'Offer', body: 'Double data this weekend!', segment: 'all', channels: ['sms'] }).expect(201);
    await new Promise((r) => setTimeout(r, 50));
    const before = fake.hits.length;
    await drainSms();
    const sentTo = fake.hits.slice(before).map((h) => h.body.mobile);
    expect(sentTo).toContain(yes.phone);
    expect(sentTo).not.toContain(no.phone);
    expect(String(fake.hits.at(-1)!.body.message)).toMatch(/Reply STOP to opt out$/);

    // STOP from the customer (form post, as Africa's Talking sends it).
    const gw = (await ctx.http().get('/sms-gateways').set(auth(a.ownerToken))).body.find((g: { name: string }) => g.name === 'Primary');
    const inboundPath = new URL(gw.webhooks.inbound).pathname;
    const stop = await ctx.http().post(inboundPath).type('form').send({ from: `+${yes.phone}`, text: 'stop' }).expect(200);
    expect(stop.body).toEqual({ ok: true, action: 'opt_out' });
    const hist = await ctx.http().get(`/customers/${yes.id}/marketing-consent`).set(auth(a.ownerToken)).expect(200);
    expect(hist.body).toMatchObject({ granted: false, source: 'sms_stop' });
    expect(hist.body.history.map((h: { source: string }) => h.source)).toEqual(['staff', 'sms_stop']);
    // One confirmation, even if the provider retries the webhook.
    await ctx.http().post(inboundPath).type('form').send({ from: yes.phone, text: 'STOP' }).expect(200);
    const replies = ctx.queue.jobs.filter((j) => j.name === 'sms' && String((j.data as SmsJob).message).includes('no longer get offers'));
    expect(replies).toHaveLength(1);

    // BAL answers with the package; strangers get nothing back.
    const bal = await ctx.http().post(inboundPath).type('form').send({ from: no.phone, text: 'BAL' }).expect(200);
    expect(bal.body.action).toBe('balance');
    expect(ctx.queue.jobs.some((j) => String((j.data as SmsJob).message).includes(no.accountNumber))).toBe(true);
    const stranger = await ctx.http().post(inboundPath).type('form').send({ from: '0799999999', text: 'BAL' }).expect(200);
    expect(stranger.body.action).toBe('unknown_sender');
    await ctx.http().post('/webhooks/sms/not-a-real-token-at-all-000000/inbound').type('form').send({ from: no.phone, text: 'STOP' }).expect(404);
    await drainSms();

    // The subscriber can opt back in from the app.
    const token = await subscriberLogin(ctx, a, yes.phone);
    const me = await ctx.http().patch('/me').set(auth(token)).send({ marketingConsent: true }).expect(200);
    expect(me.body).toMatchObject({ marketingConsent: true, marketingConsentSource: 'app' });

    // Delivery reports mark the attempt.
    const lastId = (await ctx.admin.query(`select provider_message_id from message_delivery_logs where gateway_id = $1 and status = 'sent' order by created_at desc limit 1`, [gw.id])).rows[0].provider_message_id;
    await ctx.http().post(new URL(gw.webhooks.deliveryReports).pathname).send({ id: lastId, status: 'Success' }).expect(200);
    const dlr = await ctx.admin.query(`select dlr_status from message_delivery_logs where gateway_id = $1 and provider_message_id = $2`, [gw.id, lastId]);
    expect(dlr.rows[0].dlr_status).toBe('delivered');
  });

  it("accepts STOP on NetPort's shared sender only with the platform token", async () => {
    const c = await createCustomer(ctx, b, b.planId);
    await ctx.http().put(`/customers/${c.id}/marketing-consent`).set(auth(b.ownerToken)).send({ granted: true, note: 'Signed form' }).expect(200);
    await ctx.http().post('/webhooks/sms/platform/wrong-token-wrong-token-wrong-token-00').type('form').send({ from: c.phone, text: 'STOP' }).expect(404);
    const ok = await ctx.http().post('/webhooks/sms/platform/test-sms-inbound-token-test-sms-inbound-0123').type('form').send({ from: c.phone, text: 'STOP' }).expect(200);
    expect(ok.body.changed).toBe(1);
  });
});
