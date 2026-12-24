import {
  auth,
  createCustomer,
  createTestContext,
  nextPhone,
  setupTenant,
  subscriberLogin,
  uniq,
  type TenantFixture,
  type TestContext,
} from './helpers';

const DAY = 86_400_000;

describe('Marketing growth (vouchers, referrals, broadcasts)', () => {
  let ctx: TestContext;
  let t: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx, { planPrice: 2000 });
  });
  afterAll(async () => ctx?.close());

  describe('voucher redemption concurrency', () => {
    it('honours maxRedemptions under parallel checkouts (row lock)', async () => {
      const code = `FULL${uniq('').slice(0, 8).toUpperCase()}`;
      const from = new Date(Date.now() - DAY).toISOString();
      const until = new Date(Date.now() + 7 * DAY).toISOString();
      await ctx
        .http()
        .post('/vouchers')
        .set(auth(t.ownerToken))
        .send({
          code,
          type: 'full',
          assignmentScope: 'public',
          maxRedemptions: 1,
          maxPerUser: 1,
          validFrom: from,
          validUntil: until,
        })
        .expect(201);

      const customers = await Promise.all([
        createCustomer(ctx, t, t.planId),
        createCustomer(ctx, t, t.planId),
        createCustomer(ctx, t, t.planId),
        createCustomer(ctx, t, t.planId),
      ]);
      const tokens = await Promise.all(customers.map((c) => subscriberLogin(ctx, t, c.phone)));

      const results = await Promise.all(
        tokens.map((token, i) =>
          ctx
            .http()
            .post('/payments/initiate')
            .set(auth(token))
            .send({ idempotencyKey: uniq(`v-${i}-`), planId: t.planId, voucherCode: code })
            .then((res) => ({ status: res.status, body: res.body as { provider?: string; status?: string; error?: string } })),
        ),
      );

      const settled = results.filter((r) => r.status < 400 && r.body.provider === 'voucher' && r.body.status === 'success');
      const rejected = results.filter((r) => r.status >= 400);
      expect(settled).toHaveLength(1);
      expect(rejected.length).toBeGreaterThanOrEqual(3);

      const { rows } = await ctx.admin.query(
        `select status from voucher_redemptions vr
         join vouchers v on v.id = vr.voucher_id
         where v.tenant_id = $1 and upper(v.code) = $2`,
        [t.tenantId, code.toUpperCase()],
      );
      const appliedOrReserved = rows.filter((r: { status: string }) => r.status === 'applied' || r.status === 'reserved');
      expect(appliedOrReserved).toHaveLength(1);
      expect(appliedOrReserved[0].status).toBe('applied');
    });
  });

  describe('referral fraud rules', () => {
    beforeAll(async () => {
      const startsAt = new Date(Date.now() - DAY).toISOString();
      await ctx
        .http()
        .put('/referrals/program')
        .set(auth(t.ownerToken))
        .send({
          name: 'Refer a friend',
          isActive: true,
          rewardType: 'credit',
          rewardValue: 500,
          minQualifyingPlanIds: [],
          maxReferralsPerMonth: 10,
          qualifyingPaymentCount: 1,
          startsAt,
          endsAt: null,
        })
        .expect(200);
    });

    it('blocks codes for customers newer than the wait the ISP set', async () => {
      await ctx.admin.query(`update referral_programs set referrer_min_days = 30 where tenant_id = $1`, [t.tenantId]);
      const young = await createCustomer(ctx, t, t.planId);
      await ctx.admin.query(`update customers set status = 'active', created_at = now() - interval '5 days' where id = $1`, [young.id]);
      const token = await subscriberLogin(ctx, t, young.phone);
      const res = await ctx.http().get('/me/referrals/code').set(auth(token));
      expect(res.status).toBe(422);
      expect(res.body.error).toBe('REFERRER_TOO_NEW');
    });

    it('rejects attribution when invitee phone is already a customer', async () => {
      const referrer = await createCustomer(ctx, t, t.planId);
      await ctx.admin.query(
        `update customers set status = 'active', created_at = now() - interval '45 days' where id = $1`,
        [referrer.id],
      );
      const token = await subscriberLogin(ctx, t, referrer.phone);
      const codeRes = await ctx.http().get('/me/referrals/code').set(auth(token)).expect(200);
      const code = codeRes.body.code as string;

      const existing = await createCustomer(ctx, t, t.planId);
      const attr = await ctx
        .http()
        .post('/public/referrals/attribute')
        .set('X-Tenant-Slug', t.slug)
        .send({ code, phone: existing.phone, name: 'Already Here' });
      expect(attr.status).toBe(201);
      expect(attr.body).toEqual({ ok: false, error: expect.stringMatching(/already belongs to a customer/i) });
    });

    it('rejects self-referral attribution', async () => {
      const referrer = await createCustomer(ctx, t, t.planId);
      await ctx.admin.query(
        `update customers set status = 'active', created_at = now() - interval '60 days' where id = $1`,
        [referrer.id],
      );
      const token = await subscriberLogin(ctx, t, referrer.phone);
      const codeRes = await ctx.http().get('/me/referrals/code').set(auth(token)).expect(200);
      const attr = await ctx
        .http()
        .post('/public/referrals/attribute')
        .set('X-Tenant-Slug', t.slug)
        .send({ code: codeRes.body.code, phone: referrer.phone, name: 'Me' });
      expect(attr.body).toEqual({ ok: false, error: expect.stringMatching(/own referral/i) });
    });

    it('accepts attribution for a brand-new phone', async () => {
      const referrer = await createCustomer(ctx, t, t.planId);
      await ctx.admin.query(
        `update customers set status = 'active', created_at = now() - interval '90 days' where id = $1`,
        [referrer.id],
      );
      const token = await subscriberLogin(ctx, t, referrer.phone);
      const codeRes = await ctx.http().get('/me/referrals/code').set(auth(token)).expect(200);
      const attr = await ctx
        .http()
        .post('/public/referrals/attribute')
        .set('X-Tenant-Slug', t.slug)
        .send({ code: codeRes.body.code, phone: nextPhone(), name: 'New Friend' })
        .expect(201);
      expect(attr.body).toEqual({ ok: true });
    });
  });

  describe('broadcast SMS sender honesty', () => {
    it('delivers in-app but marks SMS failed when no sender is configured', async () => {
      await createCustomer(ctx, t, t.planId);
      const res = await ctx
        .http()
        .post('/broadcasts')
        .set(auth(t.ownerToken))
        .send({
          type: 'system',
          title: 'Network maintenance',
          body: 'We will be upgrading routers tonight.',
          segment: 'all',
          channels: ['in_app', 'sms'],
        })
        .expect(201);
      expect(res.body.smsStatus).toBe('failed');
      expect(res.body.smsError).toMatch(/sender/i);
      expect(res.body.channels).toEqual(expect.arrayContaining(['in_app', 'sms']));
      expect(res.body.recipientCount).toBeGreaterThan(0);

      const smsJobs = ctx.queue.jobs.filter((j) => j.name === 'sms' && (typeof j.data.message === 'string' ? j.data.message : '').includes('Network maintenance'));
      expect(smsJobs).toHaveLength(0);
    });

    it('queues SMS when a sender ID is configured', async () => {
      await createCustomer(ctx, t, t.planId);
      await ctx.admin.query(`update tenant_settings set sms_sender_id = 'NETPORT' where tenant_id = $1`, [t.tenantId]);
      const res = await ctx
        .http()
        .post('/broadcasts')
        .set(auth(t.ownerToken))
        .send({
          type: 'outage',
          title: 'Outage notice',
          body: 'Service restored in Kilimani.',
          segment: 'all',
          channels: ['sms'],
        })
        .expect(201);
      expect(res.body.smsStatus).toBe('queued');
      expect(res.body.smsError).toBeNull();
      const smsJobs = ctx.queue.jobs.filter((j) => j.name === 'sms' && (typeof j.data.message === 'string' ? j.data.message : '').includes('Outage notice'));
      expect(smsJobs.length).toBeGreaterThan(0);
    });
  });
});
