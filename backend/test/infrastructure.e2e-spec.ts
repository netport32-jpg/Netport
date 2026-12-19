import { pathLengthM } from '../src/infrastructure/infrastructure.service';
import { auth, createCustomer, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

/** Network map, equipment register, customer devices and agent sales. */
describe('Network map, equipment and agent sales (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  const today = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(() => ctx.close());

  it('measures drawn routes in metres', () => {
    // ~1.11 km per 0.01° of latitude.
    expect(pathLengthM([[-1.2, 36.8], [-1.21, 36.8]])).toBeGreaterThan(1100);
    expect(pathLengthM([[-1.2, 36.8], [-1.21, 36.8]])).toBeLessThan(1125);
  });

  it('draws splitters and fibre routes, counts free ports, and keeps ISPs apart', async () => {
    const olt = await ctx.http().post('/network/map/nodes').set(auth(a.ownerToken)).send({ kind: 'olt', name: 'OLT Ruaka', latitude: -1.2, longitude: 36.8 }).expect(201);
    const sp = await ctx.http().post('/network/map/nodes').set(auth(a.ownerToken)).send({ kind: 'splitter', name: 'SP-01', latitude: -1.205, longitude: 36.8, ports: 8, portsUsed: 3 }).expect(201);
    await ctx.http().post('/network/map/nodes').set(auth(a.ownerToken)).send({ kind: 'splitter', name: 'bad', latitude: -1.2, longitude: 36.8, ports: 4, portsUsed: 6 }).expect(400);
    await ctx.http().post('/network/map/nodes').set(auth(a.ownerToken)).send({ kind: 'pole', name: 'bad', latitude: 95, longitude: 36.8 }).expect(400);
    const route = await ctx
      .http()
      .post('/network/map/routes')
      .set(auth(a.ownerToken))
      .send({ name: 'Feeder 1', kind: 'distribution', cores: 24, path: [[-1.2, 36.8], [-1.205, 36.8]], fromNodeId: olt.body.id, toNodeId: sp.body.id })
      .expect(201);
    expect(route.body.lengthM).toBeGreaterThan(500);

    // Another ISP's node can't be linked, edited or seen.
    await ctx.http().post('/network/map/routes').set(auth(b.ownerToken)).send({ name: 'x', kind: 'drop', path: [[-1.2, 36.8], [-1.3, 36.8]], fromNodeId: olt.body.id }).expect(404);
    await ctx.http().patch(`/network/map/nodes/${sp.body.id}`).set(auth(b.ownerToken)).send({ name: 'mine' }).expect(404);
    expect((await ctx.http().get('/network/map').set(auth(b.ownerToken)).expect(200)).body.nodes).toEqual([]);

    await ctx.http().patch(`/network/map/routes/${route.body.id}`).set(auth(a.ownerToken)).send({ status: 'damaged' }).expect(200);
    const map = await ctx.http().get('/network/map').set(auth(a.ownerToken)).expect(200);
    expect(map.body.nodes).toHaveLength(2);
    expect(map.body.totals).toMatchObject({ splitterPortsFree: 5, damaged: 1 });
    expect(map.body.totals.fibreM).toBe(route.body.lengthM);
  });

  it('tracks equipment from the store to a customer, with unique serials', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    const item = await ctx.http().post('/network/equipment').set(auth(a.ownerToken)).send({ kind: 'onu', model: 'Huawei HG8145V5', serial: 'abc123', mac: 'aa-bb-cc-dd-ee-ff', costKes: 3500 }).expect(201);
    expect(item.body).toMatchObject({ serial: 'ABC123', mac: 'AA:BB:CC:DD:EE:FF', status: 'in_stock' });
    const dup = await ctx.http().post('/network/equipment').set(auth(a.ownerToken)).send({ kind: 'onu', model: 'x', serial: 'ABC123' });
    expect({ status: dup.status, error: dup.body.error }).toEqual({ status: 422, error: 'EQUIPMENT_SERIAL_TAKEN' });
    // The same serial is fine at another ISP.
    await ctx.http().post('/network/equipment').set(auth(b.ownerToken)).send({ kind: 'onu', model: 'x', serial: 'ABC123' }).expect(201);

    const noPlace = await ctx.http().patch(`/network/equipment/${item.body.id}`).set(auth(a.ownerToken)).send({ status: 'installed', customerId: null, siteId: null });
    expect(noPlace.body.error).toBe('EQUIPMENT_PLACE_REQUIRED');
    await ctx.http().patch(`/network/equipment/${item.body.id}`).set(auth(a.ownerToken)).send({ status: 'installed', customerId: c.id }).expect(200);
    const list = await ctx.http().get('/network/equipment').query({ search: 'jane' }).set(auth(a.ownerToken)).expect(200);
    expect(list.body.data[0]).toMatchObject({ id: item.body.id, customerName: 'Jane Subscriber', status: 'installed' });
    expect(list.body.summary.installed).toEqual({ count: 1, valueKes: 3500 });

    // Another ISP's customer can't be referenced.
    const cb = await createCustomer(ctx, b, b.planId);
    await ctx.http().patch(`/network/equipment/${item.body.id}`).set(auth(a.ownerToken)).send({ customerId: cb.id }).expect(404);
  });

  it('lists customer routers with a status summary and search', async () => {
    const c = await createCustomer(ctx, a, a.planId);
    await ctx.http().put(`/customers/${c.id}/router`).set(auth(a.ownerToken)).send({ vendor: 'tplink', model: 'Archer C6', serial: 'TP-778899', adapter: 'none' }).expect(200);
    const r = await ctx.http().get('/network/routers').query({ search: 'TP-7788' }).set(auth(a.ownerToken)).expect(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ model: 'Archer C6', accountNumber: c.accountNumber });
    expect(r.body.summary.unknown).toBeGreaterThanOrEqual(1);
  });

  it('reports agent sales per package: given, used by customers, unsold and money', async () => {
    const { rows: [rs] } = await ctx.admin.query<{ id: string }>(
      `insert into resellers (tenant_id, name, phone, account_ref) values ($1, 'Mama Mboga Shop', '254700111222', 'AG1') returning id`,
      [a.tenantId],
    );
    const { rows: [batch] } = await ctx.admin.query<{ id: string }>(
      `insert into access_voucher_batches (tenant_id, name, plan_id, quantity, face_value, reseller_id, created_by_type, code_style) values ($1, 'B1', $2, 4, 50, $3, 'staff', '{"charset":"digits","length":8,"prefix":""}') returning id`,
      [a.tenantId, a.planId, rs.id],
    );
    for (let i = 1; i <= 4; i++) {
      await ctx.admin.query(
        `insert into access_vouchers (tenant_id, batch_id, serial, code_hash, code_enc, code_last3, reseller_id, status, first_used_at)
         values ($1, $2, $3, $4, 'x', '123', $5, $6, $7)`,
        [a.tenantId, batch.id, i, `h${i}${Date.now()}`, rs.id, i <= 3 ? 'active' : 'unused', i <= 3 ? new Date() : null],
      );
    }
    await ctx.admin.query(`insert into reseller_wallet_ledger (tenant_id, reseller_id, amount, kind, created_by_type) values ($1, $2, -160, 'batch_purchase', 'staff')`, [a.tenantId, rs.id]);

    const r = await ctx.http().get('/analytics/agents').query({ from: today(), to: today() }).set(auth(a.ownerToken)).expect(200);
    const ag = r.body.agents.find((x: { id: string }) => x.id === rs.id);
    expect(ag).toMatchObject({ given: 4, used: 3, usedValue: 150, unsold: 1, unsoldValue: 50, paidToYou: 160 });
    expect(ag.packages[0]).toMatchObject({ given: 4, used: 3, unsold: 1 });
    expect(r.body.series.reduce((n: number, s: { used: number }) => n + s.used, 0)).toBe(3);
    expect((await ctx.http().get('/analytics/agents').query({ from: today(), to: today() }).set(auth(b.ownerToken)).expect(200)).body.agents).toEqual([]);
  });
});
