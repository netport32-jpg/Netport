/**
 * White-label host detection for the SPA.
 *
 * Subscribers never type an ISP slug on a branded surface. The tenant comes from:
 *   a) Custom domain (portal.acmeisp.co.ke) — resolved via API + X-Tenant-Host
 *   b) Subdomain ({slug}.{VITE_TENANT_BASE_DOMAIN})
 *   c) Localhost: VITE_DEV_TENANT_SLUG or ?tenant= (engineers)
 *   d) VITE_TENANT_SUBDOMAINS=false: ?tenant= on the app host itself (no wildcard DNS yet)
 *
 * NetPort marketing lives on the apex / www host only.
 */

const RESERVED_SUBDOMAINS = new Set([
  "www",
  "app",
  "api",
  "admin",
  "platform",
  "staff",
  "mail",
  "status",
  "docs",
  "signup",
  "localhost",
]);

export type HostContext =
  | { kind: "marketing" }
  | { kind: "tenant_subdomain"; slug: string; hostname: string }
  | { kind: "custom_domain"; hostname: string }
  | { kind: "dev"; slug: string | null; hostname: string };

function isLocalHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
}

/** Classify the current browser hostname (or an override for tests). */
export function detectHostContext(hostname?: string): HostContext {
  const host = (hostname ?? (typeof window !== "undefined" ? window.location.hostname : "")).toLowerCase();
  const base = (import.meta.env.VITE_TENANT_BASE_DOMAIN ?? "").toLowerCase().trim();

  if (!host) return { kind: "marketing" };

  // No ISP subdomains (e.g. a default *.vercel.app address can't have them): the app host takes
  // ?tenant=<slug> the same way localhost does, and the API sends links in that form.
  const pathMode =
    import.meta.env.VITE_TENANT_SUBDOMAINS === "false" && !!base && (host === base || host === `www.${base}`);

  // Local engineers (and path mode): never treat as ISP marketing or custom domain.
  if (isLocalHost(host) || pathMode) {
    if (typeof window !== "undefined") {
      const fromQuery = new URLSearchParams(window.location.search).get("tenant");
      if (fromQuery && /^[a-z0-9-]{2,40}$/.test(fromQuery)) {
        return { kind: "dev", slug: fromQuery.toLowerCase(), hostname: host };
      }
    }
    const remembered =
      typeof sessionStorage !== "undefined" ? sessionStorage.getItem("np_tenant") : null;
    if (remembered && /^[a-z0-9-]{2,40}$/.test(remembered)) {
      return { kind: "dev", slug: remembered, hostname: host };
    }
    const dev = (import.meta.env.VITE_DEV_TENANT_SLUG as string | undefined)?.trim().toLowerCase();
    return { kind: "dev", slug: dev && /^[a-z0-9-]{2,40}$/.test(dev) ? dev : null, hostname: host };
  }

  // Apex / www → NetPort SaaS marketing.
  if (base && (host === base || host === `www.${base}`)) {
    return { kind: "marketing" };
  }

  // {slug}.{base}
  if (base && host.endsWith(`.${base}`)) {
    const label = host.slice(0, -(base.length + 1));
    if (label && !label.includes(".") && !RESERVED_SUBDOMAINS.has(label) && /^[a-z0-9-]{2,40}$/.test(label)) {
      return { kind: "tenant_subdomain", slug: label, hostname: host };
    }
    // staff.base / platform.base / etc. → treat as marketing shell (auth routes still work)
    if (label && RESERVED_SUBDOMAINS.has(label)) return { kind: "marketing" };
  }

  // Anything else with a public hostname is a candidate custom domain.
  if (host.includes(".")) {
    return { kind: "custom_domain", hostname: host };
  }

  return { kind: "marketing" };
}

/** True when this host should show the ISP portal, not NetPort marketing. */
export function isTenantSurface(ctx: HostContext = detectHostContext()): boolean {
  if (ctx.kind === "tenant_subdomain" || ctx.kind === "custom_domain") return true;
  if (ctx.kind === "dev" && ctx.slug) return true;
  return false;
}

/** Slug known synchronously (subdomain / dev). Custom domains need an API round-trip. */
export function syncTenantSlug(ctx: HostContext = detectHostContext()): string | null {
  if (ctx.kind === "tenant_subdomain") return ctx.slug;
  if (ctx.kind === "dev") return ctx.slug;
  return null;
}
