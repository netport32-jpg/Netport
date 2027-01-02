import { EntitlementsService } from '../entitlements/entitlements.service';
import { BRAND_FONT_IDS } from './brand-fonts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentPrincipal, CurrentStaff, Principals, Public, RequireAnyPermission, RequirePermissions, RequireStepUp } from '../common/decorators';
import { assertStepUp } from '../common/step-up';
import type { Principal, StaffPrincipal } from '../common/principal';
import { listOf } from '../common/pagination';
import { zBody, zPatch } from '../common/zod.pipe';
import { badRequest, forbidden, notFound } from '../common/errors';
import { SETTINGS_PARTS, type SettingsPart } from '../common/permissions';
import { CustomDomainsService } from './custom-domains.service';
import { TenantResolver } from './tenant-resolver.service';
import { TenantSettingsService } from './tenant-settings.service';
import { LegalService } from './legal.service';
import { buildEmbedScript } from './public-embed';
import { UploadsService } from '../uploads/uploads.service';
import { TwaService } from '../twa/twa.service';
import { DarajaService } from '../payments/mpesa/daraja.service';

const hex = z.string().trim().regex(/^#?[0-9a-fA-F]{6}$/, 'Use a 6-digit hex color');
const optionalText = (max: number) => z.string().trim().max(max).optional();

/** A page of the portal, or a secure web address. Never `javascript:`: customers click this. */
const linkTarget = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^\/(?![/\\])/.test(v) || (z.url({ protocol: /^https$/ }).safeParse(v).success && !new URL(v).username), 'Use an https:// address, or a page like /auth/login');

