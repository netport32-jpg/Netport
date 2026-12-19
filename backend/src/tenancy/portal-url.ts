import { env } from '../config/env';

/** The subscriber app of a tenant: its subdomain, or ?tenant= on a localhost dev setup. */
export function portalUrlFor(slug: string): string {
  const app = new URL(env.PUBLIC_APP_URL);
  if (env.TENANT_BASE_DOMAIN === 'localhost' || app.hostname === 'localhost') return `${env.PUBLIC_APP_URL}/?tenant=${slug}`;
  return `${app.protocol}//${slug}.${env.TENANT_BASE_DOMAIN}`;
}

/** A page of a tenant's app (subscriber or staff console), e.g. tenantUrl('acme', '/admin/incidents/123'). */
export function tenantUrl(slug: string, path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  const app = new URL(env.PUBLIC_APP_URL);
  if (env.TENANT_BASE_DOMAIN === 'localhost' || app.hostname === 'localhost') {
    return `${env.PUBLIC_APP_URL.replace(/\/$/, '')}${p}${p.includes('?') ? '&' : '?'}tenant=${encodeURIComponent(slug)}`;
  }
  return `${app.protocol}//${slug}.${env.TENANT_BASE_DOMAIN}${p}`;
}
