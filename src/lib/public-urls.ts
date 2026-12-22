/**
 * Runtime public URLs for Admin Settings copy-paste blocks (embed, portal, manifest).
 * Built from Vite env — never hardcode a host. Rebuild the SPA after changing Vercel env.
 */
import { API_BASE } from "@/lib/api";

/** Optional SPA origin override (Vercel). Falls back to current browser origin. */
export const APP_ORIGIN = (
  (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined) ??
  (import.meta.env.VITE_APP_URL as string | undefined) ??
  ""
).replace(/\/$/, "");

export const TENANT_BASE_DOMAIN = (
  (import.meta.env.VITE_TENANT_BASE_DOMAIN as string | undefined) ?? ""
).trim();

/** False when ISPs can't have their own subdomain yet (e.g. a default *.vercel.app host): links use ?tenant=. */
const SUBDOMAINS = TENANT_BASE_DOMAIN !== "" && TENANT_BASE_DOMAIN !== "localhost" && import.meta.env.VITE_TENANT_SUBDOMAINS !== "false";

function appOriginFallback(): string {
  if (APP_ORIGIN) return APP_ORIGIN;
  if (typeof window !== "undefined") return window.location.origin;
  return "";
}

/** Shareable subscriber portal URL for a tenant slug. */
export function portalShareUrl(slug: string): string {
  if (SUBDOMAINS) {
    return `https://${slug}.${TENANT_BASE_DOMAIN}`;
  }
  const origin = appOriginFallback();
  return `${origin}/?tenant=${encodeURIComponent(slug)}`;
}

/** Staff sign-in deep link on the tenant host (or ?tenant= on marketing hosts). */
export function staffSignInUrl(slug: string): string {
  if (SUBDOMAINS) {
    return `https://${slug}.${TENANT_BASE_DOMAIN}/auth/staff`;
  }
  const origin = appOriginFallback();
  return `${origin}/auth/staff?tenant=${encodeURIComponent(slug)}`;
}

/** Page that installs the ISP's app on this phone, or shows how. */
export function installPageUrl(slug: string): string {
  if (SUBDOMAINS) return `https://${slug}.${TENANT_BASE_DOMAIN}/install`;
  return `${appOriginFallback()}/install?tenant=${encodeURIComponent(slug)}`;
}

/** Script for the ISP's own website (src/lib/embed-snippets.ts). */
export function embedScriptUrl(slug: string): string {
  return `${API_BASE}/public/embed/${encodeURIComponent(slug)}.js`;
}

export function embedConfigUrl(slug: string): string {
  return `${API_BASE}/public/embed/${encodeURIComponent(slug)}/config`;
}
