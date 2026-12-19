import { EntitlementsService } from '../entitlements/entitlements.service';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { conflict, notFound, unprocessable } from '../common/errors';
import { isUniqueViolation } from '../common/errors';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { tenantAndroidApps, tenants } from '../database/schema';
import { CustomDomainsService } from '../tenancy/custom-domains.service';
import { TenantSettingsService } from '../tenancy/tenant-settings.service';

/** Java package rules, plus at least two segments (Play rejects single-segment ids). */
export const PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
export const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export interface AndroidAppInput {
  packageName: string;
  certFingerprints: string[];
  apkUrl?: string | null;
}

/**
 * The ISP's own Android app (§20): a Trusted Web Activity around their branded portal, built
 * by CI with Bubblewrap from the manifest below. Digital Asset Links let the app open the
 * portal full screen without a browser bar.
 */
@Injectable()
export class TwaService {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: TenantSettingsService,
    private readonly domains: CustomDomainsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** The web origin the app wraps: the ISP subdomain in production. */
  private host(slug: string): string | null {
    return env.TENANT_BASE_DOMAIN && env.TENANT_BASE_DOMAIN !== 'localhost' ? `${slug}.${env.TENANT_BASE_DOMAIN}` : null;
  }

  async get(tenantId: string) {
    const [row] = await this.db.withTenant(tenantId, (tx) => tx.select().from(tenantAndroidApps).where(eq(tenantAndroidApps.tenantId, tenantId)));
    const [t] = await this.db.withTenant(tenantId, (tx) => tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)));
    return {
      configured: !!row,
      packageName: row?.packageName ?? null,
      suggestedPackageName: `ke.co.${t.slug.replace(/[^a-z0-9]/g, '')}.app`,
      certFingerprints: row?.certFingerprints ?? [],
      versionCode: row?.versionCode ?? null,
      apkUrl: row?.apkUrl ?? null,
      builtAt: row?.builtAt?.toISOString() ?? null,
      host: this.host(t.slug),
      manifestUrl: `${env.API_PUBLIC_URL.replace(/\/$/, '')}/public/twa/${t.slug}.json`,
      assetLinksReady: !!row && row.certFingerprints.length > 0 && !!this.host(t.slug),
    };
  }

  async save(tenantId: string, input: AndroidAppInput) {
    const fingerprints = [...new Set(input.certFingerprints.map((f) => f.trim().toUpperCase()))];
    if (!PACKAGE_RE.test(input.packageName)) throw unprocessable('PACKAGE_INVALID', 'Use a package name like ke.co.yourisp.app');
    if (fingerprints.some((f) => !FINGERPRINT_RE.test(f))) throw unprocessable('FINGERPRINT_INVALID', 'Each fingerprint is a SHA-256 in the form AA:BB:… (32 pairs)');
    try {
      await this.db.withTenant(tenantId, async (tx) => {
        const [cur] = await tx.select().from(tenantAndroidApps).where(eq(tenantAndroidApps.tenantId, tenantId)).for('update');
        // Starting an app needs the feature; an app customers already have can always be kept up to date.
        if (!cur) await this.entitlements.assertFeature(tenantId, 'android_app');
        // Android identifies an app by its package forever; once an APK exists it can't change.
        if (cur && cur.packageName !== input.packageName && cur.apkUrl) {
          throw conflict('PACKAGE_LOCKED', 'The package name cannot change after an app has been published');
        }
        await tx
          .insert(tenantAndroidApps)
          .values({ tenantId, packageName: input.packageName, certFingerprints: fingerprints, apkUrl: input.apkUrl ?? null })
          .onConflictDoUpdate({
            target: tenantAndroidApps.tenantId,
            set: {
              packageName: input.packageName,
              certFingerprints: fingerprints,
              ...(input.apkUrl !== undefined ? { apkUrl: input.apkUrl, builtAt: input.apkUrl ? new Date() : null } : {}),
              updatedAt: new Date(),
            },
          });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('PACKAGE_TAKEN', 'Another ISP already uses that package name');
      throw err;
    }
    return this.get(tenantId);
  }

  /** A branding change (name, colour, logo) needs a new build: bump the version code. */
  async bumpVersion(tenantId: string) {
    await this.db.withTenant(tenantId, (tx) =>
      tx.update(tenantAndroidApps).set({ versionCode: sql`${tenantAndroidApps.versionCode} + 1`, updatedAt: new Date() }).where(eq(tenantAndroidApps.tenantId, tenantId)),
    );
  }

  /** Bubblewrap `twa-manifest.json` for CI (`bubblewrap build --manifest`). Public, no secrets. */
  async twaManifest(slug: string) {
    const t = await this.db.asSystem(async (tx) => {
      const [row] = await tx
        .select({ id: tenants.id, slug: tenants.slug, app: tenantAndroidApps })
        .from(tenants)
        .leftJoin(tenantAndroidApps, eq(tenantAndroidApps.tenantId, tenants.id))
        .where(eq(tenants.slug, slug));
      return row;
    });
    if (!t?.app) throw notFound('Android app', 'ANDROID_APP_NOT_CONFIGURED');
    const host = this.host(t.slug);
    if (!host) throw unprocessable('NO_PUBLIC_HOST', 'Android apps need the ISP portal on a public HTTPS domain');
    const web = await this.settings.pwaManifest(t.id);
    const icon = web.icons.find((i) => i.sizes === '512x512') ?? web.icons[0];
    return {
      packageId: t.app.packageName,
      host,
      name: web.name,
      launcherName: web.short_name,
      display: 'standalone',
      orientation: 'portrait',
      themeColor: web.theme_color,
      navigationColor: web.theme_color,
      navigationColorDark: '#000000',
      navigationDividerColor: '#00000000',
      backgroundColor: web.background_color,
      enableNotifications: true,
      startUrl: '/app',
      iconUrl: icon.src,
      maskableIconUrl: icon.src,
      splashScreenFadeOutDuration: 300,
      signingKey: { path: './android.keystore', alias: 'android' },
      appVersionName: `1.${t.app.versionCode}`,
      appVersionCode: t.app.versionCode,
      shortcuts: [
        { name: 'Pay', shortName: 'Pay', url: '/app/subscription', chosenIconUrl: icon.src },
        { name: 'Support', shortName: 'Support', url: '/app/support', chosenIconUrl: icon.src },
      ],
      generatorApp: 'netport',
      webManifestUrl: `${env.API_PUBLIC_URL.replace(/\/$/, '')}/public/manifest/${t.slug}.webmanifest`,
      fallbackType: 'customtabs',
      features: {},
      enableSiteSettingsShortcut: false,
      isChromeOSOnly: false,
      fingerprints: t.app.certFingerprints.map((value) => ({ name: 'release', value })),
    };
  }

  /** Digital Asset Links for the requesting host (ISP subdomain or verified custom domain). */
  async assetLinks(hostname: string) {
    const host = hostname.toLowerCase().split(':')[0];
    const base = env.TENANT_BASE_DOMAIN.toLowerCase();
    const slug = host.endsWith(`.${base}`) ? host.slice(0, -(base.length + 1)) : await this.domains.tenantSlugForHostname(host);
    if (!slug || slug.includes('.')) return [];
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ pkg: tenantAndroidApps.packageName, fps: tenantAndroidApps.certFingerprints })
        .from(tenantAndroidApps)
        .innerJoin(tenants, eq(tenants.id, tenantAndroidApps.tenantId))
        .where(eq(tenants.slug, slug)),
    );
    if (!row || !row.fps.length) return [];
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: row.pkg, sha256_cert_fingerprints: row.fps },
      },
    ];
  }
}
