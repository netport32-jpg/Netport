import { auth, createCustomer, createTestContext, inviteStaff, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

/**
 * Packages (§5.2), who sees them (§21) and how service usernames are made (§24): the rules hold on
 * every path — subscriber app, portal, payment initiation and staff preview.
 */
describe('Packages, visibility and username policy', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  const created: Record<string, string> = {};

  const createPlan = async (body: Record<string, unknown>) => {
    const res = await ctx.http().post('/plans').set(auth(t.ownerToken)).send(body);
    if (res.status !== 201) console.error('createPlan', res.status, JSON.stringify(res.body));
    expect(res.status).toBe(201);
    return res.body as { id: string } & Record<string, unknown>;
  };
  const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: 1500 });
    created.vip = (await createPlan({ name: 'VIP Fibre', speedMbps: 50, price: 6000, visibility: 'segment', visibilityRules: { tags: ['vip'] } })).id;
    created.quote = (await createPlan({ name: 'Custom Quote', speedMbps: 100, price: 20000, visibility: 'allowlist' })).id;
    created.legacy = (await createPlan({ name: 'Legacy 5', speedMbps: 5, price: 800, visibility: 'grandfathered' })).id;
    created.agentOnly = (await createPlan({ name: 'Agent 3h', kind: 'hotspot', speedMbps: 5, price: 30, validity: { unit: 'hours', value: 3 }, visibleOn: ['reseller'] })).id;
  });
  afterAll(async () => ctx?.close());

  describe('package model', () => {
    it('stores validity, upload, burst, data cap and FUP; derives billing days', async () => {
      const p = await createPlan({
        name: 'Weekly Turbo',
        speedMbps: 10,
        uploadMbps: 5,
        burst: { downMbps: 20, upMbps: 10, thresholdPct: 75, seconds: 16 },
        price: 450,
        validity: { unit: 'days', value: 7 },
        dataCapMb: 50_000,
        fupMbps: 2,
        timeWindow: { start: '06:00', end: '23:00' },
        badge: 'Best value',
      });
      expect(p).toMatchObject({ uploadMbps: 5, validity: { unit: 'days', value: 7 }, billingCycleDays: 7, dataCapMb: 50_000, fupMbps: 2, badge: 'Best value' });
      created.weekly = p.id;
    });

    it.each([
      [{ burst: { downMbps: 5, upMbps: 20, thresholdPct: 75, seconds: 16 } }, 'burst'],
      [{ fupMbps: 2 }, 'fupMbps'],
      [{ dataCapMb: 1000, fupMbps: 10 }, 'fupMbps'],
      [{ visibility: 'segment' }, 'visibilityRules'],
      [{ timeWindow: { start: '06:00', end: '06:00' } }, 'timeWindow'],
    ])('rejects inconsistent packages %#', async (extra, field) => {
      const res = await ctx.http().post('/plans').set(auth(t.ownerToken)).send({ name: uniq('Bad'), speedMbps: 10, price: 100, ...extra });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(field);
    });

    it('checks a patch against the stored package (FUP above speed via patch is refused)', async () => {
      const res = await ctx.http().patch(`/plans/${created.weekly}`).set(auth(t.ownerToken)).send({ fupMbps: 15 });
      expect(res.status).toBe(400);
    });
  });

  describe('visibility', () => {
    let customer: { id: string; phone: string };
    let token: string;

    beforeAll(async () => {
      customer = await createCustomer(ctx, t, t.planId);
      token = await subscriberLogin(ctx, t, customer.phone);
    });

    const subscriberCatalog = async () => (await ctx.http().get('/plans').set(auth(token)).expect(200)).body.data as { id: string; name: string; isCurrent: boolean; serviceProfile?: unknown; visibilityRules?: unknown }[];

    it('subscribers see public app packages plus their own, never targeting details', async () => {
      const rows = await subscriberCatalog();
      expect(names(rows)).toEqual(['Home 10', 'Weekly Turbo']);
      expect(rows.find((r) => r.id === t.planId)?.isCurrent).toBe(true);
      expect(rows[0]).not.toHaveProperty('serviceProfile');
      expect(rows[0]).not.toHaveProperty('visibilityRules');
    });

    it('a tag opens a segment package; tags are normalised', async () => {
      const res = await ctx.http().patch(`/customers/${customer.id}`).set(auth(t.ownerToken)).send({ tags: ['VIP', 'vip', 'estate a'] }).expect(200);
      expect(res.body.tags).toEqual(['vip', 'estate a']);
      expect(names(await subscriberCatalog())).toContain('VIP Fibre');
    });

    it('allowlist packages appear only for listed customers', async () => {
      expect(names(await subscriberCatalog())).not.toContain('Custom Quote');
      await ctx.http().put(`/plans/${created.quote}/allowlist`).set(auth(t.ownerToken)).send({ customerIds: [customer.id] }).expect(200);
      expect(names(await subscriberCatalog())).toContain('Custom Quote');
      const list = await ctx.http().get(`/plans/${created.quote}/allowlist`).set(auth(t.ownerToken)).expect(200);
      expect(JSON.stringify(list.body)).toContain(customer.id);
    });

    it('per-customer overrides: "only" curates the list, "hide" removes one; current package stays renewable', async () => {
      await ctx.http().put(`/customers/${customer.id}/plan-overrides`).set(auth(t.ownerToken)).send({ only: [created.weekly], hide: [] }).expect(200);
      expect(names(await subscriberCatalog())).toEqual(['Home 10', 'Weekly Turbo']);
      await ctx.http().put(`/customers/${customer.id}/plan-overrides`).set(auth(t.ownerToken)).send({ only: [], hide: [created.weekly] }).expect(200);
      const rows = names(await subscriberCatalog());
      expect(rows).not.toContain('Weekly Turbo');
      expect(rows).toContain('Home 10');
      const got = await ctx.http().get(`/customers/${customer.id}/plan-overrides`).set(auth(t.ownerToken)).expect(200);
      expect(got.body).toEqual({ only: [], hide: [created.weekly] });
    });

    it('staff "view catalogue as" matches the subscriber view, per channel', async () => {
      const app = await ctx.http().get(`/customers/${customer.id}/catalog?channel=app`).set(auth(t.ownerToken)).expect(200);
      expect(names(app.body.data)).toEqual(names(await subscriberCatalog()));
      const reseller = await ctx.http().get(`/customers/${customer.id}/catalog?channel=reseller`).set(auth(t.ownerToken)).expect(200);
      expect(names(reseller.body.data)).toContain('Agent 3h');
    });

    it('the portal shows public portal packages only', async () => {
      const res = await ctx.http().get('/public/plans').set('X-Tenant-Slug', t.slug).expect(200);
      expect(names(res.body.data)).toEqual(['Home 10', 'Weekly Turbo']);
      expect(res.body.data[0]).not.toHaveProperty('serviceProfile');
    });

    it('a hidden package cannot be bought by calling the payment API directly', async () => {
      const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('idem-legacy'), planId: created.legacy });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('PACKAGE_NOT_AVAILABLE');
      const quote = await ctx.http().get(`/me/plan-change/quote?planId=${created.legacy}`).set(auth(token));
      expect([403, 404]).toContain(quote.status);
    });

    it('a visible package can be bought', async () => {
      const res = await ctx.http().post('/payments/initiate').set(auth(token)).send({ idempotencyKey: uniq('idem-vip'), planId: created.vip });
      expect(res.status).toBe(201);
    });

    it('other tenants cannot see or target these packages', async () => {
      const other = await setupTenant(ctx);
      const res = await ctx.http().put(`/plans/${created.quote}/allowlist`).set(auth(other.ownerToken)).send({ customerIds: [] });
      expect(res.status).toBe(404);
      const pub = await ctx.http().get('/public/plans').set('X-Tenant-Slug', other.slug).expect(200);
      expect(names(pub.body.data)).toEqual(['Home 10']);
    });
  });

  describe('username policy', () => {
    let nasId: string;

    beforeAll(async () => {
      const { rows } = await ctx.admin.query(
        `insert into nas_devices (tenant_id, name, host, api_username, api_password_enc) values ($1, 'core', '10.0.0.9', 'api', 'x') returning id`,
        [t.tenantId],
      );
      nasId = rows[0].id;
    });

    it('validates patterns and previews samples without consuming the sequence', async () => {
      const bad = await ctx.http().put('/tenant/service-policies').set(auth(t.ownerToken)).send({
        usernames: { pppoe: { pattern: '{first_name}', prefix: '', passwordMode: 'alnum', passwordLength: 8 }, hotspot: { pattern: '{phone}', prefix: '', passwordMode: 'numeric', passwordLength: 6 } },
      });
      expect(bad.status).toBe(400);
      const preview = await ctx
        .http()
        .post('/tenant/service-policies/username-preview')
        .set(auth(t.ownerToken))
        .send({ type: 'pppoe', policy: { pattern: '{prefix}{seq:4}', prefix: 'KAS', passwordMode: 'numeric', passwordLength: 6 } })
        .expect(201);
      expect(preview.body.samples.map((s: { username: string }) => s.username)).toEqual(['KAS0001', 'KAS0002', 'KAS0003']);
      expect(preview.body.samples[0].password).toMatch(/^\d{6}$/);
    });

    it('generates usernames from the saved policy, sequentially and uniquely', async () => {
      await ctx
        .http()
        .put('/tenant/service-policies')
        .set(auth(t.ownerToken))
        .send({
          usernames: {
            pppoe: { pattern: '{prefix}{seq:4}', prefix: 'KAS', passwordMode: 'numeric', passwordLength: 6 },
            hotspot: { pattern: '{phone}', prefix: '', passwordMode: 'numeric', passwordLength: 6 },
          },
        })
        .expect(200);
      const made: string[] = [];
      for (let i = 0; i < 2; i++) {
        const c = await createCustomer(ctx, t, t.planId);
        const res = await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId, type: 'pppoe' }).expect(201);
        expect(res.body.generatedPassword).toMatch(/^\d{6}$/);
        made.push(res.body.username);
      }
      expect(made).toEqual(['KAS0001', 'KAS0002']);
    });

    it('a {phone} pattern used twice gets a suffix instead of a duplicate', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      const a = await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId, type: 'hotspot' }).expect(201);
      const b = await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId, type: 'hotspot' }).expect(201);
      expect(a.body.username).toBe(`0${c.phone.slice(3)}`);
      expect(b.body.username).toBe(`${a.body.username}-2`);
    });

    it('a typed username already in use is a clear conflict', async () => {
      const c = await createCustomer(ctx, t, t.planId);
      const res = await ctx.http().post('/network/service-accounts').set(auth(t.ownerToken)).send({ customerId: c.id, nasId, type: 'pppoe', username: 'KAS0001', password: 'secret12' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('USERNAME_TAKEN');
    });
  });

  describe('plan-change policy', () => {
    it('only the owner may allow immediate downgrades', async () => {
      const admin = await inviteStaff(ctx, t, 'super_admin');
      const res = await ctx.http().put('/tenant/service-policies').set(auth(admin.token)).send({ planChange: { upgrade: 'prorate_now', downgrade: 'restart_now' } });
      expect([403]).toContain(res.status);
      const ok = await ctx.http().put('/tenant/service-policies').set(auth(t.ownerToken)).send({ planChange: { upgrade: 'prorate_now', downgrade: 'restart_now' } }).expect(200);
      expect(ok.body.planChange).toEqual({ upgrade: 'prorate_now', downgrade: 'restart_now' });
    });
  });
});
