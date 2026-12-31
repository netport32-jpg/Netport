import { auth, createTestContext, inviteStaff, nextPhone, nextTotp, PASSWORD, setupTenant, tokenFromEmail, uniq, type TenantFixture, type TestContext } from './helpers';
import { hashPassword } from '../src/auth/passwords';

jest.setTimeout(120_000);
const OTHER = 'Another-Good-Pass-77';

/** One self-registered ISP per confirmed owner email, and the email alone being enough to reset or confirm. */
describe('Owner email (e2e)', () => {
  let ctx: TestContext;
  let a: TenantFixture;
  let owner: string;
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await ctx.admin.query(sql, args)).rows as T[];
  const mails = (to: string) => ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === to).map((j) => j.data as { subject: string; text: string });
  const tokenIn = (text: string) => decodeURIComponent(/token=([^\s&]+)/.exec(text)![1]);
  const login = (email: string, password: string, tenantSlug?: string) => ctx.http().post('/auth/staff/login').send({ email, password, ...(tenantSlug ? { tenantSlug } : {}) });
  const verify = (token: string) => ctx.http().post('/auth/email/verify').send({ token });

  async function signup(ownerEmail: string, over: Record<string, string> = {}) {
    const slug = uniq('isp');
    const res = await ctx
      .http()
      .post('/onboarding/signup')
      .set('X-Forwarded-For', `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`)
      .send({ companyName: `ISP ${slug}`, slug, ownerName: 'Owner', ownerEmail, ownerPhone: nextPhone(), password: PASSWORD, acceptTerms: true, ...over })
      .expect(201);
    return { slug, id: res.body.tenantId as string, body: res.body as Record<string, unknown>, name: `ISP ${slug}` };
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    const email = `${uniq('np')}@example.test`;
    await q(`insert into platform_users (email, full_name, password_hash, status) values ($1, 'Platform Owner', $2, 'active')`, [email, await hashPassword(PASSWORD)]);
    const { challenge } = (await ctx.http().post('/auth/platform/login').send({ email, password: PASSWORD }).expect(200)).body as { challenge: string };
    const start = await ctx.http().post('/auth/login/enroll/totp').send({ challenge }).expect(200);
    const done = await ctx.http().post('/auth/login/enroll/totp/confirm').send({ challenge, factorId: start.body.factorId, code: nextTotp(start.body.secret) }).expect(200);
    owner = done.body.accessToken as string;
  });
  afterAll(async () => ctx.close());
  beforeEach(() => {
    ctx.queue.jobs.length = 0;
  });

  it('a second sign-up looks the same on the page, but the email points to the ISP they have', async () => {
    const fresh = await signup(`${uniq('new')}@example.test`);
    const second = await signup(a.ownerEmail.toUpperCase());
    expect(Object.keys(second.body).sort()).toEqual(Object.keys(fresh.body).sort());
    expect(second.body.status).toBe(fresh.body.status);

    const [mail] = mails(a.ownerEmail);
    expect(mail.subject).toBe('You already have an ISP on NetPort');
    expect(mail.text).not.toContain('token=');
    // Asking for the link again does not get round it.
    await ctx.http().post('/auth/email/resend').send({ email: a.ownerEmail }).expect(200);
    expect(mails(a.ownerEmail).every((m) => !m.text.includes('token='))).toBe(true);
    // Their own sign-in goes straight to the ISP they have, with the same password on both.
    const res = await login(a.ownerEmail, PASSWORD);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(second.slug);
  });

  it('two sign-ups waiting on one email: the first confirmed opens, the other does not', async () => {
    const email = `${uniq('twice')}@example.test`;
    await signup(email);
    await signup(email);
    const [one, two] = mails(email).map((m) => tokenIn(m.text));
    const both = await Promise.all([verify(one), verify(two)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(both.find((r) => r.status === 400)!.body.error).toBe('EMAIL_HAS_ISP');
  });

  it('an unconfirmed sign-up by a stranger does not block the real owner', async () => {
    const email = `${uniq('real')}@example.test`;
    await signup(email, { password: OTHER });
    ctx.queue.jobs.length = 0;
    await signup(email);
    await verify(tokenFromEmail(ctx.queue, email, 'verify-email')).expect(200);
  });

  it('a closed ISP still counts', async () => {
    const email = `${uniq('closed')}@example.test`;
    const first = await signup(email);
    await verify(tokenFromEmail(ctx.queue, email, 'verify-email')).expect(200);
    await q(`update tenants set status = 'cancelled', deleted_at = now() where id = $1`, [first.id]);
    ctx.queue.jobs.length = 0;
    await signup(email);
    expect(mails(email)[0].subject).toBe('You already have an ISP on NetPort');
  });

  it('staff and customers elsewhere may still register their own ISP', async () => {
    const { email } = await inviteStaff(ctx, a, 'tech_support');
    ctx.queue.jobs.length = 0;
    await signup(email);
    await verify(tokenFromEmail(ctx.queue, email, 'verify-email')).expect(200);
  });

  it('NetPort sees the match and can allow a second ISP', async () => {
    const [{ phone }] = await q<{ phone: string }>('select owner_phone phone from tenants where id = $1', [a.tenantId]);
    const samePhone = await signup(`${uniq('partner')}@example.test`, { ownerPhone: phone });
    const second = await signup(a.ownerEmail);
    const see = async (id: string) => (await ctx.http().get(`/platform/tenants/${id}`).set(auth(owner)).expect(200)).body as { secondIspWaiting: boolean; sameOwner: { id: string; by: string }[] };

    const partner = await see(samePhone.id);
    expect(partner.secondIspWaiting).toBe(false);
    expect(partner.sameOwner).toContainEqual(expect.objectContaining({ id: a.tenantId, by: 'phone' }));
    expect(await see(second.id)).toMatchObject({ secondIspWaiting: true });

    await ctx.http().post(`/platform/tenants/${second.id}/allow-second-isp`).set(auth(a.ownerToken)).expect(403);
    await ctx.http().post(`/platform/tenants/${samePhone.id}/allow-second-isp`).set(auth(owner)).expect(400);
    ctx.queue.jobs.length = 0;
    const ok = await ctx.http().post(`/platform/tenants/${second.id}/allow-second-isp`).set(auth(owner)).expect(201);
    expect(ok.body.secondIspWaiting).toBe(false);
    await ctx.http().post('/auth/invites/accept').send({ token: tokenFromEmail(ctx.queue, a.ownerEmail, 'accept-invite'), password: OTHER }).expect(200);
    expect((await login(a.ownerEmail, OTHER)).status).toBe(200);
    expect((await login(a.ownerEmail, PASSWORD)).status).toBe(200);
  });

  it('signing in to one ISP does not lock the other; wrong passwords still do', async () => {
    const failures = () => q<{ n: number }>(`select failed_login_count n from staff_users where lower(email) = $1 and email_verified_at is not null`, [a.ownerEmail]);
    await q(`update staff_users set failed_login_count = 0, locked_until = null where lower(email) = $1`, [a.ownerEmail]);
    for (let i = 0; i < 4; i++) expect((await login(a.ownerEmail, OTHER)).status).toBe(200);
    expect((await failures()).map((r) => r.n)).toEqual([0, 0]);
    expect((await login(a.ownerEmail, 'Wrong-Password-1')).status).toBe(401);
    expect((await failures()).map((r) => r.n)).toEqual([1, 1]);
    await q(`update staff_users set failed_login_count = 0 where lower(email) = $1`, [a.ownerEmail]);
  });

  it('a password reset needs only the email, and names each ISP', async () => {
    await ctx.http().post('/auth/password/forgot').send({ email: a.ownerEmail, principal: 'staff' }).expect(200);
    const sent = mails(a.ownerEmail);
    // Two open ISPs of this owner; the unconfirmed sign-ups get no link.
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((m) => m.subject)).size).toBe(2);
    expect(sent.some((m) => m.subject === `Reset your NetPort password for ISP ${a.slug}`)).toBe(true);
    ctx.queue.jobs.length = 0;
    await ctx.http().post('/auth/password/forgot').send({ email: a.ownerEmail, principal: 'staff', tenantSlug: a.slug }).expect(200);
    expect(mails(a.ownerEmail)).toHaveLength(1);
    ctx.queue.jobs.length = 0;
    await ctx.http().post('/auth/password/forgot').send({ email: a.ownerEmail, principal: 'staff', tenantSlug: 'no-such-isp' }).expect(200);
    expect(ctx.queue.jobs).toHaveLength(0);
  });

  it('known and unknown emails get the same answer after the same wait', async () => {
    const ask = async (email: string) => {
      const from = Date.now();
      const { body } = await ctx.http().post('/auth/password/forgot').send({ email, principal: 'staff' }).expect(200);
      return { body: body as unknown, ms: Date.now() - from };
    };
    const known = await ask(a.ownerEmail);
    const unknown = await ask(`${uniq('nobody')}@example.test`);
    expect(unknown.body).toEqual(known.body);
    expect(Math.min(known.ms, unknown.ms)).toBeGreaterThanOrEqual(290);
  });

  it('a new link to confirm the email needs only the email', async () => {
    const email = `${uniq('late')}@example.test`;
    await signup(email);
    ctx.queue.jobs.length = 0;
    await ctx.http().post('/auth/email/resend').send({ email }).expect(200);
    await verify(tokenFromEmail(ctx.queue, email, 'verify-email')).expect(200);
  });
});
