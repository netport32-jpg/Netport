import { useEffect } from "react";
import { API_BASE } from "@/lib/api";
import { detectHostContext, isTenantSurface } from "@/lib/tenant-host";

/**
 * On a tenant host, point the document at the per-tenant web manifest
 * (`GET /public/manifest/{slug}.webmanifest`) and theme-color from branding.
 */
export function useTenantPwa(opts: {
  slug?: string | null;
  appName?: string | null;
  themeColor?: string | null;
}) {
  const { slug, appName, themeColor } = opts;

  useEffect(() => {
    if (!slug || !isTenantSurface(detectHostContext())) return;

    const href = `${API_BASE}/public/manifest/${encodeURIComponent(slug)}.webmanifest`;
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"][data-netport-tenant]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "manifest";
      link.dataset.netportTenant = "1";
      document.head.appendChild(link);
    }
    link.href = href;

    if (themeColor) {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][data-netport-tenant]');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        meta.dataset.netportTenant = "1";
        document.head.appendChild(meta);
      }
      meta.content = themeColor;
    }

    if (appName) {
      document.title = appName;
    }

    return () => {
      // Keep tenant manifest while navigating within the SPA on the same host.
    };
  }, [slug, appName, themeColor]);
}
