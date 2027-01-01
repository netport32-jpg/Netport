import { Pool } from 'pg';
import {
  auth,
  createCustomer,
  createTestContext,
  inviteStaff,
  inviteStaffWithRoles,
  setupTenant,
  subscriberLogin,
  uniq,
  type TenantFixture,
  type TestContext,
} from './helpers';

describe('Access control (roles, tenant isolation, RBAC AND semantics)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  let customerA: { id: string; phone: string; accountNumber: string };
  let customerB: { id: string; phone: string; accountNumber: string };
  let subscriberA: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    customerA = await createCustomer(ctx, a, a.planId);
    customerB = await createCustomer(ctx, b, b.planId);
    subscriberA = await subscriberLogin(ctx, a, customerA.phone);
  });
  afterAll(async () => ctx?.close());

  describe('authentication', () => {
    it('rejects requests without a token, and forged tokens', async () => {
      await ctx.http().get('/customers').expect(401);
      await ctx.http().get('/customers').set(auth(a.ownerEmail)).expect(401);
      await ctx.http().get('/customers').set(auth('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad')).expect(401);
    });

    it('rejects a wrong staff password', async () => {
      const res = await ctx.http().post('/auth/staff/login').send({ email: a.ownerEmail, password: 'not-the-password-1', tenantSlug: a.slug });
      expect(res.status).toBe(401);
    });

    it('rejects a wrong OTP code and never accepts a fixed code', async () => {
      await ctx.http().post('/auth/otp/request').set('X-Tenant-Slug', a.slug).send({ identifier: customerA.phone }).expect(200);
      const real = await ctx.sms.codeFor(customerA.phone);
      const wrong = real === '123456' ? '654321' : '123456';
      await ctx.http().post('/auth/otp/verify').set('X-Tenant-Slug', a.slug).send({ identifier: customerA.phone, code: wrong }).expect(400);
    });

    it('an OTP from tenant A cannot sign in on tenant B', async () => {
      await ctx.http().post('/auth/otp/request').set('X-Tenant-Slug', a.slug).send({ identifier: customerA.phone }).expect(200);
      const code = await ctx.sms.codeFor(customerA.phone);
      await ctx.http().post('/auth/otp/verify').set('X-Tenant-Slug', b.slug).send({ identifier: customerA.phone, code }).expect(400);
    });

    it('session payload routes each principal to its own home', async () => {
      const staff = await ctx.http().get('/auth/me').set(auth(a.ownerToken)).expect(200);
      expect(staff.body.role).toBe('staff');
      expect(staff.body.tenant.slug).toBe(a.slug);
      const sub = await ctx.http().get('/auth/me').set(auth(subscriberA)).expect(200);
      expect(sub.body.role).toBe('subscriber');
      expect(sub.body.user.accountNumber).toBe(customerA.accountNumber);
    });
  });

  describe('wrong principal type is denied', () => {
    it('subscriber cannot call staff APIs', async () => {
      const res = await ctx.http().get('/customers').set(auth(subscriberA)).expect(403);
      expect(res.body.error).toBe('WRONG_PRINCIPAL');
      await ctx.http().get('/payments').set(auth(subscriberA)).expect(403);
      await ctx.http().get('/staff').set(auth(subscriberA)).expect(403);
    });

    it('staff cannot call platform-owner or subscriber APIs', async () => {
      const res = await ctx.http().get('/platform/tenants').set(auth(a.ownerToken)).expect(403);
      expect(res.body.error).toBe('WRONG_PRINCIPAL');
      await ctx.http().get('/me/subscription').set(auth(a.ownerToken)).expect(403);
    });

    it('subscriber cannot call platform APIs', async () => {
      await ctx.http().get('/platform/metrics').set(auth(subscriberA)).expect(403);
    });
  });

  describe('tenant isolation', () => {
    it('tenant A staff cannot read tenant B customers', async () => {
      await ctx.http().get(`/customers/${customerB.id}`).set(auth(a.ownerToken)).expect(404);
      const list = await ctx.http().get('/customers').set(auth(a.ownerToken)).query({ limit: 100 }).expect(200);
      const ids = (list.body.data as { id: string; ispId: string }[]).map((c) => c.id);
      expect(ids).toContain(customerA.id);
      expect(ids).not.toContain(customerB.id);
      expect((list.body.data as { ispId: string }[]).every((c) => c.ispId === a.tenantId)).toBe(true);
    });

    it('tenant A staff cannot modify tenant B customers', async () => {
      await ctx.http().patch(`/customers/${customerB.id}`).set(auth(a.ownerToken)).send({ fullName: 'Hijacked' }).expect(404);
      await ctx.http().patch(`/customers/${customerB.id}/status`).set(auth(a.ownerToken)).send({ status: 'suspended' }).expect(404);
    });

    it('the X-Tenant-Slug header cannot switch an authenticated staff member into another tenant', async () => {
      const list = await ctx.http().get('/customers').set(auth(a.ownerToken)).set('X-Tenant-Slug', b.slug).expect(200);
      expect((list.body.data as { id: string }[]).map((c) => c.id)).not.toContain(customerB.id);
    });

    it('tenant A staff cannot sign in to tenant B', async () => {
      const res = await ctx
        .http()
        .post('/auth/staff/login')
        .send({ email: a.ownerEmail, password: 'Correct-Horse-Battery-9', tenantSlug: b.slug });
      expect(res.status).toBe(401);
    });

    it('row-level security hides other tenants even for unscoped SQL', async () => {
      const app = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
      try {
        const client = await app.connect();
        try {
          await client.query('begin');
          await client.query(`select set_config('app.tenant_id', $1, true)`, [a.tenantId]);
          const { rows } = await client.query<{ tenant_id: string }>('select tenant_id from customers');
          expect(rows.length).toBeGreaterThan(0);
          expect(rows.every((r) => r.tenant_id === a.tenantId)).toBe(true);
          await client.query('rollback');
          const none = await client.query('select count(*)::int as n from customers');
          expect(none.rows[0].n).toBe(0);
        } finally {
          client.release();
        }
      } finally {
        await app.end();
      }
    });
  });

  describe('RBAC uses AND semantics', () => {
    it('customer service cannot view payments', async () => {
      const cs = await inviteStaff(ctx, a, 'customer_service');
      const res = await ctx.http().get('/payments').set(auth(cs.token)).expect(403);
      expect(res.body.error).toBe('MISSING_PERMISSION');
      await ctx.http().get('/customers').set(auth(cs.token)).expect(200);
    });

    it('holding one of two required permissions is not enough', async () => {
      const perms = await ctx.http().get('/roles').set(auth(a.ownerToken)).expect(200);
      const source = (perms.body.data as { id: string; slug: string }[]).find((r) => r.slug === 'accounting')!;
      const role = await ctx
        .http()
        .post('/roles/clone')
        .set(auth(a.ownerToken))
        .send({ sourceRoleId: source.id, name: uniq('ViewOnly'), description: 'payments.view only' })
        .expect(201);
      await ctx.http().put(`/roles/${role.body.id}/permissions`).set(auth(a.ownerToken)).send({ permissions: ['payments.view'] }).expect(200);
      const viewer = await inviteStaffWithRoles(ctx, a, [role.body.id]);

      await ctx.http().get('/payments').set(auth(viewer.token)).expect(200);
      const exp = await ctx.http().get('/payments/export.csv').set(auth(viewer.token)).expect(403);
      expect(exp.body.error).toBe('MISSING_PERMISSION');
    });

    it('staff cannot grant permissions they do not hold', async () => {
      const roles = await ctx.http().get('/roles').set(auth(a.ownerToken)).expect(200);
      const superAdmin = (roles.body.data as { id: string; slug: string }[]).find((r) => r.slug === 'super_admin')!;
      const cs = await inviteStaff(ctx, a, 'customer_service');
      await ctx
        .http()
        .post('/staff/invite')
        .set(auth(cs.token))
        .send({ fullName: 'Escalator', email: `${uniq('esc')}@example.test`, roleIds: [superAdmin.id] })
        .expect(403);
    });
  });
});
