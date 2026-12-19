import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { promises as dns } from 'node:dns';
import { setCorsCustomDomainChecker } from '../common/cors-custom-domains';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { customDomains, tenants, type CustomDomainStatus } from '../database/schema';
import { badRequest, conflict, notFound } from '../common/errors';
import { VercelDomainsService } from './vercel-domains.service';

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export interface CustomDomainDto {
  id: string;
  hostname: string;
  status: CustomDomainStatus;
  verifiedAt: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  createdAt: string;
  /** DNS target the ISP must CNAME to (Vercel). */
  cnameTarget: string;
  /** True when VERCEL_TOKEN + VERCEL_PROJECT_ID are set on the API. */
  tlsAutomationConfigured: boolean;
  /** Last Vercel attach outcome for this verify (null if not attempted / not configured). */
  tlsAttached: boolean | null;
  tlsError: string | null;
}

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.$/, '');
}

function toDto(
  row: typeof customDomains.$inferSelect,
  tls?: { attached: boolean | null; error: string | null },
): CustomDomainDto {
  return {
    id: row.id,
    hostname: row.hostname,
    status: row.status,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastCheckAt: row.lastCheckAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    cnameTarget: env.CUSTOM_DOMAIN_CNAME_TARGET,
    tlsAutomationConfigured: !!(env.VERCEL_TOKEN && env.VERCEL_PROJECT_ID),
    tlsAttached: tls?.attached ?? null,
    tlsError: tls?.error ?? null,
  };
}

/**
 * Manages per-tenant custom hostnames and keeps an in-memory allowlist for CORS
 * (SPA on portal.isp.co.ke → API on api.netport.co.ke).
 */
@Injectable()
export class CustomDomainsService implements OnModuleInit {
  /** Lowercase hostnames with status=active — used by CORS. */
  private activeHosts = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly vercel: VercelDomainsService,
  ) {}

  async onModuleInit() {
    setCorsCustomDomainChecker((hostname) => this.isActiveCustomHost(hostname));
    await this.refreshActiveCache().catch(() => undefined);
  }

  isActiveCustomHost(hostname: string): boolean {
    return this.activeHosts.has(normalizeHostname(hostname));
  }

  async refreshActiveCache(): Promise<void> {
    const rows = await this.db.asSystem((tx) =>
      tx.select({ hostname: customDomains.hostname }).from(customDomains).where(eq(customDomains.status, 'active')),
    );
    this.activeHosts = new Set(rows.map((r) => normalizeHostname(r.hostname)));
  }

  /** Resolve an active custom hostname to a tenant slug (system / public). */
  async tenantSlugForHostname(hostname: string): Promise<string | null> {
    const host = normalizeHostname(hostname);
    if (!host) return null;
    const [row] = await this.db.asSystem((tx) =>
      tx
        .select({ slug: tenants.slug, status: customDomains.status })
        .from(customDomains)
        .innerJoin(tenants, eq(tenants.id, customDomains.tenantId))
        .where(and(sql`lower(${customDomains.hostname}) = ${host}`, eq(customDomains.status, 'active')))
        .limit(1),
    );
    return row?.slug ?? null;
  }

  async list(tenantId: string): Promise<CustomDomainDto[]> {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select()
        .from(customDomains)
        .where(eq(customDomains.tenantId, tenantId))
        .orderBy(asc(customDomains.createdAt)),
    );
    return rows.map((row) => toDto(row));
  }

  async add(tenantId: string, hostnameRaw: string): Promise<CustomDomainDto> {
    const hostname = normalizeHostname(hostnameRaw);
    if (!HOSTNAME_RE.test(hostname)) {
      throw badRequest('INVALID_HOSTNAME', 'Enter a valid hostname like portal.yourisp.co.ke');
    }
    const base = env.TENANT_BASE_DOMAIN.toLowerCase();
    if (hostname === base || hostname.endsWith(`.${base}`)) {
      throw badRequest('RESERVED_HOSTNAME', `Use a domain you own — not *.${base}`);
    }
    if (['localhost', '127.0.0.1'].includes(hostname)) {
      throw badRequest('INVALID_HOSTNAME', 'Localhost cannot be a custom domain');
    }

    try {
      const [row] = await this.db.withTenant(tenantId, (tx) =>
        tx
          .insert(customDomains)
          .values({ tenantId, hostname, status: 'pending' })
          .returning(),
      );
      return toDto(row);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '';
      if (msg.includes('custom_domains_hostname_uq') || msg.includes('unique')) {
        throw conflict('HOSTNAME_TAKEN', 'That hostname is already registered');
      }
      throw e;
    }
  }

  async remove(tenantId: string, id: string): Promise<{ success: true }> {
    const deleted = await this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx
        .delete(customDomains)
        .where(and(eq(customDomains.id, id), eq(customDomains.tenantId, tenantId)))
        .returning({ hostname: customDomains.hostname });
      return row;
    });
    if (!deleted) throw notFound('Custom domain');
    this.activeHosts.delete(normalizeHostname(deleted.hostname));
    return { success: true };
  }

  /**
   * Checks that hostname has a CNAME to CUSTOM_DOMAIN_CNAME_TARGET (or resolves to it).
   * On success → status active, then attach to Vercel project for TLS when configured.
   * Otherwise pending/failed with last_error.
   */
  async verify(tenantId: string, id: string): Promise<CustomDomainDto> {
    const row = await this.db.withTenant(tenantId, async (tx) => {
      const [r] = await tx
        .select()
        .from(customDomains)
        .where(and(eq(customDomains.id, id), eq(customDomains.tenantId, tenantId)))
        .limit(1);
      return r ?? null;
    });
    if (!row) throw notFound('Custom domain');

    const target = env.CUSTOM_DOMAIN_CNAME_TARGET.toLowerCase().replace(/\.$/, '');
    const now = new Date();
    let ok = false;
    let error: string | null = null;

    try {
      const cnames = await dns.resolveCname(row.hostname);
      const normalized = cnames.map((c) => c.toLowerCase().replace(/\.$/, ''));
      ok = normalized.some((c) => c === target || c.endsWith(`.${target}`));
      if (!ok) {
        error = `CNAME currently points to ${normalized.join(', ') || '(none)'}; expected ${target}`;
      }
    } catch (e: unknown) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'ENODATA' || code === 'ENOTFOUND') {
        // Some setups use A/ALIAS at the apex; try resolving and note CNAME missing.
        error = `No CNAME found for ${row.hostname}. Add a CNAME record pointing to ${target}`;
      } else {
        error = e instanceof Error ? e.message : 'DNS lookup failed';
      }
    }

    let tlsAttached: boolean | null = null;
    let tlsError: string | null = null;

    if (ok) {
      const tls = await this.vercel.ensureDomain(row.hostname);
      if (tls.configured) {
        tlsAttached = tls.attached;
        tlsError = tls.error;
        if (!tls.attached && tls.error) {
          error = `CNAME OK, but Vercel TLS attach failed: ${tls.error}`;
        }
      }
    }

    const status: CustomDomainStatus = ok ? 'active' : 'failed';
    const [updated] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(customDomains)
        .set({
          status,
          verifiedAt: ok ? now : null,
          lastCheckAt: now,
          lastError: error,
          updatedAt: now,
        })
        .where(eq(customDomains.id, id))
        .returning(),
    );

    const host = normalizeHostname(row.hostname);
    if (ok) this.activeHosts.add(host);
    else this.activeHosts.delete(host);

    return toDto(updated, { attached: tlsAttached, error: tlsError });
  }
}
