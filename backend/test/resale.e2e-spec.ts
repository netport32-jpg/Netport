import { HubClient } from '../src/network/hub.client';
import { auth, createTestContext, inviteStaff, nextPhone, setupTenant, uniq, type TenantFixture, type TestContext } from './helpers';

const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };
const rad = (attrs: Record<string, string | number>) =>
  Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { type: typeof v === 'number' ? 'integer' : 'string', value: [v] }]));

let macSeq = 0;
const nextMac = () => {
  const n = (Date.now() % 0xffffff) * 256 + (++macSeq % 256);
  return ['06', ...Array.from({ length: 5 }, (_, i) => ((n / 256 ** (4 - i)) & 255).toString(16).padStart(2, '0'))].join(':').toUpperCase();
};

describe('Access vouchers and resellers (S5: §5.5, §30.2)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    jest.spyOn(ctx.app.get(HubClient), 'disconnect').mockResolvedValue({ acked: true });
    jest.spyOn(ctx.app.get(HubClient), 'coa').mockResolvedValue({ acked: true });
  });
  afterAll(async () => ctx?.close());

  async function hotspot(t: TenantFixture, opts: { price?: number; deviceLimit?: number } = {}) {
    const router = await ctx.http().post('/network/routers').set(auth(t.ownerToken)).send({ name: uniq('Hall '), role: 'hotspot', mode: 'radius' }).expect(201);
    const plan = await ctx
      .http()
      .post('/plans')
      .set(auth(t.ownerToken))
      .send({ name: uniq('Day pass '), kind: 'hotspot', speedMbps: 5, price: opts.price ?? 20, validity: { unit: 'days', value: 1 }, deviceLimit: opts.deviceLimit ?? 1 })
      .expect(201);
    return { nasId: router.body.router.id as string, nasIp: router.body.router.tunnelIp as string, planId: plan.body.id as string };
  }

  const authorize = async (attrs: Record<string, string | number>) => {
    const res = await ctx.http().post('/radius/authorize').set(HUB).send(rad(attrs)).expect(200);
    return Object.fromEntries(Object.entries(res.body as Record<string, { value: unknown }>).map(([k, v]) => [k, v.value])) as Record<string, any>;
  };
  const start = (nasIp: string, user: string, mac: string) =>
    ctx.http().post('/radius/accounting').set(HUB).send(rad({ 'Acct-Status-Type': 'Start', 'User-Name': user, 'Acct-Session-Id': uniq('s'), 'Calling-Station-Id': mac, 'NAS-IP-Address': nasIp })).expect(204);

  async function makeBatch(t: TenantFixture, batch: Record<string, unknown>) {
    const res = await ctx.http().post('/access-vouchers/batches').set(auth(t.ownerToken)).send({ batch, idempotencyKey: uniq('batch-') }).expect(201);
    const codes = await ctx.http().get(`/access-vouchers/batches/${res.body.id}/codes`).set(auth(t.ownerToken)).expect(200);
    return { batch: res.body, codes: codes.body.codes as { id: string; code: string; display: string; pin: string | null; serial: number }[] };
  }

  it('studio: generates unique unguessable codes, retries are idempotent, codes only for access_codes.manage, isolated per ISP', async () => {
    const hs = await hotspot(a);
    const key = uniq('batch-');
    const body = { batch: { name: 'Front desk', planId: hs.planId, quantity: 25, codeStyle: { charset: 'mixed', length: 8, prefix: 'kas-' }, faceValue: 30 }, idempotencyKey: key };
    const first = await ctx.http().post('/access-vouchers/batches').set(auth(a.ownerToken)).send(body).expect(201);
    const again = await ctx.http().post('/access-vouchers/batches').set(auth(a.ownerToken)).send(body).expect(201);
    expect(again.body.id).toBe(first.body.id);
    expect(first.body).toMatchObject({ quantity: 25, counts: { unused: 25 }, faceValue: 30, codeStyle: { prefix: 'KAS' } });

    const codes = (await ctx.http().get(`/access-vouchers/batches/${first.body.id}/codes`).query({ markPrinted: 'true' }).set(auth(a.ownerToken)).expect(200)).body.codes;
    expect(codes).toHaveLength(25);
    expect(new Set(codes.map((c: { code: string }) => c.code)).size).toBe(25);
    for (const c of codes) expect(c.code).toMatch(/^KAS[ACDEFGHJKMNPQRTUVWXYZ2345679]{8}$/);
    expect(codes[0].display).toMatch(/^KAS-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(codes.map((c: { serial: number }) => c.serial)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect((await ctx.http().get(`/access-vouchers/batches/${first.body.id}`).set(auth(a.ownerToken)).expect(200)).body.printedAt).not.toBeNull();

    // Stored as a keyed hash + ciphertext only.
    const { rows } = await ctx.admin.query(`select code_hash, code_enc from access_vouchers where batch_id = $1 limit 1`, [first.body.id]);
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows[0])).not.toContain(codes[0].code);

    // Too-weak styles are refused.
    await ctx.http().post('/access-vouchers/batches').set(auth(a.ownerToken)).send({ batch: { name: 'Weak', planId: hs.planId, quantity: 5, codeStyle: { charset: 'numeric', length: 6, prefix: '' } }, idempotencyKey: uniq('b-') }).expect(400);
    // PPPoE packages cannot be vouchers.
    await ctx.http().post('/access-vouchers/batches').set(auth(a.ownerToken)).send({ batch: { name: 'PPPoE', planId: a.planId, quantity: 5 }, idempotencyKey: uniq('b-') }).expect(422);

    // Support staff can look a code up but cannot read the codes.
    const care = await inviteStaff(ctx, a, 'customer_service');
    await ctx.http().get('/access-vouchers/stats').set(auth(care.token)).expect(403);
    const acct = await inviteStaff(ctx, a, 'accounting');
    await ctx.http().get(`/access-vouchers/batches/${first.body.id}`).set(auth(acct.token)).expect(200);
    await ctx.http().get(`/access-vouchers/batches/${first.body.id}/codes`).set(auth(acct.token)).expect(403);
    const found = await ctx.http().post('/access-vouchers/lookup').set(auth(acct.token)).send({ code: codes[3].display.toLowerCase() }).expect(200);
    expect(found.body).toMatchObject({ serial: 4, status: 'unused', batchName: 'Front desk' });

    // Another ISP sees nothing: not the batch, not the code.
    await ctx.http().get(`/access-vouchers/batches/${first.body.id}`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().post('/access-vouchers/lookup').set(auth(b.ownerToken)).send({ code: codes[3].code }).expect(404);
    expect((await ctx.http().get('/access-vouchers/batches').set(auth(b.ownerToken)).expect(200)).body).toHaveLength(0);
  });

  it('router login with a code: starts only when the session starts, binds the device, reconnects by MAC, refuses a second device', async () => {
    const hs = await hotspot(a);
    const { codes } = await makeBatch(a, { name: 'Router', planId: hs.planId, quantity: 3 });
    const [v] = codes;
    const mac = nextMac();

    const typed = v.display.toLowerCase(); // forgiving about case and dashes
    const ok = await authorize({ 'User-Name': typed, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp });
    expect(ok['control:Cleartext-Password']).toBe(typed);
    expect(ok['reply:Mikrotik-Rate-Limit']).toBe('5M/5M');
    expect(Number(ok['reply:Session-Timeout'])).toBeGreaterThan(80_000);
    // An Access-Request alone (maybe a wrong password) does not start the voucher.
    let row = (await ctx.admin.query(`select status, first_used_at from access_vouchers where id = $1`, [v.id])).rows[0];
    expect(row).toMatchObject({ status: 'unused', first_used_at: null });

    await start(hs.nasIp, typed, mac);
    row = (await ctx.admin.query(`select status, expires_at, bound_macs from access_vouchers where id = $1`, [v.id])).rows[0];
    expect(row.status).toBe('active');
    expect(row.bound_macs).toEqual([mac]);
    expect(new Date(row.expires_at).getTime() - Date.now()).toBeGreaterThan(86_000_000);

    // Same phone comes back later: MAC login works without the code.
    const back = await authorize({ 'User-Name': mac, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp });
    expect(back['control:Cleartext-Password']).toBe(mac);
    // A friend's phone with the same code is refused (1 device).
    const other = await authorize({ 'User-Name': v.code, 'Calling-Station-Id': nextMac(), 'NAS-IP-Address': hs.nasIp });
    expect(other['control:Auth-Type']).toBe('Reject');
    expect(other['reply:Reply-Message']).toMatch(/already in use/);

    // Voided: refused, and the session is ended.
    await ctx.http().post(`/access-vouchers/vouchers/${v.id}/void`).set(auth(a.ownerToken)).send({}).expect(200);
    expect((await authorize({ 'User-Name': v.code, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp }))['control:Auth-Type']).toBe('Reject');
    expect((await authorize({ 'User-Name': mac, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp }))['control:Auth-Type']).toBe('Reject');

    // Another ISP's router cannot use this ISP's code.
    const hsB = await hotspot(b);
    expect((await authorize({ 'User-Name': codes[1].code, 'Calling-Station-Id': nextMac(), 'NAS-IP-Address': hsB.nasIp }))['control:Auth-Type']).toBe('Reject');
  });

  it('brute force: wrong codes lock the device out, even before a right one', async () => {
    const hs = await hotspot(a);
    const { codes } = await makeBatch(a, { name: 'Guard', planId: hs.planId, quantity: 1 });
    const mac = nextMac();
    for (let i = 0; i < 8; i++) {
      const r = await authorize({ 'User-Name': `ZZZZ${1000 + i}ZZ`, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp });
      expect(r['control:Auth-Type']).toBe('Reject');
    }
    const locked = await authorize({ 'User-Name': codes[0].code, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp });
    expect(locked['reply:Reply-Message']).toMatch(/Too many wrong codes/);
    // The portal counts the same attempts.
    await ctx.http().post(`/portal/${hs.nasId}/voucher`).send({ code: codes[0].code, mac }).expect(429);
    // A different device is not affected.
    expect((await authorize({ 'User-Name': codes[0].code, 'Calling-Station-Id': nextMac(), 'NAS-IP-Address': hs.nasIp }))['control:Cleartext-Password']).toBe(codes[0].code);
    const stats = await ctx.http().get('/access-vouchers/stats').set(auth(a.ownerToken)).expect(200);
    expect(stats.body.failedAttempts24h).toBeGreaterThanOrEqual(8);
  });

  it('portal "Have a voucher?": code + PIN, router restriction, device login returned', async () => {
    const hs = await hotspot(a, { deviceLimit: 2 });
    const elsewhere = await hotspot(a);
    const { codes } = await makeBatch(a, { name: 'PIN cards', planId: hs.planId, quantity: 2, mode: 'user_pin', nasIds: [hs.nasId] });
    const mac = nextMac();
    const wrong = await ctx.http().post(`/portal/${hs.nasId}/voucher`).send({ code: codes[0].code, pin: codes[0].pin === '0000' ? '1111' : '0000', mac }).expect(422);
    expect(wrong.body.error).toBe('VOUCHER_PIN_WRONG');
    await ctx.http().post(`/portal/${elsewhere.nasId}/voucher`).send({ code: codes[0].code, pin: codes[0].pin, mac }).expect(422);

    const res = await ctx.http().post(`/portal/${hs.nasId}/voucher`).send({ code: codes[0].display, pin: codes[0].pin, mac, ip: '10.5.50.20' }).expect(200);
    expect(res.body.login).toEqual({ username: codes[0].code, password: codes[0].pin, chap: false });
    expect(res.body.expiresAt).not.toBeNull();
    // The router then logs in with code + PIN: RADIUS hands FreeRADIUS the PIN to check.
    const r = await authorize({ 'User-Name': codes[0].code, 'Calling-Station-Id': mac, 'NAS-IP-Address': hs.nasIp });
    expect(r['control:Cleartext-Password']).toBe(codes[0].pin);
    // CHAP routers get the hashed response instead of the PIN.
    const chap = await ctx.http().post(`/portal/${hs.nasId}/voucher`).send({ code: codes[0].code, pin: codes[0].pin, mac, chapId: 'ab', chapChallenge: '00ff' }).expect(200);
    expect(chap.body.login.chap).toBe(true);
    expect(chap.body.login.password).toMatch(/^[0-9a-f]{32}$/);
  });

  it('§5.7: reseller tops up by paybill, buys 100 at wholesale, sells 3 by SMS; ISP sees stock 97 and the liability', async () => {
    const hs = await hotspot(a, { price: 20 });
    const phone = nextPhone();
    const created = await ctx.http().post('/resellers').set(auth(a.ownerToken)).send({ name: 'Mama Njeri Shop', phone, model: 'wholesale', discountPct: 20 }).expect(201);
    const reseller = created.body;
    expect(reseller.accountRef).toMatch(/^R-\d{4}$/);
    expect(reseller.temporaryPassword).toHaveLength(10);
    expect(reseller.catalog.find((c: { planId: string }) => c.planId === hs.planId)).toMatchObject({ price: 20, unitPrice: 16 });
    const welcome = ctx.queue.take('notifications', 'sms').filter((j) => JSON.stringify(j).includes(phone));
    expect(JSON.stringify(welcome)).toContain(reseller.temporaryPassword);

    // Top-up: the reseller pays the ISP paybill with account R-xxxx (with or without the dash).
    const transId = uniq('RT').toUpperCase().slice(0, 10);
    const c2b = (id: string, amount: number, ref: string) =>
      ctx
        .http()
        .post(`/webhooks/lnm/c2b/${a.webhookToken}/confirm`)
        .send({ TransactionType: 'Pay Bill', TransID: id, TransTime: '20261216101500', TransAmount: String(amount), BusinessShortCode: a.shortcode, BillRefNumber: ref, MSISDN: phone, FirstName: 'NJERI' })
        .expect(200);
    await c2b(transId, 2000, reseller.accountRef.toLowerCase());
    await c2b(transId, 2000, reseller.accountRef); // Safaricom retries: credited once
    let detail = await ctx.http().get(`/resellers/${reseller.id}`).set(auth(a.ownerToken)).expect(200);
    expect(detail.body.balance).toBe(2000);

    // Sign in: the one-time password must be changed first.
    const login = await ctx.http().post('/auth/reseller/login').set('X-Tenant-Slug', a.slug).send({ phone: `0${phone.slice(3)}`, password: reseller.temporaryPassword }).expect(200);
    expect(login.body).toMatchObject({ role: 'reseller', user: { accountNumber: reseller.accountRef.replace('-', '') } });
    let token = login.body.accessToken as string;
    await ctx.http().get('/reseller/batches').set(auth(token)).expect(403);
    await ctx.http().post('/reseller/password').set(auth(token)).send({ currentPassword: reseller.temporaryPassword, newPassword: 'Shop-Wifi-Sales-2026' }).expect(200);
    token = (await ctx.http().post('/auth/reseller/login').set('X-Tenant-Slug', a.slug).send({ phone, password: 'Shop-Wifi-Sales-2026' }).expect(200)).body.accessToken;
    // Their app shows their ISP's name and logo; staff-only settings stay closed.
    expect((await ctx.http().get('/tenant/branding').set(auth(token)).expect(200)).body).toHaveProperty('branding');
    await ctx.http().get('/tenant/config').set(auth(token)).expect(403);
    // A reseller is not staff and not a subscriber.
    await ctx.http().get('/resellers').set(auth(token)).expect(403);
    await ctx.http().get('/me').set(auth(token)).expect(403);

    // Buy 100 at wholesale (100 × 16 = 1,600); a retry does not charge twice.
    const key = uniq('buy-');
    const bought = await ctx.http().post('/reseller/batches').set(auth(token)).send({ planId: hs.planId, quantity: 100, faceValue: 25, idempotencyKey: key }).expect(201);
    expect(bought.body.balance).toBe(400);
    expect(bought.body.batch).toMatchObject({ quantity: 100, wholesalePrice: 16, faceValue: 25, counts: { unused: 100 } });
    const retry = await ctx.http().post('/reseller/batches').set(auth(token)).send({ planId: hs.planId, quantity: 100, faceValue: 25, idempotencyKey: key }).expect(201);
    expect(retry.body.balance).toBe(400);
    // Not enough left for another 100.
    const broke = await ctx.http().post('/reseller/batches').set(auth(token)).send({ planId: hs.planId, quantity: 100, idempotencyKey: uniq('buy-') }).expect(422);
    expect(broke.body.error).toBe('INSUFFICIENT_BALANCE');

    // Sell 3 by SMS: each buyer gets a code from stock; a retried sale sends nothing new.
    const buyers = [nextPhone(), nextPhone(), nextPhone()];
    const sold: { code: string }[] = [];
    for (const buyer of buyers) {
      const saleKey = uniq('sale-');
      const s = await ctx.http().post('/reseller/sell').set(auth(token)).send({ planId: hs.planId, phone: buyer, idempotencyKey: saleKey }).expect(200);
      const s2 = await ctx.http().post('/reseller/sell').set(auth(token)).send({ planId: hs.planId, phone: buyer, idempotencyKey: saleKey }).expect(200);
      expect(s2.body.voucherId).toBe(s.body.voucherId);
      expect(s.body.charged).toBe(0); // already paid for at wholesale
      sold.push(s.body);
    }
    const texts = ctx.queue.take('notifications', 'sms');
    for (const [i, buyer] of buyers.entries()) {
      const mine = texts.filter((j) => JSON.stringify(j).includes(buyer));
      expect(mine).toHaveLength(1);
      expect(JSON.stringify(mine[0])).toContain(sold[i].code.slice(-4));
    }

    // The ISP's view: stock 97, liability = 100 paid vouchers not yet used × 16, wallet holds 400.
    detail = await ctx.http().get(`/resellers/${reseller.id}`).set(auth(a.ownerToken)).expect(200);
    expect(detail.body).toMatchObject({ stock: 97, sold30d: 3, balance: 400, liability: 1600 });
    let report = await ctx.http().get('/resellers/report').set(auth(a.ownerToken)).expect(200);
    expect(report.body.totals).toMatchObject({ stock: 97, voucherLiability: 1600, walletsHeld: 400 });
    expect(report.body.leaderboard[0].id).toBe(reseller.id);

    // A buyer connects: that voucher is now service delivered.
    const mac = nextMac();
    await start(hs.nasIp, sold[0].code, mac);
    detail = await ctx.http().get(`/resellers/${reseller.id}`).set(auth(a.ownerToken)).expect(200);
    expect(detail.body).toMatchObject({ stock: 97, liability: 1584, redeemed30d: 1 });
    report = await ctx.http().get('/resellers/report').set(auth(a.ownerToken)).expect(200);
    expect(report.body.totals.voucherLiability).toBe(1584);

    // The reseller sees their own sales, and only theirs; codes of their batch print for them.
    const sales = await ctx.http().get('/reseller/sales').set(auth(token)).expect(200);
    expect(sales.body).toHaveLength(3);
    expect(JSON.stringify(sales.body)).not.toContain(buyers[0]);
    const myCodes = await ctx.http().get(`/reseller/batches/${bought.body.batch.id}/codes`).set(auth(token)).expect(200);
    expect(myCodes.body.codes).toHaveLength(100);
    const ispBatch = (await makeBatch(a, { name: 'ISP stock', planId: hs.planId, quantity: 1 })).batch;
    await ctx.http().get(`/reseller/batches/${ispBatch.id}/codes`).set(auth(token)).expect(404);

    // Another ISP: no such reseller, and the login does not cross workspaces.
    await ctx.http().get(`/resellers/${reseller.id}`).set(auth(b.ownerToken)).expect(404);
    await ctx.http().post('/auth/reseller/login').set('X-Tenant-Slug', b.slug).send({ phone, password: 'Shop-Wifi-Sales-2026' }).expect(401);

    // The wallet ledger is append-only, even for the database owner role.
    await expect(ctx.admin.query(`update reseller_wallet_ledger set amount = 99999 where reseller_id = $1`, [reseller.id])).rejects.toThrow(/append-only/);
    const ledger = await ctx.http().get(`/resellers/${reseller.id}/ledger`).set(auth(a.ownerToken)).expect(200);
    expect(ledger.body.map((e: { kind: string; amount: number }) => [e.kind, e.amount])).toEqual([
      ['batch_purchase', -1600],
      ['topup', 2000],
    ]);
  });

  it('commission reseller: sells on consignment within the credit limit; staff record cash and payouts', async () => {
    const hs = await hotspot(a, { price: 50 });
    const phone = nextPhone();
    const r = (await ctx.http().post('/resellers').set(auth(a.ownerToken)).send({ name: 'Campus Agent', phone, model: 'commission', discountPct: 10, creditLimit: 100 }).expect(201)).body;
    const login = await ctx.http().post('/auth/reseller/login').set('X-Tenant-Slug', a.slug).send({ phone, password: r.temporaryPassword }).expect(200);
    await ctx.http().post('/reseller/password').set(auth(login.body.accessToken)).send({ currentPassword: r.temporaryPassword, newPassword: 'Agent-Password-2026' }).expect(200);
    const token = login.body.accessToken as string;

    // Consignment resellers do not buy batches; each sale books 50 − 10% = 45 owed.
    await ctx.http().post('/reseller/batches').set(auth(token)).send({ planId: hs.planId, quantity: 5, idempotencyKey: uniq('buy-') }).expect(403);
    const s1 = await ctx.http().post('/reseller/sell').set(auth(token)).send({ planId: hs.planId, phone: nextPhone(), idempotencyKey: uniq('sale-') }).expect(200);
    expect(s1.body).toMatchObject({ charged: 45, balance: -45 });
    const s2 = await ctx.http().post('/reseller/sell').set(auth(token)).send({ planId: hs.planId, phone: nextPhone(), idempotencyKey: uniq('sale-') }).expect(200);
    expect(s2.body.balance).toBe(-90);
    // A third would pass the KES 100 credit limit.
    const over = await ctx.http().post('/reseller/sell').set(auth(token)).send({ planId: hs.planId, phone: nextPhone(), idempotencyKey: uniq('sale-') }).expect(422);
    expect(over.body.error).toBe('INSUFFICIENT_BALANCE');
    // First use of an SMS-sold voucher does not book it again.
    await start(hs.nasIp, s1.body.code, nextMac());

    // The agent hands over cash; staff record it, then pay out the surplus.
    await ctx.http().post(`/resellers/${r.id}/entries`).set(auth(a.ownerToken)).send({ kind: 'topup', amount: 200, note: 'Cash at office', idempotencyKey: uniq('e-') }).expect(200);
    const tooMuch = await ctx.http().post(`/resellers/${r.id}/entries`).set(auth(a.ownerToken)).send({ kind: 'payout', amount: 500, idempotencyKey: uniq('e-') }).expect(400);
    expect(tooMuch.body.error).toBe('PAYOUT_EXCEEDS_BALANCE');
    const paid = await ctx.http().post(`/resellers/${r.id}/entries`).set(auth(a.ownerToken)).send({ kind: 'payout', amount: 110, idempotencyKey: uniq('e-') }).expect(200);
    expect(paid.body.balance).toBe(0);

    // Staff-issued consignment stock costs nothing up front; a printed card books on first use.
    const assigned = await ctx.http().post('/access-vouchers/batches').set(auth(a.ownerToken)).send({ batch: { name: 'Agent cards', planId: hs.planId, quantity: 2, resellerId: r.id }, idempotencyKey: uniq('b-') }).expect(201);
    expect(assigned.body).toMatchObject({ resellerId: r.id, wholesalePrice: null });
    const cards = (await ctx.http().get(`/reseller/batches/${assigned.body.id}/codes`).set(auth(token)).expect(200)).body.codes;
    await start(hs.nasIp, cards[0].code, nextMac());
    expect((await ctx.http().get(`/resellers/${r.id}`).set(auth(a.ownerToken)).expect(200)).body.balance).toBe(-45);

    // Suspending the agent ends their sessions.
    await ctx.http().patch(`/resellers/${r.id}`).set(auth(a.ownerToken)).send({ status: 'suspended' }).expect(200);
    await ctx.http().get('/reseller/me').set(auth(token)).expect(401);
  });

  it('staff "sell one now", void a batch with refund, extend a use-by batch', async () => {
    const hs = await hotspot(a);
    const buyer = nextPhone();
    const key = uniq('sale-');
    const sale = await ctx.http().post('/access-vouchers/sell').set(auth(a.ownerToken)).send({ planId: hs.planId, phone: buyer, idempotencyKey: key }).expect(200);
    expect(sale.body.code).toMatch(/^[A-Z0-9]{8}$/); // no stock yet: a fresh code was made
    await ctx.http().post('/access-vouchers/sell').set(auth(a.ownerToken)).send({ planId: hs.planId, phone: buyer, idempotencyKey: key }).expect(200);
    expect(ctx.queue.take('notifications', 'sms').filter((j) => JSON.stringify(j).includes(buyer))).toHaveLength(1);

    // Lost stock of a wholesale reseller: voided, and the ISP chooses to refund it.
    const phone = nextPhone();
    const r = (await ctx.http().post('/resellers').set(auth(a.ownerToken)).send({ name: 'Kiosk', phone, discountPct: 50 }).expect(201)).body;
    await ctx.http().post(`/resellers/${r.id}/entries`).set(auth(a.ownerToken)).send({ kind: 'topup', amount: 100, idempotencyKey: uniq('e-') }).expect(200);
    const batch = await ctx.http().post('/access-vouchers/batches').set(auth(a.ownerToken)).send({ batch: { name: 'Kiosk stock', planId: hs.planId, quantity: 10, resellerId: r.id }, idempotencyKey: uniq('b-') }).expect(201);
    expect((await ctx.http().get(`/resellers/${r.id}`).set(auth(a.ownerToken)).expect(200)).body.balance).toBe(0);
    const voided = await ctx.http().post(`/access-vouchers/batches/${batch.body.id}/void`).set(auth(a.ownerToken)).send({ refund: true }).expect(200);
    expect(voided.body).toEqual({ voided: 10, refunded: 100 });
    expect((await ctx.http().get(`/resellers/${r.id}`).set(auth(a.ownerToken)).expect(200)).body).toMatchObject({ balance: 100, stock: 0, liability: 0 });

    // use_by: a past date refuses the code; extending brings it back.
    const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const { batch: ub, codes } = await makeBatch(a, { name: 'Promo week', planId: hs.planId, quantity: 1, validity: 'use_by', useBy: past });
    expect((await authorize({ 'User-Name': codes[0].code, 'Calling-Station-Id': nextMac(), 'NAS-IP-Address': hs.nasIp }))['reply:Reply-Message']).toMatch(/had to be used by/);
    const later = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    await ctx.http().post(`/access-vouchers/batches/${ub.id}/extend`).set(auth(a.ownerToken)).send({ useBy: later }).expect(200);
    expect((await authorize({ 'User-Name': codes[0].code, 'Calling-Station-Id': nextMac(), 'NAS-IP-Address': hs.nasIp }))['control:Cleartext-Password']).toBe(codes[0].code);
  });
});
