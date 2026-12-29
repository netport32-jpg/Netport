import sharp from 'sharp';
import { env } from '../src/config/env';
import { DatabaseService } from '../src/database/database.service';
import { PlatformLifecycleService } from '../src/platform/platform-lifecycle.service';
import { PlatformPaymentsService } from '../src/platform/platform-payments.service';
import { PlatformService } from '../src/platform/platform.service';
import { auth, createCustomer, createTestContext, setupTenant, subscriberLogin, uniq, type TenantFixture, type TestContext } from './helpers';

jest.setTimeout(120_000);

const DAY = 86_400_000;

describe('Closing an ISP: logo files, restoring, erasing and the invoices that stay (e2e)', () => {
  const byDefault = env.TENANT_ERASURE_ENABLED;
  let ctx: TestContext;
  let a: TenantFixture;
  let b: TenantFixture;
  const q = async <T = Record<string, any>>(text: string, v: unknown[] = []) => (await ctx.admin.query(text, v)).rows as T[];
  const files = async (t: TenantFixture) => (await q<{ key: string }>('select key from stored_files where tenant_id = $1 order by key', [t.tenantId])).map((r) => r.key);
  const logo = (color: string) => sharp({ create: { width: 600, height: 200, channels: 4, background: color } }).png().toBuffer();
  const upload = async (t: TenantFixture, color: string) =>
    (await ctx.http().post('/tenant/logo').set(auth(t.ownerToken)).attach('file', await logo(color), { filename: 'l.png', contentType: 'image/png' }).expect(201)).body.logoUrl as string;
  // What the owner console does, with the owner's reach.
  const owner = <T>(fn: (p: PlatformService) => Promise<T>) => ctx.app.get(DatabaseService).asSystem(() => fn(ctx.app.get(PlatformService)));
  const erase = (when: Date) => ctx.app.get(PlatformLifecycleService).purgeDueTenants(when);
  const invoice = async (t: TenantFixture, status: string) =>
    (await q<{ id: string }>(`insert into platform_invoices (tenant_id, number, amount_kes, status, due_at, paid_at) values ($1, $2, 1500, $3, now(), case when $3 = 'paid' then now() end) returning id`, [t.tenantId, uniq('ERASE-'), status]))[0].id;

  beforeAll(async () => {
    ctx = await createTestContext();
    a = await setupTenant(ctx);
    b = await setupTenant(ctx);
    env.TENANT_ERASURE_ENABLED = true;
  });
  afterAll(async () => {
    env.TENANT_ERASURE_ENABLED = byDefault;
    await ctx.close();
  });

  describe('while erasing is paused (the default)', () => {
    beforeAll(() => void (env.TENANT_ERASURE_ENABLED = false));
    afterAll(() => void (env.TENANT_ERASURE_ENABLED = true));

    it('is paused unless it is switched on', () => expect(byDefault).toBe(false));

    it('keeps closed ISPs long past their date, sends no deletion notice and shows no date', async () => {
      const [deleted, unpaid] = [await setupTenant(ctx), await setupTenant(ctx)];
      const customer = await createCustomer(ctx, deleted);
      const removed = await owner((p) => p.deleteTenant(deleted.tenantId));
      await q(`update tenants set status = 'suspended', suspended_at = now(), scheduled_purge_at = now() + interval '5 days' where id = $1`, [unpaid.tenantId]);
      const service = ctx.app.get(PlatformLifecycleService);
      const about = (t: TenantFixture) => ctx.queue.jobs.filter((j) => j.name === 'email' && j.data.to === t.ownerEmail && /delet|purge/i.test(`${String(j.data.subject)} ${String(j.data.text)}`));

      expect(await service.warnBeforePurge()).toEqual({ warned: 0 });
      for (const days of [6, 31, 400]) {
        const when = new Date(Date.now() + days * DAY);
        expect(await service.markPurgeScheduled(when)).toEqual({ marked: 0 });
        expect(await erase(when)).toEqual({ purged: 0, ids: [] });
      }
      expect(about(unpaid)).toEqual([]);
      expect(about(deleted)).toEqual([]);
      expect(await q('select 1 from customers where id = $1', [customer.id])).toHaveLength(1);
      expect((await q('select status from tenants where id = $1', [unpaid.tenantId]))[0].status).toBe('suspended');

      expect(removed.eraseAt).toBeNull();
      const shown = await owner((p) => p.listTenants({ includeDeleted: true }));
      for (const t of [deleted, unpaid]) expect(shown.find((x) => x.id === t.tenantId)).toMatchObject({ scheduledPurgeAt: undefined });
      expect((await ctx.http().get('/saas-billing').set(auth(unpaid.ownerToken))).body.tenant?.scheduledPurgeAt ?? null).toBeNull();

      await owner((p) => p.restoreTenant(deleted.tenantId));
      await q(`update tenants set status = 'active', suspended_at = null, scheduled_purge_at = null where id = $1`, [unpaid.tenantId]);
    });
  });

  it('keeps one logo and its app icons: saving settings leaves it, replacing or removing it cleans up', async () => {
    const first = await upload(a, '#cc0000');
    const before = await files(a);
    expect(before).toHaveLength(3);
    const icons = (await ctx.http().get(`/public/manifest/${a.slug}.webmanifest`).expect(200)).body.icons as { src: string; sizes: string }[];
    expect(icons.map((i) => i.sizes)).toEqual(['192x192', '512x512']);
    for (const i of icons) {
      const res = await ctx.http().get(new URL(i.src).pathname).expect(200);
      expect((await sharp(res.body as Buffer).metadata()).width).toBe(Number(i.sizes.split('x')[0]));
    }

    // The settings page sends the logo's address back on every save.
    await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ logoUrl: first, appName: 'Acme' }).expect(200);
    expect(await files(a)).toEqual(before);
    expect((await q('select logo_key from tenant_branding where tenant_id = $1', [a.tenantId]))[0].logo_key).not.toBeNull();

    const second = await upload(a, '#00cc00');
    expect(second).not.toBe(first);
    expect(await files(a)).toHaveLength(3);
    await ctx.http().get(new URL(first).pathname).expect(404);

    // A settings page left open since before still holds the first logo's address.
    const stale = await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ logoUrl: first }).expect(200);
    expect(stale.body.logoUrl).toBe(second);

    const linked = await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ logoUrl: 'https://cdn.example.com/huge.png' }).expect(400);
    expect(linked.body.error).toBe('LOGO_UPLOAD_ONLY');
    await ctx.http().patch('/tenant/config').set(auth(a.ownerToken)).send({ logoUrl: '' }).expect(200);
    expect(await files(a)).toHaveLength(0);
  });

  it('a logo linked before links were dropped still saves and can be replaced', async () => {
    const old = 'https://cdn.example.com/old.png';
    await q('update tenant_branding set logo_url = $2, logo_key = null where tenant_id = $1', [b.tenantId, old]);
    const saved = await ctx.http().patch('/tenant/config').set(auth(b.ownerToken)).send({ logoUrl: old, appName: 'B Net' }).expect(200);
    expect(saved.body.logoUrl).toBe(old);
    expect(await upload(b, '#0000cc')).toContain('/public/uploads/');
  });

  it('a deleted ISP can be restored for 30 days', async () => {
    await subscriberLogin(ctx, a, (await createCustomer(ctx, a)).phone);
    await upload(a, '#123456');
    await owner((p) => p.deleteTenant(a.tenantId));
    await ctx.http().get('/tenant/config').set(auth(a.ownerToken)).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
    expect((await erase(new Date(Date.now() + 29 * DAY))).ids).not.toContain(a.tenantId);
    await owner((p) => p.restoreTenant(a.tenantId));
    expect((await q('select status, deleted_at, scheduled_purge_at from tenants where id = $1', [a.tenantId]))[0]).toEqual({ status: 'trial', deleted_at: null, scheduled_purge_at: null });
    expect((await erase(new Date(Date.now() + 31 * DAY))).ids).not.toContain(a.tenantId);
    expect(await files(a)).toHaveLength(3);
    expect(await q('select 1 from customers where tenant_id = $1', [a.tenantId])).toHaveLength(1);
    await expect(owner((p) => p.restoreTenant(a.tenantId))).rejects.toMatchObject({ status: 404 });
  });

  it('then everything goes except NetPort’s invoices and the payments for them', async () => {
    const [paid, unpaid, draft] = [await invoice(a, 'open'), await invoice(a, 'open'), await invoice(a, 'draft')];
    const receipt = uniq('RCP').toUpperCase();
    await ctx.app.get(PlatformPaymentsService).markInvoicePaid(paid, 'mpesa', receipt);
    await q(`update platform_payments set phone = '254712345678' where invoice_id = $1`, [paid]);
    const [{ name }] = await q<{ name: string }>('select name from tenants where id = $1', [a.tenantId]);
    const collected = (await owner((p) => p.metrics())).collectedThisMonthKes;

    await owner((p) => p.deleteTenant(a.tenantId));
    // Money that arrives late is recorded, but the ISP stays deleted and its date stands.
    const late = await invoice(a, 'open');
    await ctx.app.get(PlatformPaymentsService).markInvoicePaid(late, 'mpesa', uniq('LATE').toUpperCase());
    expect((await q('select status, scheduled_purge_at from tenants where id = $1', [a.tenantId]))[0]).toMatchObject({ status: 'cancelled', scheduled_purge_at: expect.any(Date) });

    const when = new Date(Date.now() + 31 * DAY);
    const runs = await Promise.all([erase(when), erase(when)]);
    expect(runs.flatMap((r) => r.ids).filter((id) => id === a.tenantId)).toHaveLength(1);

    // No table holds a row of theirs, apart from the audit log (kept up to 2 years, as the policy says).
    const tables = await q<{ t: string }>(`select c.table_name t from information_schema.columns c join information_schema.tables x using (table_schema, table_name)
      where c.table_schema = 'public' and c.column_name = 'tenant_id' and x.table_type = 'BASE TABLE'`);
    expect(tables.length).toBeGreaterThan(80);
    const left: string[] = [];
    for (const { t } of tables) if ((await q(`select 1 from "${t}" where tenant_id = $1 limit 1`, [a.tenantId])).length) left.push(t);
    expect(left.filter((t) => !/audit/.test(t))).toEqual([]);
    expect(await q('select 1 from tenants where id = $1', [a.tenantId])).toHaveLength(0);

    const kept = await q(`select i.id, i.status, t.* , i.status as invoice_status, i.id as invoice_id from platform_invoices i join tenants t on t.id = i.tenant_id where i.id = any($1::uuid[])`, [[paid, unpaid, draft, late]]);
    expect(kept.map((k) => k.invoice_id).sort()).toEqual([paid, unpaid, late].sort());
    expect(new Set(kept.map((k) => k.name))).toEqual(new Set([name]));
    expect(kept[0]).toMatchObject({ owner_name: '', owner_email: '', owner_phone: '', erased_at: expect.any(Date) });
    expect((await q('select provider_receipt, amount_kes, phone, raw, invoice_id from platform_payments where invoice_id = $1', [paid]))[0]).toEqual({ provider_receipt: receipt, amount_kes: 1500, phone: null, raw: null, invoice_id: paid });

    // The owner's figures keep the money received, stop chasing the debt, and never list the stand-in.
    const metrics = await owner((p) => p.metrics());
    expect(metrics.collectedThisMonthKes).toBe(collected + 1500);
    const stub = kept[0].tenant_id ?? (await q('select tenant_id from platform_invoices where id = $1', [paid]))[0].tenant_id;
    expect((await owner((p) => p.listTenants({ includeDeleted: true }))).map((t) => t.id)).not.toContain(stub);
    expect((await erase(new Date(Date.now() + 4000 * DAY))).ids).not.toContain(stub);

    // The other ISP is untouched, and the address can be used again.
    await ctx.http().get('/tenant/config').set(auth(b.ownerToken)).expect(200);
    expect((await ctx.http().get(`/onboarding/slug-availability?slug=${a.slug}`).expect(200)).body.available).toBe(true);
  });
});
