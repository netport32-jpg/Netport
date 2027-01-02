import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { env } from '../config/env';
import { SmsRouter } from '../messaging/gateways/sms-router.service';
import { DatabaseService } from '../database/database.service';
import {
  DEFAULT_AUTH_SETTINGS,
  DEFAULT_NOTIFICATION_PREFS,
  tenantAndroidApps,
  tenantBankAccounts,
  tenantBranding,
  tenantCollectionAccounts,
  tenantSettings,
  tenants,
  type CollectionAccountType,
  type CollectionMode,
  type CredentialMode,
  type NotificationPrefs,
  type TenantAuthSettings,
  type TenantFeatures,
  DEFAULT_TENANT_FEATURES,
} from '../database/schema';
import { encryptSecret, last4, randomToken } from '../common/crypto';
import { badRequest, notFound } from '../common/errors';
import { sanitizePlainText } from '../messaging/default-message-templates';
import { LegalService } from './legal.service';
import { UploadsService } from '../uploads/uploads.service';

export interface BrandingDto {
  appName: string;
  primaryColor: string;
  logoUrl: string;
  logoKey: string;
  supportPhone: string;
  supportEmail: string;
  whatsappNumber: string;
  supportBanner: string;
  landingHeadline: string;
  landingCtaLabel: string;
  landingCtaUrl: string;
  /** Brand font ids (BRAND_FONT_IDS); '' = NetPort's default. */
  fontHeading: string;
  fontBody: string;
}

