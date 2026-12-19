import { HubClient } from '../src/network/hub.client';
import { auth, createTestContext, inviteStaff, nextPhone, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

const HUB = { Authorization: 'Bearer test-hub-token-test-hub-token-0123456789' };
const rad = (attrs: Record<string, string | number>) =>
  Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { type: typeof v === 'number' ? 'integer' : 'string', value: [v] }]));

/** dd/mm/yyyy, as Kenyan spreadsheets have it. */
const dmy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const local = (phone: string) => `0${phone.slice(3)}`;

describe('Mapping importer, custom fields and legacy refs (S5: §25)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let nasId: string;
  let nasIp: string;
  let planName: string;
  let planId: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    jest.spyOn(ctx.app.get(HubClient), 'addPeer').mockResolvedValue(undefined);
    const router = await ctx.http().post('/network/routers').set(auth(a.ownerToken)).send({ name: 'Kasarani Core', role: 'pppoe', mode: 'radius' }).expect(201);
    nasId = router.body.router.id;
    nasIp = router.body.router.tunnelIp;
    const plans = await ctx.http().get('/plans').set(auth(a.ownerToken)).expect(200);
    planName = ((plans.body.data ?? plans.body) as { id: string; name: string }[]).find((p) => p.id === a.planId)!.name;
    planId = a.planId;
  });
  afterAll(async () => ctx?.close());

  const http = () => ctx.http();
  const authorize = async (user: string) => {
    const res = await http().post('/radius/authorize').set(HUB).send(rad({ 'NAS-IP-Address': nasIp, 'User-Name': user })).expect(200);
    return Object.fromEntries(Object.entries(res.body as Record<string, { value: unknown }>).map(([k, v]) => [k, v.value])) as Record<string, any>;
  };

  it('custom fields: defined by the ISP, validated on write, searchable; other ISPs never see them', async () => {
    await http().post('/custom-fields').set(auth(a.ownerToken)).send({ entity: 'customer', label: 'Block', type: 'select', options: ['Block A'] }).expect(400);
    const block = await http().post('/custom-fields').set(auth(a.ownerToken)).send({ entity: 'customer', label: 'Block', type: 'select', options: ['Block A', 'Block B'], showInList: true }).expect(201);
    expect(block.body).toMatchObject({ key: 'block', type: 'select', archived: false });
    await http().post('/custom-fields').set(auth(a.ownerToken)).send({ entity: 'customer', label: 'Block', type: 'text' }).expect(409);
    await http().post('/custom-fields').set(auth(a.ownerToken)).send({ entity: 'customer', label: 'ONT serial', type: 'text' }).expect(201);

    const phone = nextPhone();
    await http().post('/customers').set(auth(a.ownerToken)).send({ fullName: 'Field Test', phone, customFields: { block: 'Block C' } }).expect(422);
    await http().post('/customers').set(auth(a.ownerToken)).send({ fullName: 'Field Test', phone, customFields: { nope: 'x' } }).expect(422);
    const c = await http().post('/customers').set(auth(a.ownerToken)).send({ fullName: 'Field Test', phone, customFields: { block: 'block b', ont_serial: 'ZTEG-91A0' } }).expect(201);
    expect(c.body.customFields).toEqual({ block: 'Block B', ont_serial: 'ZTEG-91A0' });
    const patched = await http().patch(`/customers/${c.body.id}`).set(auth(a.ownerToken)).send({ customFields: { ont_serial: null } }).expect(200);
    expect(patched.body.customFields).toEqual({ block: 'Block B' });

    const found = await http().get('/customers').query({ search: 'Block B' }).set(auth(a.ownerToken)).expect(200);
    expect(found.body.data.map((x: { id: string }) => x.id)).toContain(c.body.id);

    // Subscribers never see the ISP's internal fields or notes about them.
    await http().patch(`/customers/${c.body.id}`).set(auth(a.ownerToken)).send({ notes: 'Slow payer' }).expect(200);
    const me = (await http().get('/me').set(auth(await subscriberLogin(ctx, a, phone))).expect(200)).body;
    expect(me).toMatchObject({ id: c.body.id, fullName: 'Field Test' });
    for (const k of ['customFields', 'notes', 'tags', 'externalRef', 'sourceSystem']) expect(me).not.toHaveProperty(k);

    expect((await http().get('/custom-fields').set(auth(b.ownerToken)).expect(200)).body).toEqual([]);
    await http().patch(`/custom-fields/${block.body.id}`).set(auth(b.ownerToken)).send({ label: 'Hijack' }).expect(404);
  });

  it('dry run: maps a messy spreadsheet, reports row-level problems, imports nothing', async () => {
    const existing = await http().post('/customers').set(auth(a.ownerToken)).send({ fullName: 'Already Here', phone: nextPhone() }).expect(201);
    const [p1, p2, p3] = [nextPhone(), nextPhone(), nextPhone()];
    const headers = ['Client Name', 'Mobile No.', 'Package', 'Expiry Date', 'PPPoE Username', 'Password', 'Balance', 'Old ID', 'Block'];
    const rows = [
      ['Jane Wanjiku', local(p1), planName, dmy(days(20)), uniq('jane'), 'pw-1', '-1,500', 'C-1', 'Block A'],
      ['Bad Phone', '12345', planName, '', '', '', '', 'C-2', ''],
      ['Unknown Pkg', local(p2), 'Gold 50M', '', '', '', '', 'C-3', ''],
      ['', '', '', '', '', '', '', '', ''],
      ['Dup Phone', local(p1), '', '', '', '', '', 'C-4', ''],
      ['Exists', local(existing.body.phone), '', '', '', '', '', 'C-5', ''],
      ['Bad Date', local(p3), planName, '31/02/2026', '', '', '', 'C-6', ''],
    ];
    const fields = await http().post('/imports/fields').set(auth(a.ownerToken)).send({ target: 'customers', headers }).expect(200);
    expect(fields.body.guess).toMatchObject({ fullName: 'Client Name', phone: 'Mobile No.', plan: 'Package', expiresAt: 'Expiry Date', username: 'PPPoE Username', password: 'Password', balance: 'Balance', 'custom.block': 'Block' });

    const mapping = { columns: { ...fields.body.guess, externalRef: 'Old ID' }, defaultNasId: nasId, sourceSystem: 'Old biller' };
    const dry = await http().post('/imports/dry-run').set(auth(a.ownerToken)).send({ target: 'customers', headers, rows, mapping }).expect(200);
    expect(dry.body).toMatchObject({ totalRows: 6, willCreate: 1, willSkip: 1 });
    expect(dry.body.errors).toEqual([
      { row: 3, field: 'phone', message: '"12345" is not a Kenyan mobile number' },
      { row: 4, field: 'plan', message: `Package "Gold 50M" isn't one of yours: match it to a package` },
      { row: 6, field: 'phone', message: 'Same phone as row 2' },
      { row: 8, field: 'expiresAt', message: '"31/02/2026" is not a valid date (day/month/year)' },
    ]);
    expect(dry.body.skipped[0]).toMatchObject({ row: 7, message: expect.stringMatching(/^Already a customer/) });
    expect(dry.body.preview[0]).toMatchObject({ fullName: 'Jane Wanjiku', phone: p1, plan: planName, balance: -1500, serviceType: 'pppoe', customFields: { block: 'Block A' } });
    expect((await ctx.admin.query('select count(*)::int n from customers where phone = $1', [p1])).rows[0].n).toBe(0);

    // A package map fixes the unknown name; a missing required mapping is refused up front.
    const fixed = await http().post('/imports/dry-run').set(auth(a.ownerToken)).send({ target: 'customers', headers, rows, mapping: { ...mapping, planMap: { 'gold 50m': planId } } }).expect(200);
    expect(fixed.body.willCreate).toBe(2);
    await http().post('/imports/dry-run').set(auth(a.ownerToken)).send({ target: 'customers', headers, rows, mapping: { columns: { fullName: 'Client Name' } } }).expect(422);
  });

  it('run: customers with services, paid-until, balances; RADIUS accepts paid users; re-import is a no-op; undo within 24 h', async () => {
    const [p1, p2, p3, p4] = [nextPhone(), nextPhone(), nextPhone(), nextPhone()];
    const [u1, u2] = [uniq('pppoe-a'), uniq('pppoe-b')];
    const headers = ['Name', 'Phone', 'Plan', 'Paid until', 'Username', 'Password', 'Static IP', 'Balance', 'ID', 'Tags'];
    const rows = [
      ['Paid Up', local(p1), planName, dmy(days(10)), u1, 'Paid-pw-1', '10.20.0.50', '300', 'X1', 'VIP; Estate A'],
      ['Lapsed', local(p2), planName, dmy(days(-3)), u2, 'Lapsed-pw', '', '(800)', 'X2', ''],
      ['No Service', local(p3), '', '', '', '', '', '', 'X3', ''],
      ['Bad Row', 'nope', '', '', '', '', '', '', 'X4', ''],
      ['Will Sign In', local(p4), '', '', '', '', '', '', 'X5', ''],
    ];
    const mapping = {
      columns: { fullName: 'Name', phone: 'Phone', plan: 'Plan', expiresAt: 'Paid until', username: 'Username', password: 'Password', framedIp: 'Static IP', balance: 'Balance', externalRef: 'ID', tags: 'Tags' },
      defaultNasId: nasId,
      sourceSystem: 'Splynx',
    };
    const run = await http().post('/imports').set(auth(a.ownerToken)).send({ target: 'customers', fileName: 'clients.xlsx', headers, rows, mapping }).expect(201);
    expect(run.body).toMatchObject({ status: 'completed', totalRows: 5, createdCount: 4, errorCount: 1, canUndo: true, sourceSystem: 'Splynx' });
    expect(run.body.errors).toEqual([{ row: 5, field: 'phone', message: '"nope" is not a Kenyan mobile number' }]);
    expect(ctx.queue.take('notifications', 'sms').filter((j) => [p1, p2, p3].some((p) => JSON.stringify(j).includes(p)))).toHaveLength(0);

    const paid = (await http().get('/customers').query({ search: 'X1' }).set(auth(a.ownerToken)).expect(200)).body.data[0];
    expect(paid).toMatchObject({ fullName: 'Paid Up', status: 'active', externalRef: 'X1', sourceSystem: 'Splynx', tags: ['vip', 'estate a'], subscriptionStatus: 'active' });
    const detail = (await http().get(`/customers/${paid.id}`).set(auth(a.ownerToken)).expect(200)).body;
    expect(detail.credit).toBe(300);
    expect(detail.serviceAccounts[0]).toMatchObject({ username: u1, type: 'pppoe', status: 'active' });

    const ok = await authorize(u1);
    expect(ok['control:Cleartext-Password']).toBe('Paid-pw-1');
    expect(ok['reply:Framed-IP-Address']).toBe('10.20.0.50');
    // Lapsed PPPoE: right password, walled to the pay page, no static IP.
    const walled = await authorize(u2);
    expect(walled['reply:Mikrotik-Group']).toBe('np-expired');
    expect(walled['reply:Framed-IP-Address']).toBeUndefined();

    const lapsed = (await http().get('/customers').query({ search: 'X2' }).set(auth(a.ownerToken)).expect(200)).body.data[0];
    expect(lapsed).toMatchObject({ status: 'expired', subscriptionStatus: 'expired' });
    const owed = (await http().get(`/customers/${lapsed.id}`).set(auth(a.ownerToken)).expect(200)).body;
    expect(owed.invoices).toEqual([expect.objectContaining({ amount: 800, status: 'open', description: 'Opening balance from Splynx' })]);

    const csv = await http().get(`/imports/${run.body.id}/errors.csv`).set(auth(a.ownerToken)).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('"5","Phone","""nope"" is not a Kenyan mobile number"');

    // Same file again: everything is already there.
    const again = await http().post('/imports').set(auth(a.ownerToken)).send({ target: 'customers', headers, rows, mapping }).expect(422);
    expect(again.body.error).toBe('NOTHING_TO_IMPORT');

    // Other ISPs can't see or undo the run.
    await http().get(`/imports/${run.body.id}`).set(auth(b.ownerToken)).expect(404);
    await http().post(`/imports/${run.body.id}/undo`).set(auth(b.ownerToken)).expect(404);

    // Undo keeps whoever has since used the system.
    const signedIn = (await http().get('/customers').query({ search: 'X5' }).set(auth(a.ownerToken)).expect(200)).body.data[0];
    await ctx.admin.query('update customers set last_login_at = now() where id = $1', [signedIn.id]);
    await http().post('/radius/accounting').set(HUB).send(rad({ 'Acct-Status-Type': 'Start', 'User-Name': u1, 'Acct-Session-Id': uniq('s'), 'NAS-IP-Address': nasIp })).expect(204);
    const undo = await http().post(`/imports/${run.body.id}/undo`).set(auth(a.ownerToken)).expect(200);
    expect(undo.body).toMatchObject({ status: 'undone', removed: 2, canUndo: false });
    expect(undo.body.kept.map((k: { reason: string }) => k.reason).sort()).toEqual(['has connected', 'has signed in']);
    expect((await ctx.admin.query('select count(*)::int n from customers where phone = any($1)', [[p2, p3]])).rows[0].n).toBe(0);
    expect((await ctx.admin.query('select count(*)::int n from service_accounts where username = $1', [u2])).rows[0].n).toBe(0);
    await http().post(`/imports/${run.body.id}/undo`).set(auth(a.ownerToken)).expect(200);
  });

  it('payment history: a read-only ledger matched by account, phone or old ID; importing twice adds nothing', async () => {
    const phone = nextPhone();
    const headers = ['Name', 'Phone', 'ID'];
    await http().post('/imports').set(auth(a.ownerToken)).send({ target: 'customers', headers, rows: [['History Holder', local(phone), 'H-77']], mapping: { columns: { fullName: 'Name', phone: 'Phone', externalRef: 'ID' }, sourceSystem: 'Splynx' } }).expect(201);
    const c = (await http().get('/customers').query({ search: 'H-77' }).set(auth(a.ownerToken)).expect(200)).body.data[0];

    const payHeaders = ['Customer', 'Amount', 'Date', 'Receipt'];
    const payRows = [
      ['H-77', 'KES 1,500', '05/11/2026', 'QK12ABC'],
      [c.accountNumber, '2000', '05/10/2026 09:30', 'QJ34DEF'],
      [local(phone), '1,000.00', '05/09/2026', ''],
      ['nobody-here', '100', '01/01/2026', ''],
    ];
    const mapping = { columns: { customer: 'Customer', amount: 'Amount', paidAt: 'Date', reference: 'Receipt' }, sourceSystem: 'Splynx' };
    const run = await http().post('/imports').set(auth(a.ownerToken)).send({ target: 'payments', headers: payHeaders, rows: payRows, mapping }).expect(201);
    expect(run.body).toMatchObject({ createdCount: 3, errorCount: 1 });
    const again = await http().post('/imports').set(auth(a.ownerToken)).send({ target: 'payments', headers: payHeaders, rows: payRows.slice(0, 3), mapping }).expect(201);
    expect(again.body).toMatchObject({ createdCount: 0, skippedCount: 3 });

    const detail = (await http().get(`/customers/${c.id}`).set(auth(a.ownerToken)).expect(200)).body;
    expect(detail.legacyPayments.map((p: { amount: number }) => p.amount)).toEqual([1500, 2000, 1000]);
    expect(detail.payments).toEqual([]);
    expect(detail.credit).toBe(0);

    await http().post(`/imports/${run.body.id}/undo`).set(auth(a.ownerToken)).expect(200);
    expect((await http().get(`/customers/${c.id}`).set(auth(a.ownerToken)).expect(200)).body.legacyPayments).toHaveLength(0);
  });

  it('saved mappings and permissions', async () => {
    const saved = await http().post('/imports/mappings').set(auth(a.ownerToken)).send({ name: 'Splynx export', target: 'customers', mapping: { columns: { fullName: 'Name' }, dateFormat: 'ymd' } }).expect(201);
    await http().post('/imports/mappings').set(auth(a.ownerToken)).send({ name: 'splynx EXPORT', target: 'customers', mapping: { columns: { fullName: 'Client' } } }).expect(201);
    const list = (await http().get('/imports/mappings').set(auth(a.ownerToken)).expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: saved.body.id, name: 'splynx EXPORT', mapping: { columns: { fullName: 'Client' }, dateFormat: 'dmy' } });
    expect((await http().get('/imports/mappings').set(auth(b.ownerToken)).expect(200)).body).toEqual([]);

    const support = await inviteStaff(ctx, a, 'tech_support');
    await http().post('/imports/dry-run').set(auth(support.token)).send({ target: 'customers', headers: ['Name'], rows: [['x']], mapping: {} }).expect(403);
    await http().post('/custom-fields').set(auth(support.token)).send({ entity: 'customer', label: 'X', type: 'text' }).expect(403);
  });
});
