import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { tenants, type TenantStatus } from '../database/schema';
import { badRequest, notFound } from '../common/errors';
import { CustomDomainsService } from './custom-domains.service';

export interface PublicTenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
}

/** Labels that never identify a tenant (platform / marketing hosts). */
export const RESERVED_SUBDOMAINS = new Set([
  'www',
  'app',
  'api',
  'admin',
  'platform',
  'staff',
  'mail',
  'status',
  'docs',
  'signup',
]);

/**
 * More names no new ISP may take: our own servers (hub1, ns1…), mail hosts, and names that would
 * look like NetPort itself. Checked at sign-up only, so an ISP that already has one keeps its address.
 */
const RESERVED_AT_SIGNUP =
  /^(?:(?:hub|ns|mx)-?\d*|smtp|imap|pop3?|webmail|autodiscover|autoconfig|ftp|vpn|radius|cdn|assets|static|staging|netport|login|auth|account|billing|pay|payments|support|help|security)$/;

export const isReservedForSignup = (slug: string): boolean => RESERVED_SUBDOMAINS.has(slug) || RESERVED_AT_SIGNUP.test(slug);

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Anyone can name a workspace in a header: remember only so many answers. */
const CACHE_MAX = 5_000;

/**
 * Public routes only (branding, subscriber OTP, referral landing).
 *
 * Resolution order:
 *   1. `X-Tenant-Slug` (frontend already resolved subdomain / remembered slug)
 *   2. Custom domain via `X-Tenant-Host` (browser hostname on a different API origin)
 *   3. Subdomain of `TENANT_BASE_DOMAIN` from `X-Tenant-Host` or request Host
 *
 * Authenticated routes ignore these and use the tenant in the access token.
 */
@Injectable()
export class TenantResolver {
  private cache = new Map<string, { at: number; tenant: PublicTenant | null }>();

  constructor(
    private readonly db: DatabaseService,
    private readonly domains: CustomDomainsService,
  ) {}

  /** Browser hostname the SPA is served from (custom domain or tenant subdomain). */
  browserHost(req: Request): string | null {
    const fromHeader = req.header('x-tenant-host')?.trim().toLowerCase().split(':')[0];
    if (fromHeader) return fromHeader;
    const host = (req.header('x-forwarded-host') ?? req.header('host') ?? '').split(':')[0].toLowerCase();
    return host || null;
  }

  slugFromSubdomain(hostname: string | null): string | null {
    if (!hostname) return null;
    const base = env.TENANT_BASE_DOMAIN.toLowerCase();
    if (!base || base === 'localhost') return null;
    if (hostname.endsWith(`.${base}`)) {
      const label = hostname.slice(0, -(base.length + 1)).split('.').pop() ?? '';
      if (label && !RESERVED_SUBDOMAINS.has(label)) return label;
    }
    return null;
  }

  async slugFromRequest(req: Request): Promise<string | null> {
    const header = req.header('x-tenant-slug')?.trim().toLowerCase();
    if (header) return header;

    const host = this.browserHost(req);
    if (!host) return null;

    // Custom domain first (portal.acmeisp.co.ke).
    const fromCustom = await this.domains.tenantSlugForHostname(host);
    if (fromCustom) return fromCustom;

    return this.slugFromSubdomain(host);
  }

  async bySlug(slug: string): Promise<PublicTenant | null> {
    if (!SLUG.test(slug)) return null;
    const hit = this.cache.get(slug);
    if (hit && Date.now() - hit.at < 30_000) return hit.tenant;
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ id: tenants.id, slug: tenants.slug, name: tenants.name, status: tenants.status })
        .from(tenants)
        .where(and(eq(tenants.slug, slug), isNull(tenants.deletedAt)))
        .limit(1),
    );
    const tenant = row ?? null;
    if (this.cache.size >= CACHE_MAX) this.cache.clear();
    this.cache.set(slug, { at: Date.now(), tenant });
    return tenant;
  }

  invalidate(slug: string): void {
    this.cache.delete(slug);
  }

  /**
   * The only workspace a page on this origin may act for: the ISP whose address it is. Null for
   * NetPort's own addresses (which serve every ISP) and for callers that are not browsers.
   */
  async slugOfOrigin(origin: string | undefined): Promise<{ slug: string | null } | null> {
    if (!origin || env.CORS_ORIGINS.includes(origin)) return null;
    let host: string;
    try {
      host = new URL(origin).hostname.toLowerCase();
    } catch {
      return { slug: null };
    }
    return { slug: (await this.domains.tenantSlugForHostname(host)) ?? this.slugFromSubdomain(host) };
  }

  /** The workspace this request names (host or header), or null when it names none. */
  async optional(req: Request): Promise<PublicTenant | null> {
    const slug = await this.slugFromRequest(req);
    if (!slug) return null;
    const tenant = await this.bySlug(slug);
    if (!tenant || tenant.status === 'cancelled') throw notFound('ISP workspace', 'TENANT_NOT_FOUND');
    return tenant;
  }

  /** Resolve or throw. Cancelled tenants are treated as unknown. */
  async require(req: Request): Promise<PublicTenant> {
    const slug = await this.slugFromRequest(req);
    if (!slug) throw badRequest('TENANT_REQUIRED', 'Open this page from your ISP portal address');
    const tenant = await this.bySlug(slug);
    if (!tenant || tenant.status === 'cancelled') throw notFound('ISP workspace', 'TENANT_NOT_FOUND');
    return tenant;
  }
}