export interface CollectionAccountDto {
  id: string;
  type: CollectionAccountType;
  shortcode: string | null;
  tillNumber: string | null;
  displayName: string;
  collectionMode: CollectionMode;
  credentialMode: CredentialMode;
  environment: 'sandbox' | 'production';
  credentials: {
    consumerKey: { configured: boolean; last4: string | null };
    consumerSecret: { configured: boolean };
    passkey: { configured: boolean; last4: string | null };
    paystackSecretKey: { configured: boolean; last4: string | null };
    paystackWebhookSecret: { configured: boolean };
  };
  /** Only for Paystack accounts (pasted into their dashboard; those events are signed). */
  paystackWebhookUrl: string | null;
  c2bRegisteredAt: string | null;
  c2bLastError: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface CollectionAccountInput {
  type: CollectionAccountType;
  shortcode?: string | null;
  tillNumber?: string | null;
  displayName: string;
  collectionMode: CollectionMode;
  credentialMode: CredentialMode;
  environment: 'sandbox' | 'production';
  consumerKey?: string | null;
  consumerSecret?: string | null;
  passkey?: string | null;
  paystackSecretKey?: string | null;
  paystackWebhookSecret?: string | null;
  isDefault?: boolean;
  isActive?: boolean;
}

export function callbackUrlsFor(webhookToken: string) {
  // Daraja rejects callback URLs containing words like "mpesa", "safaricom" or "query".
  const base = `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/lnm`;
  return {
    stk: `${base}/stk/${webhookToken}`,
    c2bValidation: `${base}/c2b/${webhookToken}/validate`,
    c2bConfirmation: `${base}/c2b/${webhookToken}/confirm`,
    /** Pasted into the ISP's Paystack dashboard (Settings → API keys & webhooks). */
    paystack: `${env.API_PUBLIC_URL.replace(/\/$/, '')}/webhooks/paystack/${webhookToken}`,
  };
}

type CollectionRow = typeof tenantCollectionAccounts.$inferSelect;

export function toCollectionDto(r: CollectionRow): CollectionAccountDto {
  return {
    id: r.id,
    type: r.type,
    shortcode: r.shortcode,
    tillNumber: r.tillNumber,
    displayName: r.displayName,
    collectionMode: r.collectionMode,
    credentialMode: r.credentialMode,
    environment: r.environment,
    credentials: {
      consumerKey: { configured: !!r.consumerKeyEnc, last4: r.consumerKeyLast4 },
      consumerSecret: { configured: !!r.consumerSecretEnc },
      passkey: { configured: !!r.passkeyEnc, last4: r.passkeyLast4 },
      paystackSecretKey: { configured: !!r.paystackSecretKeyEnc, last4: r.paystackSecretKeyLast4 },
      paystackWebhookSecret: { configured: !!r.paystackWebhookSecretEnc },
    },
    // M-Pesa callback addresses are registered by NetPort and never shown: whoever knows one could
    // report a payment that never happened.
    paystackWebhookUrl: r.type === 'paystack' ? callbackUrlsFor(r.webhookToken).paystack : null,
    c2bRegisteredAt: r.c2bRegisteredAt?.toISOString() ?? null,
    c2bLastError: r.c2bLastError,
    isDefault: r.isDefault,
    isActive: r.isActive,
    createdAt: r.createdAt.toISOString(),
  };
}

export type DarajaAccountRow = CollectionRow & { type: 'paybill' | 'till'; shortcode: string };

/** Narrows to an account Daraja can drive (has a shortcode); Paystack accounts are refused. */
export function asDarajaAccount(r: CollectionRow): DarajaAccountRow {
  if (r.type === 'paystack' || !r.shortcode) throw badRequest('NOT_A_DARAJA_ACCOUNT', 'This account collects through Paystack, not Daraja');
  return r as DarajaAccountRow;
}

/** Ensure a collection mode is achievable with the configured credentials. */
export function assertModeSupported(
  r: Pick<CollectionRow, 'type' | 'shortcode' | 'collectionMode' | 'credentialMode' | 'consumerKeyEnc' | 'consumerSecretEnc' | 'passkeyEnc' | 'paystackSecretKeyEnc'>,
) {
  if (r.type === 'paystack') {
    // Paystack collects by prompt only; there is no Paybill for customers to pay to directly.
    if (r.collectionMode === 'c2b_confirmation') throw badRequest('PAYSTACK_MODE_UNSUPPORTED', 'Paystack accounts collect by M-Pesa prompt only');
    if (r.collectionMode === 'stk_live' && !r.paystackSecretKeyEnc) {
      throw badRequest('PAYSTACK_SECRET_MISSING', 'Add your Paystack secret key before turning on M-Pesa prompts');
    }
    return;
  }
  if (!r.shortcode) throw badRequest('SHORTCODE_REQUIRED', 'Enter the Paybill or Till shortcode');
  if (r.collectionMode === 'instructions_only') return;
  const hasApp =
    r.credentialMode === 'platform_app'
      ? !!(env.MPESA_PLATFORM_CONSUMER_KEY && env.MPESA_PLATFORM_CONSUMER_SECRET)
      : !!(r.consumerKeyEnc && r.consumerSecretEnc);
  if (!hasApp) {
    throw badRequest('MPESA_CREDENTIALS_MISSING', 'Add Daraja consumer key and secret (or use the NetPort platform app) before enabling this mode');
  }
  if (r.collectionMode === 'stk_live' && !r.passkeyEnc) {
    throw badRequest('MPESA_PASSKEY_MISSING', 'STK Push requires the Lipa na M-Pesa Online passkey for this shortcode');
  }
}

@Injectable()
export class TenantSettingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly uploads: UploadsService,
    private readonly smsRouter: SmsRouter,
    private readonly legal: LegalService,
  ) {}

  async publicProfile(tenantId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [t] = await tx
        .select({ id: tenants.id, slug: tenants.slug, name: tenants.name, status: tenants.status, demo: sql<boolean>`${tenants.demoSince} is not null` })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      if (!t) throw notFound('ISP workspace', 'TENANT_NOT_FOUND');
      return {
        tenant: t,
        branding: await this.branding(tenantId),
        features: await this.features(tenantId),
        auth: await this.authSettings(tenantId),
        legal: await this.legal.summary(tenantId),
      };
    });
  }

  async authSettings(tenantId: string): Promise<TenantAuthSettings> {
    const [s] = await this.db.withTenant(tenantId, (tx) =>
      tx.select({ auth: tenantSettings.auth }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)),
    );
    return {
      ...DEFAULT_AUTH_SETTINGS,
      ...(s?.auth ?? {}),
      identifiers: { ...DEFAULT_AUTH_SETTINGS.identifiers, ...(s?.auth?.identifiers ?? {}) },
    };
  }

  /** Public embed / PWA config — branding only, no secrets. */
  async embedConfig(tenantId: string) {
    const profile = await this.publicProfile(tenantId);
    const b = profile.branding;
    const live = env.TENANT_BASE_DOMAIN && env.TENANT_BASE_DOMAIN !== 'localhost';
    const appUrl = env.PUBLIC_APP_URL.replace(/\/$/, '');
    const slug = profile.tenant.slug;
    const portalUrl = live ? `https://${slug}.${env.TENANT_BASE_DOMAIN}` : `${appUrl}/?tenant=${slug}`;
    const [app] = await this.db.withTenant(tenantId, (tx) =>
      tx.select({ apkUrl: tenantAndroidApps.apkUrl }).from(tenantAndroidApps).where(eq(tenantAndroidApps.tenantId, tenantId)),
    );
    return {
      tenantId: profile.tenant.id,
      slug: profile.tenant.slug,
      name: profile.tenant.name,
      appName: b.appName,
      primaryColor: b.primaryColor,
      logoUrl: b.logoUrl,
      landingHeadline: b.landingHeadline,
      landingCtaLabel: b.landingCtaLabel,
      landingCtaUrl: b.landingCtaUrl || portalUrl,
      portalUrl,
      /** Page that installs the app on this phone, or shows how. */
      installUrl: live ? `${portalUrl}/install` : `${appUrl}/install?tenant=${slug}`,
      androidAppUrl: app?.apkUrl ?? null,
      manifestUrl: `${env.API_PUBLIC_URL.replace(/\/$/, '')}/public/manifest/${profile.tenant.slug}.webmanifest`,
    };
  }

  /**
   * The installed app for one ISP: its name and logo, opening on its own customer sign-in page, or
   * for `staff` on its staff console. Served through the web app's own origin (`/manifest/...`),
   * because browsers ignore a start page on another origin and the CSP only allows our own.
   */
  async pwaManifest(tenantId: string, app: 'customer' | 'staff' = 'customer') {
    const profile = await this.publicProfile(tenantId);
    const b = profile.branding;
    const slug = profile.tenant.slug;
    const subdomains = !!env.TENANT_BASE_DOMAIN && env.TENANT_BASE_DOMAIN !== 'localhost';
    const origin = subdomains ? `https://${slug}.${env.TENANT_BASE_DOMAIN}` : env.PUBLIC_APP_URL.replace(/\/$/, '');
    const path = app === 'staff' ? '/admin' : '/';
    const startUrl = subdomains ? `${origin}${path}` : `${origin}${path}?tenant=${encodeURIComponent(slug)}`;
    // "NetPort" is only ever the fallback name; an ISP's customers should see the ISP.
    const brand = b.appName && b.appName !== 'NetPort' ? b.appName : profile.tenant.name;
    const name = app === 'staff' ? `${brand} Staff` : brand;
    const made = this.uploads.iconKeys(b.logoKey);
    const icons = made
      ? [
          { src: this.uploads.publicUrlFor(made.icon192), sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: this.uploads.publicUrlFor(made.icon512), sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ]
      : b.logoUrl
      ? [
          { src: b.logoUrl, sizes: '192x192', purpose: 'any' },
          { src: b.logoUrl, sizes: '512x512', purpose: 'any' },
        ]
      : [
          { src: `${env.PUBLIC_APP_URL.replace(/\/$/, '')}/app-icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: `${env.PUBLIC_APP_URL.replace(/\/$/, '')}/app-icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ];
    return {
      name,
      short_name: app === 'staff' ? `${brand.slice(0, 6)} Staff` : brand.slice(0, 12),
      description:
        app === 'staff'
          ? `${profile.tenant.name} staff console. Powered by NetPort.`
          : `${(b.supportBanner.trim() || `Pay, renew and get help from ${profile.tenant.name}`).replace(/[.!?]?$/, (m) => m || '.')} Powered by NetPort.`,
      start_url: startUrl,
      scope: '/',
      display: 'standalone',
      orientation: 'portrait',
      background_color: '#FFFFFF',
      theme_color: b.primaryColor || '#111418',
      categories: ['business', 'utilities'],
      icons,
      id: app === 'staff' ? `/?netport-staff=${slug}` : `/?netport-tenant=${slug}`,
    };
  }

  async branding(tenantId: string): Promise<BrandingDto> {
    const [b] = await this.db.withTenant(tenantId, (tx) => tx.select().from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId)));
    // Saving settings used to drop the key of an uploaded logo; its address still holds it.
    const logoKey = b?.logoKey ?? this.uploads.logoKeyFromUrl(tenantId, b?.logoUrl) ?? '';
    const logoUrl = logoKey ? this.uploads.publicUrlFor(logoKey) : (b?.logoUrl ?? '');
    return {
      appName: b?.appName ?? 'NetPort',
      primaryColor: b?.primaryColor ?? '#1747C9',
      logoUrl,
      logoKey,
      supportPhone: b?.supportPhone ?? '',
      supportEmail: b?.supportEmail ?? '',
      whatsappNumber: b?.whatsappNumber ?? '',
      supportBanner: b?.supportBanner ?? '',
      landingHeadline: b?.landingHeadline ?? '',
      landingCtaLabel: b?.landingCtaLabel ?? '',
      landingCtaUrl: b?.landingCtaUrl ?? '',
      fontHeading: b?.fontHeading ?? '',
      fontBody: b?.fontBody ?? '',
    };
  }

  async setLogoFromUpload(tenantId: string, file: { buffer: Buffer; mimetype: string; size: number; originalname?: string }) {
    const stored = await this.uploads.storeLogo(tenantId, file);
    const old = await this.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.select({ key: tenantBranding.logoKey, url: tenantBranding.logoUrl }).from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId)).for('update');
      await tx.update(tenantBranding).set({ logoKey: stored.key, logoUrl: stored.publicUrl }).where(eq(tenantBranding.tenantId, tenantId));
      return cur?.key ?? this.uploads.logoKeyFromUrl(tenantId, cur?.url);
    });
    if (old) await this.uploads.removeLogo(old);
    return this.adminConfig(tenantId);
  }

  async features(tenantId: string): Promise<Required<TenantFeatures>> {
    const [s] = await this.db.withTenant(tenantId, (tx) =>
      tx.select({ features: tenantSettings.features }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)),
    );
    return { ...DEFAULT_TENANT_FEATURES, ...(s?.features ?? {}) };
  }

  /** Legacy `AdminSettings` shape consumed by the admin settings page. */
  async adminConfig(tenantId: string) {
    const [tenant] = await this.db.withTenant(tenantId, (tx) => tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)));
    const branding = await this.branding(tenantId);
    const features = await this.features(tenantId);
    const accounts = await this.listCollectionAccounts(tenantId);
    const banks = await this.listBankAccounts(tenantId);
    const def = accounts.find((a) => a.isDefault) ?? accounts[0];
    const [s] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({
          prefs: tenantSettings.notificationPrefs,
          auth: tenantSettings.auth,
          smsSenderId: tenantSettings.smsSenderId,
          smsPlatformFallback: tenantSettings.smsPlatformFallback,
        })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, tenantId)),
    );
    return {
      ispName: tenant?.name ?? '',
      ...branding,
      featureFlags: features,
      notificationPrefs: s?.prefs ?? DEFAULT_NOTIFICATION_PREFS,
      auth: {
        ...DEFAULT_AUTH_SETTINGS,
        ...(s?.auth ?? {}),
        identifiers: { ...DEFAULT_AUTH_SETTINGS.identifiers, ...(s?.auth?.identifiers ?? {}) },
      },
      sms: {
        senderId: s?.smsSenderId ?? null,
        /** Send through NetPort's provider when the ISP's own gateways fail. */
        platformFallback: s?.smsPlatformFallback ?? true,
      },
      providers: {
        mpesa: { enabled: !!def?.isActive, shortcode: def?.shortcode ?? '', collectionMode: def?.collectionMode ?? 'instructions_only' },
        bank: { enabled: banks.some((b) => b.isActive) },
      },
      /** True when VERCEL_TOKEN + VERCEL_PROJECT_ID are set (custom-domain TLS attach). */
      tlsAutomationConfigured: !!(env.VERCEL_TOKEN && env.VERCEL_PROJECT_ID),
    };
  }

  async updateAdminConfig(
    tenantId: string,
    patch: Partial<BrandingDto> & {
      ispName?: string;
      featureFlags?: Partial<TenantFeatures>;
      providers?: { mpesa?: { enabled?: boolean }; bank?: { enabled?: boolean } };
      notificationPrefs?: Partial<NotificationPrefs>;
      auth?: Omit<Partial<TenantAuthSettings>, 'identifiers'> & {
        identifiers?: Partial<TenantAuthSettings['identifiers']>;
      };
      sms?: { senderId?: string | null; platformFallback?: boolean };
    },
  ) {
    let dropped: string | null = null;
    await this.db.withTenant(tenantId, async (tx) => {
      if (patch.ispName) await tx.update(tenants).set({ name: patch.ispName }).where(eq(tenants.id, tenantId));
      const b: Partial<typeof tenantBranding.$inferInsert> = {};
      for (const k of ['appName', 'primaryColor', 'supportPhone', 'supportEmail', 'whatsappNumber', 'supportBanner'] as const) {
        if (patch[k] !== undefined) b[k] = patch[k] || null!;
      }
      if (patch.logoUrl !== undefined) {
        const [cur] = await tx.select({ key: tenantBranding.logoKey, url: tenantBranding.logoUrl }).from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId)).for('update');
        const key = cur?.key ?? this.uploads.logoKeyFromUrl(tenantId, cur?.url);
        const now = key ? this.uploads.publicUrlFor(key) : (cur?.url ?? '');
        // The settings page sends the logo back on every save: only a change counts.
        if (!patch.logoUrl) {
          b.logoUrl = null;
          b.logoKey = null;
          dropped = key;
        } else if (patch.logoUrl !== now && !this.uploads.logoKeyFromUrl(tenantId, patch.logoUrl)) {
          // (One of their own replaced logos means a page left open: the current logo stays.)
          // A linked picture skips every size check and shows visitors' addresses to someone else's site.
          throw badRequest('LOGO_UPLOAD_ONLY', 'Upload your logo as a file instead of linking to it');
        }
      }
      if (patch.landingHeadline !== undefined) {
        b.landingHeadline = sanitizePlainText(patch.landingHeadline, 120) || null;
      }
      if (patch.landingCtaLabel !== undefined) {
        b.landingCtaLabel = sanitizePlainText(patch.landingCtaLabel, 40) || null;
      }
      if (patch.landingCtaUrl !== undefined) {
        const raw = (patch.landingCtaUrl || '').trim();
        if (!raw) b.landingCtaUrl = null;
        else if (!/^https:\/\//i.test(raw) && !raw.startsWith('/')) {
          throw badRequest('LANDING_URL_INVALID', 'CTA URL must be https://… or a path starting with /');
        } else {
          b.landingCtaUrl = sanitizePlainText(raw, 500) || null;
        }
      }
      if (patch.fontHeading !== undefined) b.fontHeading = patch.fontHeading || null;
      if (patch.fontBody !== undefined) b.fontBody = patch.fontBody || null;
      if (b.appName === null) delete b.appName;
      if (b.primaryColor === null) delete b.primaryColor;
      if (Object.keys(b).length) await tx.update(tenantBranding).set(b).where(eq(tenantBranding.tenantId, tenantId));
      if (patch.featureFlags) {
        const [s] = await tx.select({ features: tenantSettings.features }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
        await tx
          .update(tenantSettings)
          .set({ features: { ...s.features, ...patch.featureFlags } })
          .where(eq(tenantSettings.tenantId, tenantId));
      }
      const settingsPatch: Partial<typeof tenantSettings.$inferInsert> = {};
      if (patch.notificationPrefs) {
        const [cur] = await tx.select({ prefs: tenantSettings.notificationPrefs }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
        const merged: NotificationPrefs = { ...(cur?.prefs ?? DEFAULT_NOTIFICATION_PREFS), ...patch.notificationPrefs };
        if (merged.channelOrder?.length) {
          merged.channelOrder = merged.channelOrder.filter((c, i, a) => a.indexOf(c) === i && (c === 'in_app' || c === 'sms'));
        }
        settingsPatch.notificationPrefs = merged;
      }
      if (patch.auth) {
        const [cur] = await tx.select({ auth: tenantSettings.auth }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
        const base = { ...DEFAULT_AUTH_SETTINGS, ...(cur?.auth ?? {}) };
        const merged: TenantAuthSettings = {
          passwordLogin: patch.auth.passwordLogin ?? base.passwordLogin,
          otpLogin: patch.auth.otpLogin ?? base.otpLogin,
          allowSmsPasswordReset: patch.auth.allowSmsPasswordReset ?? base.allowSmsPasswordReset,
          staffMfa: patch.auth.staffMfa ?? base.staffMfa ?? 'privileged',
          identifiers: {
            phone: patch.auth.identifiers?.phone ?? base.identifiers.phone,
            email: patch.auth.identifiers?.email ?? base.identifiers.email,
            accountNumber: patch.auth.identifiers?.accountNumber ?? base.identifiers.accountNumber,
          },
        };
        if (!merged.passwordLogin && !merged.otpLogin) {
          throw badRequest('AUTH_MODE_REQUIRED', 'Enable at least one of password or one-time code login');
        }
        if (!merged.identifiers.phone && !merged.identifiers.email && !merged.identifiers.accountNumber) {
          throw badRequest('AUTH_IDENTIFIER_REQUIRED', 'Enable at least one login identifier');
        }
        settingsPatch.auth = merged;
      }
      if (patch.sms) {
        if (patch.sms.senderId !== undefined) settingsPatch.smsSenderId = patch.sms.senderId?.trim() || null;
        if (patch.sms.platformFallback !== undefined) settingsPatch.smsPlatformFallback = patch.sms.platformFallback;
      }
      if (Object.keys(settingsPatch).length) {
        await tx.update(tenantSettings).set(settingsPatch).where(eq(tenantSettings.tenantId, tenantId));
      }
      if (patch.providers?.mpesa?.enabled !== undefined) {
        await tx
          .update(tenantCollectionAccounts)
          .set({ isActive: patch.providers.mpesa.enabled })
          .where(and(eq(tenantCollectionAccounts.tenantId, tenantId), eq(tenantCollectionAccounts.isDefault, true)));
      }
      if (patch.providers?.bank?.enabled !== undefined) {
        await tx.update(tenantBankAccounts).set({ isActive: patch.providers.bank.enabled }).where(eq(tenantBankAccounts.tenantId, tenantId));
      }
    });
    if (patch.sms) this.smsRouter.invalidate(tenantId);
    if (dropped) await this.uploads.removeLogo(dropped);
    return this.adminConfig(tenantId);
  }

  // ---------------- Collection accounts ----------------

  async listCollectionAccounts(tenantId: string): Promise<CollectionAccountDto[]> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(tenantCollectionAccounts)
        .where(eq(tenantCollectionAccounts.tenantId, tenantId))
        .orderBy(desc(tenantCollectionAccounts.isDefault), asc(tenantCollectionAccounts.createdAt)),
    );
    return rows.map(toCollectionDto);
  }

  private secretColumns(tenantId: string, input: Partial<CollectionAccountInput>) {
    const out: Partial<typeof tenantCollectionAccounts.$inferInsert> = {};
    if (input.consumerKey !== undefined) {
      out.consumerKeyEnc = input.consumerKey ? encryptSecret(input.consumerKey, tenantId) : null;
      out.consumerKeyLast4 = last4(input.consumerKey);
    }
    if (input.consumerSecret !== undefined) {
      out.consumerSecretEnc = input.consumerSecret ? encryptSecret(input.consumerSecret, tenantId) : null;
    }
    if (input.passkey !== undefined) {
      out.passkeyEnc = input.passkey ? encryptSecret(input.passkey, tenantId) : null;
      out.passkeyLast4 = last4(input.passkey);
    }
    if (input.paystackSecretKey !== undefined) {
      out.paystackSecretKeyEnc = input.paystackSecretKey ? encryptSecret(input.paystackSecretKey, tenantId) : null;
      out.paystackSecretKeyLast4 = last4(input.paystackSecretKey);
    }
    if (input.paystackWebhookSecret !== undefined) {
      out.paystackWebhookSecretEnc = input.paystackWebhookSecret ? encryptSecret(input.paystackWebhookSecret, tenantId) : null;
    }
    return out;
  }

  async createCollectionAccount(tenantId: string, input: CollectionAccountInput): Promise<CollectionAccountDto> {
    if (input.type === 'till' && !input.tillNumber) throw badRequest('TILL_NUMBER_REQUIRED', 'Enter the till number customers pay to');
    const values = {
      tenantId,
      type: input.type,
      shortcode: input.type === 'paystack' ? null : (input.shortcode ?? null),
      tillNumber: input.type === 'till' ? input.tillNumber ?? null : null,
      displayName: input.displayName,
      collectionMode: input.collectionMode,
      credentialMode: input.credentialMode,
      environment: input.environment,
      webhookToken: randomToken(24),
      isActive: input.isActive ?? true,
      ...this.secretColumns(tenantId, input),
    };
    assertModeSupported({ consumerKeyEnc: null, consumerSecretEnc: null, passkeyEnc: null, paystackSecretKeyEnc: null, ...values });
    return this.db.withTenant(tenantId, async (tx) => {
      const existing = await tx.select({ id: tenantCollectionAccounts.id }).from(tenantCollectionAccounts).limit(1);
      const isDefault = input.isDefault ?? existing.length === 0;
      if (isDefault) {
        await tx.update(tenantCollectionAccounts).set({ isDefault: false }).where(eq(tenantCollectionAccounts.tenantId, tenantId));
      }
      const [row] = await tx.insert(tenantCollectionAccounts).values({ ...values, isDefault }).returning();
      return toCollectionDto(row);
    });
  }

  async updateCollectionAccount(tenantId: string, id: string, input: Partial<CollectionAccountInput>): Promise<CollectionAccountDto> {
    return this.db.withTenant(tenantId, async (tx) => {
      const [current] = await tx
        .select()
        .from(tenantCollectionAccounts)
        .where(and(eq(tenantCollectionAccounts.id, id), eq(tenantCollectionAccounts.tenantId, tenantId)));
      if (!current) throw notFound('Collection account');
      const patch: Partial<typeof tenantCollectionAccounts.$inferInsert> = { ...this.secretColumns(tenantId, input) };
      for (const k of ['type', 'shortcode', 'tillNumber', 'displayName', 'collectionMode', 'credentialMode', 'environment', 'isActive'] as const) {
        if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
      }
      if (input.shortcode && input.shortcode !== current.shortcode) patch.c2bRegisteredAt = null;
      assertModeSupported({ ...current, ...patch });
      if (input.isDefault) {
        await tx
          .update(tenantCollectionAccounts)
          .set({ isDefault: false })
          .where(and(eq(tenantCollectionAccounts.tenantId, tenantId), ne(tenantCollectionAccounts.id, id)));
        patch.isDefault = true;
      }
      const [row] = await tx.update(tenantCollectionAccounts).set(patch).where(eq(tenantCollectionAccounts.id, id)).returning();
      return toCollectionDto(row);
    });
  }

  async markC2bRegistration(tenantId: string, id: string, error: string | null) {
    await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(tenantCollectionAccounts)
        .set(error ? { c2bLastError: error } : { c2bRegisteredAt: new Date(), c2bLastError: null })
        .where(eq(tenantCollectionAccounts.id, id)),
    );
  }

  async getCollectionRow(tenantId: string, id: string): Promise<CollectionRow> {
    const [row] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(tenantCollectionAccounts)
        .where(and(eq(tenantCollectionAccounts.id, id), eq(tenantCollectionAccounts.tenantId, tenantId))),
    );
    if (!row) throw notFound('Collection account');
    return row;
  }

  // ---------------- Bank accounts ----------------

  async listBankAccounts(tenantId: string, activeOnly = false) {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(tenantBankAccounts)
        .where(activeOnly ? and(eq(tenantBankAccounts.tenantId, tenantId), eq(tenantBankAccounts.isActive, true)) : eq(tenantBankAccounts.tenantId, tenantId))
        .orderBy(asc(tenantBankAccounts.sortOrder), asc(tenantBankAccounts.createdAt)),
    );
    return rows.map((r) => ({
      id: r.id,
      bankName: r.bankName,
      accountName: r.accountName,
      accountNumber: r.accountNumber,
      branch: r.branch,
      swiftCode: r.swiftCode,
      bankPaybill: r.bankPaybill,
      instructions: r.instructions,
      isActive: r.isActive,
      sortOrder: r.sortOrder,
    }));
  }

  async upsertBankAccount(tenantId: string, id: string | null, input: Omit<typeof tenantBankAccounts.$inferInsert, 'tenantId' | 'id'>) {
    await this.db.withTenant(tenantId, async (tx) => {
      if (id) {
        const res = await tx
          .update(tenantBankAccounts)
          .set(input)
          .where(and(eq(tenantBankAccounts.id, id), eq(tenantBankAccounts.tenantId, tenantId)))
          .returning({ id: tenantBankAccounts.id });
        if (!res.length) throw notFound('Bank account');
      } else {
        await tx.insert(tenantBankAccounts).values({ ...input, tenantId });
      }
    });
    return this.listBankAccounts(tenantId);
  }

  async deleteBankAccount(tenantId: string, id: string) {
    await this.db.withTenant(tenantId, (tx) =>
      tx.delete(tenantBankAccounts).where(and(eq(tenantBankAccounts.id, id), eq(tenantBankAccounts.tenantId, tenantId))),
    );
    return { success: true };
  }
}
