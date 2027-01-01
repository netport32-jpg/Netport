import { createHash } from 'node:crypto';
import { hashToken } from '../src/common/crypto';
import { HubClient } from '../src/network/hub.client';
import { auth, createCustomer, createTestContext, nextPhone, receipt, setupTenant, stkCallback, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };
const rad = (attrs: Record<string, string | number>) =>
  Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { type: typeof v === 'number' ? 'integer' : 'string', value: [v] }]));

let macSeq = 0;
/** Distinct, valid MACs per test run. */
const nextMac = () => {
  const n = (Date.now() % 0xffffff) * 256 + (++macSeq % 256);
  return ['02', ...Array.from({ length: 5 }, (_, i) => ((n / 256 ** (4 - i)) & 255).toString(16).padStart(2, '0'))].join(':').toUpperCase();
};

describe('Hotspot captive portal (S4: purchase → auto-login, devices, themes)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let disconnect: jest.SpyInstance;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    disconnect = jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    jest.spyOn(ctx.app.get(HubClient), 'coa').mockResolvedValue({ acked: true });
  });
  afterAll(async () => ctx?.close());

  async function hotspotSetup(t: TenantFixture, opts: { deviceLimit?: number; antiTethering?: boolean } = {}) {
    const router = await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: uniq('Cafe '), role: 'hotspot', mode: 'radius' }).expect(201);
    const plan = await ctx
      .http()
      .post('/plans')
      .set(auth(t.ownerToken))
      .send({ name: uniq('1 Hour '), kind: 'hotspot', speedMbps: 5, price: 20, validity: { unit: 'hours', value: 1 }, deviceLimit: opts.deviceLimit ?? 1, antiTethering: opts.antiTethering ?? false })
      .expect(201);
    return { nasId: router.body.router.id as string, nasIp: router.body.router.tunnelIp as string, planId: plan.body.id as string };
  }

  const authorize = async (attrs: Record<string, string | number>) => {
    const res = await ctx.http().post('/radius/authorize').set(HUB).send(rad(attrs)).expect(200);
    return Object.fromEntries(Object.entries(res.body as Record<string, { value: unknown }>).map(([k, v]) => [k, v.value])) as Record<string, any>;
  };
  const paid = (t: TenantFixture, phone: string) => {
    const push = ctx.daraja.pushes.at(-1)!;
    return ctx.http().post(`/webhooks/lnm/stk/${t.webhookToken}`).send(stkCallback(push.checkoutRequestId, { amount: push.amount, receipt: receipt(), phone })).expect(200);
  };

  /** Phone buys on the portal from `mac` and pays: the device ends up bound. */
  async function buy(t: TenantFixture, hs: { nasId: string; planId: string }, phone: string, mac: string) {
    const res = await ctx.http().post(`/portal/${hs.nasId}/purchase`).send({ phone, planId: hs.planId, mac, ip: '10.5.50.10', idempotencyKey: uniq('pl-') }).expect(201);
    await paid(t, phone);
    const s = await ctx.http().post('/portal/session/status').send({ token: res.body.token }).expect(200);
    return { token: res.body.token as string, status: s.body };
  }

  it('a payment recorded twice still lets the customer online, and only that customer', async () => {
    const hs = await hotspotSetup(a);
    const [phone, other] = [nextPhone(), nextPhone()];
    await buy(a, hs, phone, nextMac());
    await buy(a, hs, other, nextMac());
    const start = async (p: string) =>
      (await ctx.http().post(`/portal/${hs.nasId}/purchase`).send({ phone: p, planId: hs.planId, mac: nextMac(), ip: '10.5.50.11', idempotencyKey: uniq('pl-') }).expect(201)).body.token as string;
    const repeatOf = async (token: string, creditedPhone: string) => {
      await ctx.admin.query(
        `update payments set status = 'duplicate', duplicate_of_id = (select id from payments where phone = $2 and status = 'success' limit 1)
         where id = (select payment_id from portal_sessions where token_hash = $1)`,
        [hashToken(token), creditedPhone],
      );
      return (await ctx.http().post('/portal/session/status').send({ token }).expect(200)).body.status as string;
    };
    expect(await repeatOf(await start(phone), phone)).toBe('paid');
    expect(await repeatOf(await start(phone), other)).toBe('awaiting_payment');
  });

  it('config: branding, theme and only portal-visible hotspot packages; no personal data', async () => {
    const hs = await hotspotSetup(a);
    const res = await ctx.http().get(`/portal/${hs.nasId}/config`).query({ mac: nextMac() }).expect(200);
    const ids = res.body.packages.map((p: { id: string }) => p.id);
    expect(ids).toContain(hs.planId);
    expect(ids).not.toContain(a.planId); // the PPPoE "Home 10" is not sold on a portal
    expect(res.body.theme.template).toBe('clean');
    expect(res.body.device).toBeNull();
    expect(res.body.payments.stk).toBe(true);
    await ctx.http().get(`/portal/${hs.nasId}/config`).query({ mac: 'not-a-mac' }).expect(400);
    await ctx.http().get('/portal/00000000-0000-4000-8000-000000000000/config').expect(404);
  });

  it('purchase → STK once (retries reuse it) → paid → device bound → MAC login accepted by RADIUS', async () => {
    const hs = await hotspotSetup(a, { antiTethering: true });
    const phone = nextPhone();
    const mac = nextMac();
    const key = uniq('pl-');
    const pushes = ctx.daraja.pushes.length;
    const first = await ctx.http().post(`/portal/${hs.nasId}/purchase`).send({ phone, planId: hs.planId, mac, ip: '10.5.50.11', idempotencyKey: key }).expect(201);
    const retry = await ctx.http().post(`/portal/${hs.nasId}/purchase`).send({ phone, planId: hs.planId, mac, ip: '10.5.50.11', idempotencyKey: key }).expect(201);
    expect(ctx.daraja.pushes.length).toBe(pushes + 1); // STK is never initiated twice
    expect(ctx.daraja.pushes.at(-1)!.amount).toBe(20);
    // The retry re-issued the token; the first one no longer opens the session.
    await ctx.http().post('/portal/session/status').send({ token: first.body.token }).expect(404);

    const waiting = await ctx.http().post('/portal/session/status').send({ token: retry.body.token }).expect(200);
    expect(waiting.body).toMatchObject({ status: 'awaiting_payment', login: null });
    // Before payment the MAC is not bound: RADIUS still rejects it (the portal keeps showing).
    expect((await authorize({ 'User-Name': mac, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp }))['control:Auth-Type']).toBe('Reject');

    await paid(a, phone);
    const done = await ctx.http().post('/portal/session/status').send({ token: retry.body.token, chapId: 'ef', chapChallenge: '0102ff' }).expect(200);
    expect(done.body).toMatchObject({ status: 'paid', active: true, binding: 'bound' });
    const md5 = createHash('md5').update(Buffer.concat([Buffer.from('ef', 'hex'), Buffer.from(mac), Buffer.from('0102ff', 'hex')])).digest('hex');
    expect(done.body.login).toEqual({ username: mac, password: md5, chap: true });
    // The account password never reaches the browser.
    const { rows } = await ctx.admin.query(`select sa.username from service_accounts sa join customers c on c.id = sa.customer_id where c.phone = $1`, [phone]);
    expect(JSON.stringify(done.body)).not.toContain(rows[0].username);

    const ok = await authorize({ 'User-Name': mac, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp, 'Framed-IP-Address': '10.5.50.11' });
    expect(ok['control:Cleartext-Password']).toBe(mac);
    expect(ok['reply:Mikrotik-Address-List']).toBe('np-no-tether');
    expect(ok['reply:Mikrotik-Rate-Limit']).toBeDefined();

    // Polling again is harmless; the welcome SMS with the Wi-Fi login goes out once.
    await ctx.http().post('/portal/session/status').send({ token: retry.body.token }).expect(200);
    const welcome = ctx.queue.take('notifications', 'sms').filter((j) => JSON.stringify(j).includes(phone));
    expect(welcome).toHaveLength(1);
    expect(JSON.stringify(welcome[0])).toContain(rows[0].username);

    // A device bound with a live package reconnects without paying (cookie lost, new browser).
    const again = await ctx.http().post(`/portal/${hs.nasId}/connect`).send({ mac }).expect(200);
    expect(again.body.login).toEqual({ username: mac, password: mac, chap: false });
    const cfg = await ctx.http().get(`/portal/${hs.nasId}/config`).query({ mac }).expect(200);
    expect(cfg.body.device).toMatchObject({ status: 'active' });
    expect(cfg.body.device.phoneHint).not.toContain(phone.slice(3, 9));
  });

  it('a router that cannot take M-Pesa refuses the purchase without creating anyone', async () => {
    const c = await setupTenant(ctx);
    const hs = await hotspotSetup(c);
    await ctx.admin.query(`update tenant_collection_accounts set collection_mode = 'instructions_only' where tenant_id = $1`, [c.tenantId]);
    const phone = nextPhone();
    const pushes = ctx.daraja.pushes.length;
    const res = await ctx.http().post(`/portal/${hs.nasId}/purchase`).send({ phone, planId: hs.planId, mac: nextMac(), idempotencyKey: uniq('pl-') }).expect(422);
    expect(res.body.error).toBe('STK_DISABLED');
    expect(ctx.daraja.pushes.length).toBe(pushes);
    const { rows } = await ctx.admin.query(`select count(*)::int n from customers where phone = $1 and tenant_id = $2`, [phone, c.tenantId]);
    expect(rows[0].n).toBe(0);
    expect((await ctx.http().get(`/portal/${hs.nasId}/config`).expect(200)).body.payments.stk).toBe(false);
  });

  it('unknown MACs and PPPoE packages are refused', async () => {
    const hs = await hotspotSetup(a);
    expect((await authorize({ 'User-Name': nextMac(), 'NAS-IP-Address': hs.nasIp }))['control:Auth-Type']).toBe('Reject');
    const res = await ctx.http().post(`/portal/${hs.nasId}/purchase`).send({ phone: nextPhone(), planId: a.planId, mac: nextMac(), idempotencyKey: uniq('pl-') }).expect(403);
    expect(res.body.error).toBe('PACKAGE_NOT_AVAILABLE');
    await ctx.http().post(`/portal/${hs.nasId}/connect`).send({ mac: nextMac() }).expect(404);
  });

  it('"Already paid?" on a new phone: SMS code → over the limit → remove the old device → new one bound, old one kicked', async () => {
    const hs = await hotspotSetup(a, { deviceLimit: 1 });
    const phone = nextPhone();
    const oldMac = nextMac();
    await buy(a, hs, phone, oldMac);
    await authorize({ 'User-Name': oldMac, 'Calling-Station-Id': oldMac, 'NAS-IP-Address': hs.nasIp });

    // Unknown number: same answer, no SMS (no account enumeration).
    const before = ctx.sms.sent.length;
    expect((await ctx.http().post(`/portal/${hs.nasId}/claim`).send({ phone: nextPhone() }).expect(200)).body).toEqual({ sent: true });
    expect(ctx.sms.sent.length).toBe(before);

    await ctx.http().post(`/portal/${hs.nasId}/claim`).send({ phone }).expect(200);
    const code = await ctx.sms.codeFor(phone);
    const newMac = nextMac();
    const wrong = await ctx.http().post(`/portal/${hs.nasId}/claim/verify`).send({ phone, code: code === '000000' ? '111111' : '000000', mac: newMac }).expect(400);
    expect(wrong.body.error).toBe('OTP_INVALID');
    const v = await ctx.http().post(`/portal/${hs.nasId}/claim/verify`).send({ phone, code, mac: newMac }).expect(200);
    expect(v.body).toMatchObject({ status: 'verified', binding: 'limit', login: null });
    expect(v.body.devices).toHaveLength(1);
    expect(v.body.devices[0].mac).not.toBe(oldMac); // masked
    expect(v.body.devices[0].mac).toContain(oldMac.slice(-5));

    // Open RADIUS session for the old phone, so removing it disconnects it.
    await ctx.http().post('/radius/accounting').set(HUB).send(rad({ 'Acct-Status-Type': 'Start', 'User-Name': oldMac, 'Acct-Session-Id': uniq('s'), 'Calling-Station-Id': oldMac, 'NAS-IP-Address': hs.nasIp })).expect(204);
    disconnect.mockClear();
    const r = await ctx.http().post('/portal/session/remove-device').send({ token: v.body.token, deviceId: v.body.devices[0].id }).expect(200);
    expect(r.body).toMatchObject({ binding: 'bound', login: { username: newMac } });
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect((await authorize({ 'User-Name': oldMac, 'Calling-Station-Id': oldMac, 'NAS-IP-Address': hs.nasIp }))['control:Auth-Type']).toBe('Reject');
    expect((await authorize({ 'User-Name': newMac, 'Calling-Station-Id': newMac, 'NAS-IP-Address': hs.nasIp }))['control:Cleartext-Password']).toBe(newMac);

    // Accounting by MAC lands on the account.
    const { rows } = await ctx.admin.query(`select service_account_id from radius_sessions where calling_station_id = $1`, [oldMac]);
    expect(rows[0].service_account_id).toBeTruthy();
  });

  it('a credential login on a hotspot binds the device, within the package limit', async () => {
    const hs = await hotspotSetup(a, { deviceLimit: 1 });
    const phone = nextPhone();
    await buy(a, hs, phone, nextMac()); // first device bound by the purchase
    const { rows } = await ctx.admin.query(`select sa.username from service_accounts sa join customers c on c.id = sa.customer_id where c.phone = $1 and c.tenant_id = $2`, [phone, a.tenantId]);
    const laptop = nextMac();
    const res = await authorize({ 'User-Name': rows[0].username, 'Calling-Station-Id': laptop, 'NAS-IP-Address': hs.nasIp });
    expect(res['control:Auth-Type']).toBe('Reject');
    expect(res['reply:Reply-Message']).toMatch(/1 device/);
  });

  it('staff and subscribers manage devices; other ISPs cannot see them', async () => {
    const hs = await hotspotSetup(a, { deviceLimit: 2 });
    const phone = nextPhone();
    const mac = nextMac();
    await buy(a, hs, phone, mac);
    const [{ id: customerId }] = (await ctx.admin.query(`select id from customers where phone = $1 and tenant_id = $2`, [phone, a.tenantId])).rows;

    const staff = await ctx.http().get(`/customers/${customerId}/devices`).set(auth(a.ownerToken)).expect(200);
    expect(staff.body.data).toHaveLength(1);
    expect(staff.body.data[0].mac).toBe(mac);
    await ctx.http().get(`/customers/${customerId}/devices`).set(auth(b.ownerToken)).expect((r) => expect(r.status === 404 || r.body.data?.length === 0).toBe(true));

    const token = await subscriberLogin(ctx, a, phone);
    const mine = await ctx.http().get('/me/devices').set(auth(token)).expect(200);
    const id = mine.body.data[0].id;
    expect((await ctx.http().patch(`/me/devices/${id}`).set(auth(token)).send({ label: 'My phone' }).expect(200)).body.label).toBe('My phone');
    await ctx.http().delete(`/customers/${customerId}/devices/${id}`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().delete(`/me/devices/${id}`).set(auth(token)).expect(200);
    expect((await ctx.http().get('/me/devices').set(auth(token)).expect(200)).body.data).toHaveLength(0);
  });

  it('themes: templates, contrast check, default, per-router assignment, tenant-scoped', async () => {
    const hs = await hotspotSetup(a);
    const list = await ctx.http().get('/portal-themes').set(auth(a.ownerToken)).expect(200);
    expect(list.body.templates.map((t: { id: string }) => t.id)).toEqual(['clean', 'bold', 'venue', 'estate', 'campus', 'event', 'dark', 'swahili_first']);
    expect(list.body.routers.map((r: { id: string }) => r.id)).toContain(hs.nasId);
    const bold = list.body.templates[1].theme;

    const unreadable = { ...bold, colors: { ...bold.colors, text: bold.colors.background } };
    const bad = await ctx.http().post('/portal-themes').set(auth(a.ownerToken)).send({ name: 'Bad', theme: unreadable }).expect(400);
    expect(bad.body.error).toBe('VALIDATION_FAILED');

    const venue = list.body.templates[2].theme;
    const t1 = await ctx.http().post('/portal-themes').set(auth(a.ownerToken)).send({ name: uniq('Main '), theme: bold }).expect(201);
    expect(t1.body.isDefault).toBe(true);
    const t2 = await ctx.http().post('/portal-themes').set(auth(a.ownerToken)).send({ name: uniq('Mall '), theme: venue }).expect(201);
    expect(t2.body.isDefault).toBe(false);
    await ctx.http().post('/portal-themes').set(auth(a.ownerToken)).send({ name: t2.body.name.toUpperCase(), theme: venue }).expect(409);

    expect((await ctx.http().get(`/portal/${hs.nasId}/config`).expect(200)).body.theme.template).toBe('bold');
    await ctx.http().put('/portal-themes/assignments').set(auth(a.ownerToken)).send({ scope: 'nas', targetId: hs.nasId, themeId: t2.body.id }).expect(200);
    expect((await ctx.http().get(`/portal/${hs.nasId}/config`).expect(200)).body.theme.template).toBe('venue');
    await ctx.http().put('/portal-themes/assignments').set(auth(a.ownerToken)).send({ scope: 'nas', targetId: hs.nasId, themeId: null }).expect(200);
    expect((await ctx.http().get(`/portal/${hs.nasId}/config`).expect(200)).body.theme.template).toBe('bold');

    // Another ISP sees none of it and cannot assign to this router.
    expect((await ctx.http().get('/portal-themes').set(auth(b.ownerToken)).expect(200)).body.themes).toHaveLength(0);
    await ctx.http().patch(`/portal-themes/${t1.body.id}`).set(auth(b.ownerToken)).send({ name: 'Mine now' }).expect(404);
    await ctx.http().put('/portal-themes/assignments').set(auth(b.ownerToken)).send({ scope: 'nas', targetId: hs.nasId, themeId: null }).expect(404);
  });

  it('a subscriber of one ISP is a stranger on another ISP’s portal', async () => {
    const hsA = await hotspotSetup(a);
    const hsB = await hotspotSetup(b);
    const phone = nextPhone();
    const mac = nextMac();
    await buy(a, hsA, phone, mac);
    const cfg = await ctx.http().get(`/portal/${hsB.nasId}/config`).query({ mac }).expect(200);
    expect(cfg.body.device).toBeNull();
    expect((await authorize({ 'User-Name': mac, 'Calling-Station-Id': mac, 'NAS-IP-Address': hsB.nasIp }))['control:Auth-Type']).toBe('Reject');
    await ctx.http().post(`/portal/${hsB.nasId}/connect`).send({ mac }).expect(404);
    // Existing customer (created by staff) buys on the portal: same account, no duplicate.
    const c = await createCustomer(ctx, a, a.planId);
    // They are on a home package, so a stranger typing their number must not be able to change it: the code comes first.
    const device = nextMac();
    const purchase = { phone: c.phone, planId: hsA.planId, mac: device, ip: '10.5.50.10' };
    const refused = await ctx.http().post(`/portal/${hsA.nasId}/purchase`).send({ ...purchase, idempotencyKey: uniq('pl-') }).expect(403);
    expect(refused.body.error).toBe('PHONE_NOT_CONFIRMED');
    await ctx.http().post(`/portal/${hsA.nasId}/claim`).send({ phone: c.phone }).expect(200);
    const proof = await ctx.http().post(`/portal/${hsA.nasId}/claim/verify`).send({ phone: c.phone, code: await ctx.sms.codeFor(c.phone), mac: device }).expect(200);
    await ctx.http().post(`/portal/${hsA.nasId}/purchase`).send({ ...purchase, verifiedToken: proof.body.token, idempotencyKey: uniq('pl-') }).expect(201);
    await paid(a, c.phone);
    const { rows } = await ctx.admin.query(`select count(*)::int n from customers where phone = $1 and tenant_id = $2`, [c.phone, a.tenantId]);
    expect(rows[0].n).toBe(1);
  });
});
