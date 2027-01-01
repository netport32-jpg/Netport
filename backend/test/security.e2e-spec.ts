import {
  auth,
  createTestContext,
  enrollTotp,
  inviteStaff,
  nextTotp,
  PASSWORD,
  setupTenant,
  staffLogin,
  stepUp,
  tokenFromEmail,
  totpSecrets,
  type TenantFixture,
  type TestContext,
} from './helpers';
import { hashPassword } from '../src/auth/passwords';

/** MASTER_PLAN §7.3: two-step sign-in, email-first workspaces, step-up, devices. */
// Codes are time-based: a few tests wait for the next 30 s step rather than reuse one.
jest.setTimeout(120_000);

describe('Staff sign-in security (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
  });
  afterAll(() => ctx.close());

  const login = (body: Record<string, unknown>) => ctx.http().post('/auth/staff/login').send({ password: PASSWORD, ...body });
  const expireStepUp = (token: string) => {
    const sid = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sid as string;
    return ctx.admin.query(`update sessions set step_up_at = now() - interval '10 minutes' where id = $1`, [sid]);
  };

  // Wrong codes count towards the account lock too; each test starts with an unlocked account.
  beforeEach(() => ctx.admin.query(`update staff_users set failed_login_count = 0, locked_until = null`));

  it('asks an enrolled owner for their code, refuses wrong and replayed codes, and counts attempts', async () => {
    const first = await login({ email: a.ownerEmail, tenantSlug: a.slug }).expect(200);
    expect(first.body).toMatchObject({ step: 'mfa', methods: expect.arrayContaining(['totp', 'recovery']) });
    expect(first.body.accessToken).toBeUndefined();
    expect(first.headers['set-cookie']).toBeUndefined();

    const wrong = await ctx.http().post('/auth/login/mfa').send({ challenge: first.body.challenge, proof: { method: 'totp', code: '000000' } });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error).toBe('MFA_INVALID');

    const secret = totpSecrets.get(a.ownerEmail)!;
    const code = nextTotp(secret);
    const ok = await ctx.http().post('/auth/login/mfa').send({ challenge: first.body.challenge, proof: { method: 'totp', code } }).expect(200);
    expect(ok.body.accessToken).toBeTruthy();
    expect(ok.body.security).toMatchObject({ mfaEnrolled: true, mfaRequired: true, mfaSetupBy: null });

    // The challenge is single-use, and the same code can't sign in again.
    await ctx.http().post('/auth/login/mfa').send({ challenge: first.body.challenge, proof: { method: 'totp', code } }).expect(401);
    const again = await login({ email: a.ownerEmail, tenantSlug: a.slug }).expect(200);
    const replay = await ctx.http().post('/auth/login/mfa').send({ challenge: again.body.challenge, proof: { method: 'totp', code } });
    expect(replay.status).toBe(401);

    // Five wrong answers burn the challenge.
    for (let i = 0; i < 4; i++) {
      await ctx.http().post('/auth/login/mfa').send({ challenge: again.body.challenge, proof: { method: 'totp', code: '111111' } }).expect(401);
    }
    // Even a right code is refused now (the limit is checked before the code).
    await ctx.http().post('/auth/login/mfa').send({ challenge: again.body.challenge, proof: { method: 'totp', code: '123456' } }).expect(429);
    // …and a fresh challenge doesn't buy five more guesses: the account itself is locked for a while.
    await login({ email: a.ownerEmail, tenantSlug: a.slug }).expect(429);

    const audit = await ctx.admin.query(`select action from audit_logs where tenant_id = $1 and action like 'security.%'`, [a.tenantId]);
    const actions = audit.rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['security.mfa_failed', 'security.login', 'security.mfa_enrolled']));
  });

  it('finds the workspace from the email alone, and lists several only after a correct password', async () => {
    // One workspace: straight on to the second factor.
    const single = await login({ email: a.ownerEmail }).expect(200);
    expect(single.body.step).toBe('mfa');

    // The same person also works at ISP B (no privileged role there → no second factor).
    const shared = `shared-${Date.now()}@example.test`;
    await ctx.admin.query(`update staff_users set email = $1 where tenant_id = $2 and is_owner`, [shared, a.tenantId]);
    totpSecrets.set(shared, totpSecrets.get(a.ownerEmail)!);
    const roles = await ctx.http().get('/roles').set(auth(b.ownerToken)).expect(200);
    const cs = roles.body.data.find((r: { slug: string }) => r.slug === 'customer_service');
    await ctx.http().post('/staff/invite').set(auth(b.ownerToken)).send({ fullName: 'Shared Person', email: shared, roleIds: [cs.id] }).expect(201);
    await ctx.http().post('/auth/invites/accept').send({ token: tokenFromEmail(ctx.queue, shared, 'accept-invite'), password: PASSWORD }).expect(200);

    const wrong = await login({ email: shared, password: 'Not-The-Password-1' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.workspaces).toBeUndefined();

    const many = await login({ email: shared }).expect(200);
    expect(many.body.step).toBe('workspace');
    expect(many.body.workspaces.map((w: { slug: string }) => w.slug).sort()).toEqual([a.slug, b.slug].sort());

    await ctx.http().post('/auth/login/workspace').send({ challenge: many.body.challenge, tenantSlug: 'not-mine' }).expect(403);
    const chosen = await ctx.http().post('/auth/login/workspace').send({ challenge: many.body.challenge, tenantSlug: b.slug }).expect(200);
    expect(chosen.body.tenant.slug).toBe(b.slug);
    expect(chosen.body.accessToken).toBeTruthy();
    // Used up.
    await ctx.http().post('/auth/login/workspace').send({ challenge: many.body.challenge, tenantSlug: b.slug }).expect(401);

    // Unknown email: same answer as a wrong password.
    const unknown = await login({ email: 'nobody-here@example.test' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe('INVALID_CREDENTIALS');

    await ctx.admin.query(`update staff_users set email = $1 where tenant_id = $2 and is_owner`, [a.ownerEmail, a.tenantId]);
  });

  it('requires a fresh second factor for sensitive actions, and ends a session after five wrong ones', async () => {
    const token = await staffLogin(ctx, a.slug, a.ownerEmail);
    await expireStepUp(token);
    const body = { type: 'paybill', shortcode: '654321', displayName: 'Second', collectionMode: 'instructions_only' };
    const blocked = await ctx.http().post('/tenant/collection-accounts').set(auth(token)).send(body);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('STEP_UP_REQUIRED');
    await ctx.http().get('/payments/export.csv').set(auth(token)).expect(403);

    const opts = await ctx.http().post('/auth/step-up/options').set(auth(token)).expect(200);
    expect(opts.body).toMatchObject({ enrolled: true, methods: expect.arrayContaining(['totp']) });
    await stepUp(ctx, token, a.ownerEmail);
    await ctx.http().post('/tenant/collection-accounts').set(auth(token)).send(body).expect(201);
    await ctx.http().get('/payments/export.csv').set(auth(token)).expect(200);

    // Conditional step-up: renaming a role-holder is fine, changing their roles is not.
    const staff = await inviteStaff(ctx, a, 'marketing');
    await expireStepUp(token);
    const renamed = await ctx.http().patch(`/staff/${staff.id}`).set(auth(token)).send({ department: 'Growth' }).expect(200);
    // Regression: a profile-only edit used to send roleIds=[] (zod default) and strip every role.
    expect(renamed.body.roleIds).toHaveLength(1);
    const roleChange = await ctx.http().patch(`/staff/${staff.id}`).set(auth(token)).send({ roleIds: [] });
    expect(roleChange.body.error).toBe('STEP_UP_REQUIRED');

    for (let i = 0; i < 4; i++) {
      await ctx.http().post('/auth/step-up').set(auth(token)).send({ method: 'totp', code: '222222' }).expect(401);
    }
    await ctx.http().post('/auth/step-up').set(auth(token)).send({ method: 'totp', code: '222222' }).expect(401);
    const dead = await ctx.http().get('/auth/me').set(auth(token));
    expect(dead.status).toBe(401);
    expect(dead.body.error).toBe('SESSION_REVOKED');
  });

  it('gives privileged staff a grace period, then makes them set up an app at sign-in', async () => {
    const acct = await inviteStaff(ctx, a, 'accounting');
    const me = await ctx.http().get('/auth/me').set(auth(acct.token)).expect(200);
    expect(me.body.security).toMatchObject({ mfaEnrolled: false, mfaRequired: true });
    expect(new Date(me.body.security.mfaSetupBy).getTime()).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);

    // Without a factor there is nothing to step up with.
    const opts = await ctx.http().post('/auth/step-up/options').set(auth(acct.token)).expect(200);
    expect(opts.body.enrolled).toBe(false);

    await ctx.admin.query(`update staff_users set mfa_grace_until = now() - interval '1 minute' where id = $1`, [acct.id]);
    const res = await login({ email: acct.email, tenantSlug: a.slug }).expect(200);
    expect(res.body.step).toBe('enroll');
    const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge: res.body.challenge }).expect(200);
    expect(start.body.uri).toMatch(/^otpauth:\/\/totp\//);
    await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge: res.body.challenge, factorId: start.body.factorId, code: '000000' }).expect(400);
    const done = await ctx
      .http()
      .post('/auth/login/enroll/totp/confirm')
      .send({ challenge: res.body.challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) })
      .expect(200);
    expect(done.body.accessToken).toBeTruthy();
    expect(done.body.recoveryCodes).toHaveLength(10);
    totpSecrets.set(acct.email, start.body.secret);

    // A recovery code signs in once.
    const code = done.body.recoveryCodes[0] as string;
    const withCode = await login({ email: acct.email, tenantSlug: a.slug }).expect(200);
    await ctx.http().post('/auth/login/mfa').send({ challenge: withCode.body.challenge, proof: { method: 'recovery', code: code.toUpperCase() } }).expect(200);
    const reuse = await login({ email: acct.email, tenantSlug: a.slug }).expect(200);
    await ctx.http().post('/auth/login/mfa').send({ challenge: reuse.body.challenge, proof: { method: 'recovery', code } }).expect(401);
    const status = await ctx.http().get('/auth/mfa').set(auth(done.body.accessToken)).expect(200);
    expect(status.body).toMatchObject({ enrolled: true, totp: 1, recoveryCodesLeft: 9 });

    // The only method of someone who must use two-step sign-in can't be removed.
    await stepUp(ctx, done.body.accessToken, acct.email);
    const removed = await ctx.http().delete(`/auth/mfa/factors/${status.body.factors[0].id}`).set(auth(done.body.accessToken));
    expect(removed.status).toBe(409);
    expect(removed.body.error).toBe('MFA_REQUIRED');
  });

  it('needs the password for a first authenticator, and lets an ISP require two-step sign-in for everyone', async () => {
    const cs = await inviteStaff(ctx, b, 'customer_service');
    const me = await ctx.http().get('/auth/me').set(auth(cs.token)).expect(200);
    expect(me.body.security.mfaRequired).toBe(false);
    const noPwd = await ctx.http().post('/auth/mfa/totp').set(auth(cs.token)).send({});
    expect(noPwd.body.error).toBe('PASSWORD_REQUIRED');
    await ctx.http().post('/auth/mfa/totp').set(auth(cs.token)).send({ password: 'Wrong-Password-1' }).expect(400);

    // Changing the policy itself is a sensitive action.
    await expireStepUp(b.ownerToken);
    const blocked = await ctx.http().patch('/tenant/config').set(auth(b.ownerToken)).send({ auth: { staffMfa: 'all' } });
    expect(blocked.body.error).toBe('STEP_UP_REQUIRED');
    await stepUp(ctx, b.ownerToken, b.ownerEmail);
    await ctx.http().patch('/tenant/config').set(auth(b.ownerToken)).send({ auth: { staffMfa: 'all' } }).expect(200);
    const after = await ctx.http().get('/auth/me').set(auth(cs.token)).expect(200);
    expect(after.body.security.mfaRequired).toBe(true);
    await ctx.http().patch('/tenant/config').set(auth(b.ownerToken)).send({ auth: { staffMfa: 'privileged' } }).expect(200);
  });

  it('lists signed-in devices and signs them out, for yourself and for a team member', async () => {
    // A customer-service agent has no second factor, so several sign-ins are cheap here.
    const cs = await inviteStaff(ctx, a, 'customer_service');
    const t1 = await staffLogin(ctx, a.slug, cs.email);
    const t2 = await staffLogin(ctx, a.slug, cs.email);
    const list = await ctx.http().get('/auth/sessions').set(auth(t1)).expect(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(3);
    expect(list.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);

    const other = (await ctx.http().get('/auth/sessions').set(auth(t2)).expect(200)).body.data.find((s: { current: boolean }) => s.current);
    await ctx.http().delete(`/auth/sessions/${other.id}`).set(auth(t1)).expect(200);
    await ctx.http().get('/auth/me').set(auth(t2)).expect(401);
    // Someone else's session id is not found, not revoked.
    const bList = await ctx.http().get('/auth/sessions').set(auth(b.ownerToken)).expect(200);
    await ctx.http().delete(`/auth/sessions/${bList.body.data[0].id}`).set(auth(t1)).expect(404);

    const r = await ctx.http().post('/auth/sessions/revoke-others').set(auth(t1)).expect(200);
    expect(r.body.revoked).toBeGreaterThanOrEqual(1);
    await ctx.http().get('/auth/me').set(auth(cs.token)).expect(401);
    await ctx.http().get('/auth/me').set(auth(t1)).expect(200);

    // Admin view of a team member, sign-out everywhere, and a two-step reset for a lost phone.
    const owner = await staffLogin(ctx, a.slug, a.ownerEmail);
    const sessions = await ctx.http().get(`/staff/${cs.id}/sessions`).set(auth(owner)).expect(200);
    expect(sessions.body.data).toHaveLength(1);
    await ctx.http().post(`/staff/${cs.id}/sessions/revoke`).set(auth(owner)).expect(201);
    await ctx.http().get('/auth/me').set(auth(t1)).expect(401);

    const csToken = await staffLogin(ctx, a.slug, cs.email);
    await enrollTotp(ctx, csToken, cs.email);
    await expireStepUp(owner);
    await ctx.http().post(`/staff/${cs.id}/mfa/reset`).set(auth(owner)).expect(403);
    await stepUp(ctx, owner, a.ownerEmail);
    await ctx.http().post(`/staff/${cs.id}/mfa/reset`).set(auth(owner)).expect(201);
    await ctx.http().get('/auth/me').set(auth(csToken)).expect(401);
    // Their factors are gone: the next sign-in goes straight through (no privileged role).
    const next = await login({ email: cs.email, tenantSlug: a.slug }).expect(200);
    expect(next.body.accessToken).toBeTruthy();

    const staffList = await ctx.http().get('/staff').set(auth(owner)).expect(200);
    expect(staffList.body.data.find((s: { isOwner: boolean }) => s.isOwner).mfaEnrolled).toBe(true);
    expect(staffList.body.data.find((s: { id: string }) => s.id === cs.id).mfaEnrolled).toBe(false);
  });

  it('emails a warning when an account signs in from a new browser', async () => {
    const before = ctx.queue.jobs.filter((j) => j.name === 'email' && String(j.data.subject).startsWith('New sign-in')).length;
    await ctx
      .http()
      .post('/auth/staff/login')
      .set('User-Agent', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')
      .send({ email: b.ownerEmail, password: PASSWORD, tenantSlug: b.slug })
      .expect(200)
      .then((res) =>
        ctx
          .http()
          .post('/auth/login/mfa')
          .set('User-Agent', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')
          .send({ challenge: res.body.challenge, proof: { method: 'totp', code: nextTotp(totpSecrets.get(b.ownerEmail)!) } })
          .expect(200),
      );
    const alerts = ctx.queue.jobs.filter((j) => j.name === 'email' && String(j.data.subject).startsWith('New sign-in'));
    expect(alerts.length).toBe(before + 1);
    expect(alerts.at(-1)!.data.text).toContain('Chrome on Android');
  });

  it('makes a platform owner set up two-step sign-in before getting in', async () => {
    const email = `root-${Date.now()}@netport.test`;
    await ctx.admin.query(`insert into platform_users (email, full_name, password_hash) values ($1, 'Root', $2)`, [email, await hashPassword(PASSWORD)]);
    const res = await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200);
    expect(res.body.step).toBe('enroll');
    const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge: res.body.challenge }).expect(200);
    const done = await ctx
      .http()
      .post('/auth/login/enroll/totp/confirm')
      .send({ challenge: res.body.challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) })
      .expect(200);
    expect(done.body.role).toBe('platform_owner');
    expect(done.body.recoveryCodes).toHaveLength(10);
    const rows = await ctx.admin.query(`select tenant_id from mfa_factors where principal_type = 'platform_owner' and confirmed_at is not null`);
    expect(rows.rows.every((r) => r.tenant_id === null)).toBe(true);
  });
});