const configSchema = z
  .object({
    ispName: z.string().trim().min(2).max(80).optional(),
    appName: z.string().trim().min(2).max(60).optional(),
    primaryColor: hex.optional(),
    logoUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(500)]).optional(),
    supportPhone: optionalText(20),
    supportEmail: z.union([z.literal(''), z.email()]).optional(),
    whatsappNumber: optionalText(20),
    supportBanner: optionalText(160),
    landingHeadline: optionalText(120),
    landingCtaLabel: optionalText(40),
    landingCtaUrl: z.union([z.literal(''), linkTarget]).optional(),
    fontHeading: z.union([z.literal(''), z.enum(BRAND_FONT_IDS)]).optional(),
    fontBody: z.union([z.literal(''), z.enum(BRAND_FONT_IDS)]).optional(),
    featureFlags: z
      .object({
        routerSelfService: z.boolean(),
        referrals: z.boolean(),
        campaigns: z.boolean(),
        selfServicePause: z.boolean(),
        pauseMaxDays: z.number().int().min(1).max(90),
        pausesPerYear: z.number().int().min(1).max(12),
        selfServiceReboot: z.boolean(),
        speedTestUrl: z.url({ protocol: /^https$/ }).max(200).nullable(),
      })
      .partial()
      .strict()
      .optional(),
    notificationPrefs: z
      .object({
        enableSmsRenewals: z.boolean().optional(),
        enableInApp: z.boolean().optional(),
        channelOrder: z.array(z.enum(['in_app', 'sms'])).min(1).max(2).optional(),
        whatsappFirst: z.boolean().optional(),
      })
      .strict()
      .optional(),
    auth: z
      .object({
        passwordLogin: z.boolean().optional(),
        otpLogin: z.boolean().optional(),
        allowSmsPasswordReset: z.boolean().optional(),
        /** Two-step sign-in for staff: owners and privileged roles always; 'all' = everyone. */
        staffMfa: z.enum(['privileged', 'all']).optional(),
        identifiers: z
          .object({
            phone: z.boolean().optional(),
            email: z.boolean().optional(),
            accountNumber: z.boolean().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    sms: z
      .object({
        senderId: z.string().trim().max(20).nullable().optional(),
        platformFallback: z.boolean().optional(),
      })
      .strict()
      .optional(),
    providers: z
      .object({
        mpesa: z.object({ enabled: z.boolean() }).passthrough().optional(),
        bank: z.object({ enabled: z.boolean() }).passthrough().optional(),
      })
      .passthrough()
      .optional(),
  })
  .strict();

type ConfigField = keyof z.infer<typeof configSchema>;
/** Which part of the settings each field belongs to: the same parts as the tabs in the console. */
const FIELD_PART: Record<ConfigField, SettingsPart> = Object.fromEntries(
  Object.keys(configSchema.shape).map((k) => [k, k === 'featureFlags' || k === 'auth' ? 'settings.app' : k === 'notificationPrefs' || k === 'sms' ? 'settings.messages' : k === 'providers' ? 'settings.payments' : 'settings.brand']),
) as Record<ConfigField, SettingsPart>;

function assertSettingsParts(s: StaffPrincipal, body: z.infer<typeof configSchema>) {
  const need = new Set(Object.entries(body).flatMap(([k, v]) => (v === undefined ? [] : [FIELD_PART[k as ConfigField]])));
  if ([...need].some((p) => !s.permissions.has(p))) throw forbidden("Your role can't change this part of the settings.", 'MISSING_PERMISSION');
}

const secret = z.string().trim().min(4).max(512).nullable().optional();
const collectionSchema = z
  .object({
    type: z.enum(['paybill', 'till', 'paystack']),
    /** Required for paybill/till (checked in the service); unused for paystack. */
    shortcode: z.string().trim().regex(/^\d{5,8}$/, 'Shortcode is 5-8 digits').optional(),
    tillNumber: z.string().trim().regex(/^\d{5,8}$/).nullable().optional(),
    displayName: z.string().trim().min(2).max(60),
    collectionMode: z.enum(['instructions_only', 'c2b_confirmation', 'stk_live']).default('instructions_only'),
    credentialMode: z.enum(['tenant_app', 'platform_app']).default('tenant_app'),
    environment: z.enum(['sandbox', 'production']).default('production'),
    consumerKey: secret,
    consumerSecret: secret,
    passkey: secret,
    paystackSecretKey: z.string().trim().regex(/^sk_(live|test)_[A-Za-z0-9]{16,80}$/, 'Paste the secret key from Paystack (starts with sk_live_ or sk_test_)').nullable().optional(),
    paystackWebhookSecret: z.string().trim().regex(/^whsec_[A-Za-z0-9_]{8,120}$/, 'Paste the webhook signing secret (starts with whsec_)').nullable().optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const bankSchema = z
  .object({
    bankName: z.string().trim().min(2).max(80),
    accountName: z.string().trim().min(2).max(120),
    accountNumber: z.string().trim().min(4).max(40),
    branch: z.string().trim().max(80).nullable().optional(),
    swiftCode: z.string().trim().max(20).nullable().optional(),
    bankPaybill: z.string().trim().regex(/^\d{5,8}$/).nullable().optional(),
    instructions: z.string().trim().max(500).nullable().optional(),
    isActive: z.boolean().default(true),
    sortOrder: z.coerce.number().int().min(0).max(100).default(0),
  })
  .strict();

const legalSchema = z
  .object({
    terms: z.string().max(60_000).nullable().optional(),
    privacy: z.string().max(60_000).nullable().optional(),
    refunds: z.string().max(60_000).nullable().optional(),
    complaints: z.string().max(60_000).nullable().optional(),
    outageCredit: z.string().max(60_000).nullable().optional(),
    requireAcceptance: z.boolean().optional(),
    /** New version: subscribers are asked to accept again. */
    publish: z.boolean().optional(),
  })
  .strict();
const domainSchema = z.object({ hostname: z.string().trim().min(3).max(253) }).strict();

@Controller()
export class TenantController {
  constructor(
    private readonly settings: TenantSettingsService,
    private readonly tenants: TenantResolver,
    private readonly legal: LegalService,
    private readonly domains: CustomDomainsService,
    private readonly daraja: DarajaService,
    private readonly uploads: UploadsService,
    private readonly twa: TwaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** Branding for the portal at this subdomain / custom domain / X-Tenant-Slug. No secrets. */
  @Public()
  @Get('public/tenant')
  async publicTenant(@Req() req: Request) {
    const t = await this.tenants.require(req);
    return this.settings.publicProfile(t.id);
  }

  /** The ISP's terms of service and policies (plain text) for its public pages. */
  @Public()
  @Get('public/legal')
  async publicLegal(@Req() req: Request) {
    const t = await this.tenants.require(req);
    return { ispName: t.name, ...(await this.legal.get(t.id)) };
  }

  @RequirePermissions('settings.app')
  @Get('tenant/legal')
  legalDocs(@CurrentStaff() s: StaffPrincipal) {
    return this.legal.get(s.tenantId);
  }

  @RequirePermissions('settings.app')
  @Audit('settings.legal_update', 'tenant_legal')
  @Put('tenant/legal')
  setLegal(@CurrentStaff() s: StaffPrincipal, @Body(zBody(legalSchema)) b: z.infer<typeof legalSchema>) {
    return this.legal.update(s.tenantId, b);
  }

  /** Alias preferred by the white-label SPA (`GET /public/tenant-branding`). */
  @Public()
  @Get('public/tenant-branding')
  async publicTenantBranding(@Req() req: Request) {
    return this.publicTenant(req);
  }

  /** Live embed branding JSON (public). Used by the embed script so snippet never needs re-pasting. */
  @Public()
  @Get('public/embed/:slug/config')
  async embedConfig(@Param('slug') slug: string, @Res({ passthrough: true }) res: Response) {
    const t = await this.tenants.bySlug(slug);
    if (!t) throw notFound('ISP workspace', 'TENANT_NOT_FOUND');
    // Public branding: any website may read it.
    if (!res.getHeader('Access-Control-Allow-Origin')) res.setHeader('Access-Control-Allow-Origin', '*');
    return this.settings.embedConfig(t.id);
  }

  /**
   * Drop-in script: `<script src="…/public/embed/{slug}.js" async></script>`
   * Banner, or a button in `<div data-netport-install></div>`. Opens the ISP's install page.
   */
  @Public()
  @Get('public/embed/:file')
  async embedScript(@Param('file') file: string, @Res() res: Response) {
    if (file.endsWith('/config') || file === 'config') {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Use /public/embed/:slug/config' });
      return;
    }
    if (!file.toLowerCase().endsWith('.js')) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    const slug = file.slice(0, -3);
    const t = await this.tenants.bySlug(slug);
    if (!t) {
      res.status(404).type('application/javascript').send('/* tenant not found */');
      return;
    }
    res
      .setHeader('Cache-Control', 'public, max-age=300')
      .setHeader('Access-Control-Allow-Origin', res.getHeader('Access-Control-Allow-Origin') ?? '*')
      .type('application/javascript')
      .send(buildEmbedScript(await this.settings.embedConfig(t.id)));
  }

  /** Per-tenant PWA web manifest: `{slug}.webmanifest` for customers, `{slug}.staff.webmanifest` for staff. */
  @Public()
  @Get('public/manifest/:file')
  async tenantManifest(@Param('file') file: string, @Res() res: Response) {
    if (!file.toLowerCase().endsWith('.webmanifest')) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    let slug = file.slice(0, -'.webmanifest'.length);
    const staff = slug.endsWith('.staff');
    if (staff) slug = slug.slice(0, -'.staff'.length);
    const t = await this.tenants.bySlug(slug);
    if (!t) throw notFound('ISP workspace', 'TENANT_NOT_FOUND');
    const manifest = await this.settings.pwaManifest(t.id, staff ? 'staff' : 'customer');
    res
      .setHeader('Cache-Control', 'public, max-age=120')
      .type('application/manifest+json')
      .json(manifest);
  }

  /** Serve locally stored uploads (dev / no S3). Keys look like `tenants/{id}/logo-….png`. */
  @Public()
  @Get('public/uploads/tenants/:tenantId/:file')
  async serveUpload(
    @Param('tenantId') tenantId: string,
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    const key = `tenants/${tenantId}/${file}`;
    const opened = await this.uploads.openPublic(key);
    if (!opened) throw notFound('File', 'UPLOAD_NOT_FOUND');
    res.setHeader('Content-Type', opened.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    // The name is random and never reused, so the file can be cached for a long time.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.end(opened.body);
  }

  /** Branding of the caller's own tenant (staff, subscribers and resellers; nothing private). */
  @Principals('staff', 'subscriber', 'reseller')
  @Get('tenant/branding')
  branding(@CurrentPrincipal() p: Principal) {
    if (p.type === 'platform_owner') throw forbidden('Not available to platform owners', 'FORBIDDEN');
    return this.settings.publicProfile(p.tenantId);
  }

  /** Logo file upload (PNG/JPEG/WebP, up to 2 MB and 4000 x 4000). Redrawn at 512 pixels with square app icons. */
  @RequirePermissions('settings.brand')
  @Audit('branding.logo_upload', 'tenant_branding')
  @Post('tenant/logo')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    }),
  )
  async uploadLogo(@CurrentStaff() s: StaffPrincipal, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw badRequest('UPLOAD_EMPTY', 'Attach a logo file as multipart field "file"');
    const out = await this.settings.setLogoFromUpload(s.tenantId, file);
    await this.twa.bumpVersion(s.tenantId);
    return out;
  }

  // ---------- Custom domains (white-label) ----------

  @RequirePermissions('settings.app')
  @Get('tenant/domains')
  async listDomains(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.domains.list(s.tenantId));
  }

  @RequirePermissions('settings.app')
  @Audit('domain.create', 'custom_domain')
  @Post('tenant/domains')
  async addDomain(@CurrentStaff() s: StaffPrincipal, @Body(zBody(domainSchema)) body: z.infer<typeof domainSchema>) {
    await this.entitlements.assertFeature(s.tenantId, 'custom_domain');
    return this.domains.add(s.tenantId, body.hostname);
  }

  @RequirePermissions('settings.app')
  @Audit('domain.verify', 'custom_domain')
  @Post('tenant/domains/:id/verify')
  verifyDomain(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.domains.verify(s.tenantId, id);
  }

  @RequirePermissions('settings.app')
  @Audit('domain.delete', 'custom_domain')
  @Delete('tenant/domains/:id')
  deleteDomain(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.domains.remove(s.tenantId, id);
  }

  @RequireAnyPermission(...SETTINGS_PARTS)
  @Get('tenant/config')
  config(@CurrentStaff() s: StaffPrincipal) {
    return this.settings.adminConfig(s.tenantId);
  }

  @RequireAnyPermission(...SETTINGS_PARTS)
  @Audit('settings.update', 'tenant_settings')
  @Patch('tenant/config')
  async updateConfig(@CurrentStaff() s: StaffPrincipal, @Body(zBody(configSchema)) body: z.infer<typeof configSchema>) {
    assertSettingsParts(s, body);
    if (body.auth?.staffMfa !== undefined) assertStepUp(s);
    const primaryColor = body.primaryColor ? (body.primaryColor.startsWith('#') ? body.primaryColor : `#${body.primaryColor}`) : undefined;
    const out = await this.settings.updateAdminConfig(s.tenantId, { ...body, primaryColor });
    // The Android app bakes in name, colour and icon: a new build is due.
    if (body.appName !== undefined || primaryColor !== undefined || body.logoUrl !== undefined) await this.twa.bumpVersion(s.tenantId);
    return out;
  }

  // ---------- M-Pesa collection accounts ----------

  @RequirePermissions('settings.payments')
  @Get('tenant/collection-accounts')
  async listCollection(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.settings.listCollectionAccounts(s.tenantId));
  }

  @RequirePermissions('settings.payments')
  @RequireStepUp()
  @Audit('collection_account.create', 'collection_account')
  @Post('tenant/collection-accounts')
  createCollection(@CurrentStaff() s: StaffPrincipal, @Body(zBody(collectionSchema)) body: z.infer<typeof collectionSchema>) {
    return this.settings.createCollectionAccount(s.tenantId, body);
  }

  @RequirePermissions('settings.payments')
  @RequireStepUp()
  @Audit('collection_account.update', 'collection_account')
  @Patch('tenant/collection-accounts/:id')
  updateCollection(
    @CurrentStaff() s: StaffPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zBody(zPatch(collectionSchema))) body: Partial<z.infer<typeof collectionSchema>>,
  ) {
    return this.settings.updateCollectionAccount(s.tenantId, id, body);
  }

  /** Calls Daraja C2B Register URL with this tenant's callback URLs. */
  @RequirePermissions('settings.payments')
  @Audit('collection_account.register_c2b', 'collection_account')
  @Post('tenant/collection-accounts/:id/register-c2b')
  registerC2b(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.daraja.registerC2bForAccount(s.tenantId, id);
  }

  /** Verifies the Daraja consumer key/secret by requesting an OAuth token. */
  @RequirePermissions('settings.payments')
  @Post('tenant/collection-accounts/:id/test')
  testCollection(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.daraja.testAccount(s.tenantId, id);
  }

  // ---------- Bank accounts ----------

  @RequirePermissions('settings.payments')
  @Get('tenant/bank-accounts')
  async listBanks(@CurrentStaff() s: StaffPrincipal) {
    return listOf(await this.settings.listBankAccounts(s.tenantId));
  }

  @RequirePermissions('settings.payments')
  @Audit('bank_account.create', 'bank_account')
  @Post('tenant/bank-accounts')
  async createBank(@CurrentStaff() s: StaffPrincipal, @Body(zBody(bankSchema)) body: z.infer<typeof bankSchema>) {
    return listOf(await this.settings.upsertBankAccount(s.tenantId, null, body));
  }

  @RequirePermissions('settings.payments')
  @Audit('bank_account.update', 'bank_account')
  @Put('tenant/bank-accounts/:id')
  async updateBank(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(bankSchema)) body: z.infer<typeof bankSchema>) {
    return listOf(await this.settings.upsertBankAccount(s.tenantId, id, body));
  }

  @RequirePermissions('settings.payments')
  @Audit('bank_account.delete', 'bank_account')
  @Delete('tenant/bank-accounts/:id')
  deleteBank(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.settings.deleteBankAccount(s.tenantId, id);
  }
}
