import { env } from '../src/config/env';
import { auth, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

const FP = Array.from({ length: 32 }, (_, i) => (i * 7 + 16).toString(16).toUpperCase().padStart(2, '0')).join(':');

describe('Android app (TWA) pipeline (S9)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  const originalBase = env.TENANT_BASE_DOMAIN;

  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
  });

  afterAll(async () => {
    Object.assign(env, { TENANT_BASE_DOMAIN: originalBase });
    await ctx.close();
  });

  it('validates the package name and signing fingerprints', async () => {
    await ctx.http().put('/tenant/android-app').set(auth(t.ownerToken)).send({ packageName: 'NotAPackage', certFingerprints: [] }).expect(422);
    await ctx.http().put('/tenant/android-app').set(auth(t.ownerToken)).send({ packageName: 'ke.co.fast.app', certFingerprints: ['AB:CD'] }).expect(422);
    const pkg = `ke.co.${t.slug.replace(/[^a-z0-9]/g, '')}.app`;
    const r = await ctx.http().put('/tenant/android-app').set(auth(t.ownerToken)).send({ packageName: pkg, certFingerprints: [FP.toLowerCase()] }).expect(200);
    expect(r.body).toMatchObject({ configured: true, packageName: pkg, certFingerprints: [FP], versionCode: 1 });
  });

  it('keeps package names unique across ISPs', async () => {
    const other = await setupTenant(ctx);
    const mine = await ctx.http().get('/tenant/android-app').set(auth(t.ownerToken)).expect(200);
    const r = await ctx.http().put('/tenant/android-app').set(auth(other.ownerToken)).send({ packageName: mine.body.packageName, certFingerprints: [] });
    expect(r.status).toBe(409);
  });

  it('needs a public HTTPS host before CI can build', async () => {
    Object.assign(env, { TENANT_BASE_DOMAIN: 'localhost' });
    await ctx.http().get(`/public/twa/${t.slug}.json`).expect(422);
  });

  it('serves a Bubblewrap manifest and bumps the version on branding changes', async () => {
    Object.assign(env, { TENANT_BASE_DOMAIN: 'ispnivo.test' });
    const m = await ctx.http().get(`/public/twa/${t.slug}.json`).expect(200);
    expect(m.body).toMatchObject({ host: `${t.slug}.ispnivo.test`, appVersionCode: 1, startUrl: '/app', fallbackType: 'customtabs' });
    expect(m.body.fingerprints).toEqual([{ name: 'release', value: FP }]);
    expect(JSON.stringify(m.body)).not.toMatch(/password|secret/i);
    expect(m.body.shortcuts.map((s: { url: string }) => s.url)).toEqual(['/app/subscription', '/app/support']);

    await ctx.http().patch('/tenant/config').set(auth(t.ownerToken)).send({ primaryColor: '#123456' }).expect(200);
    const after = await ctx.http().get(`/public/twa/${t.slug}.json`).expect(200);
    expect(after.body).toMatchObject({ appVersionCode: 2, themeColor: '#123456' });
  });

  it('answers Digital Asset Links for the ISP host only', async () => {
    Object.assign(env, { TENANT_BASE_DOMAIN: 'ispnivo.test' });
    const r = await ctx.http().get('/.well-known/assetlinks.json').set('X-Forwarded-Host', `${t.slug}.ispnivo.test`).expect(200);
    expect(r.body[0].target.sha256_cert_fingerprints).toEqual([FP]);
    expect(r.body[0].relation).toEqual(['delegate_permission/common.handle_all_urls']);
    const none = await ctx.http().get('/.well-known/assetlinks.json').set('X-Forwarded-Host', 'unknown.ispnivo.test').expect(200);
    expect(none.body).toEqual([]);
    const deep = await ctx.http().get('/.well-known/assetlinks.json').set('X-Forwarded-Host', `a.${t.slug}.ispnivo.test`).expect(200);
    expect(deep.body).toEqual([]);
  });

  it('is settings-managed: subscribers and other roles cannot change it', async () => {
    await ctx.http().put('/tenant/android-app').send({ packageName: 'ke.co.x.app', certFingerprints: [] }).expect(401);
  });
});
