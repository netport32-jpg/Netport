import { runInNewContext } from 'node:vm';
import { auth, createTestContext, setupTenant, type TenantFixture, type TestContext } from './helpers';

describe('Install-app script for ISP websites (e2e)', () => {
  let ctx: TestContext;
  let t: TenantFixture;
  const SITE = 'https://www.some-isp.co.ke';
  beforeAll(async () => {
    ctx = await createTestContext();
    t = await setupTenant(ctx);
  });
  afterAll(() => ctx.close());

  const script = async () => ctx.http().get(`/public/embed/${t.slug}.js`).set('Origin', SITE).expect(200);

  it('loads on a website the API has never heard of', async () => {
    const r = await script();
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect(r.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(r.headers['content-type']).toContain('javascript');
    expect(r.text).not.toMatch(/fetch\(|XMLHttpRequest|innerHTML|eval\(/);
    const cfg = await ctx.http().get(`/public/embed/${t.slug}/config`).set('Origin', SITE).expect(200);
    expect(cfg.headers['access-control-allow-origin']).toBe('*');
    expect(cfg.body).toMatchObject({ slug: t.slug, installUrl: expect.stringContaining('/install'), androidAppUrl: null });
  });

  it('carries branding safely and picks readable text', async () => {
    await ctx.http().patch('/tenant/config').set(auth(t.ownerToken)).send({ appName: `Bob's "Net" </script>`, primaryColor: '#FFD60A' }).expect(200);
    const { text } = await script();
    expect(text).not.toContain('</script>');
    expect(text).toContain('"ink":"#111418"');
    // It parses and runs: the page hasn't a body yet, so it waits for it.
    const waits: string[] = [];
    runInNewContext(text, {
      window: {},
      document: { currentScript: { getAttribute: () => null }, documentElement: { lang: 'sw' }, body: null, addEventListener: (e: string) => waits.push(e) },
    });
    expect(waits).toEqual(['DOMContentLoaded']);
  });

  it('answers unknown ISPs with a harmless script', async () => {
    const r = await ctx.http().get('/public/embed/no-such-isp.js').expect(404);
    expect(r.text).toBe('/* tenant not found */');
  });
});
