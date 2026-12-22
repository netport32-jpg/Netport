import { useEffect } from "react";
import { detectHostContext, isTenantSurface } from "@/lib/tenant-host";

export type TenantApp = "customer" | "staff";

/** Staff pages install the ISP's staff app; everything else installs its customer app. */
export function tenantAppFor(pathname: string, search = ""): TenantApp {
  if (/^\/(admin|auth\/staff|auth\/accept-invite)(\/|$)/.test(pathname)) return "staff";
  if (pathname === "/install" && new URLSearchParams(search).get("app") === "staff") return "staff";
  return "customer";
}

/**
 * Same-origin manifest path: the web host proxies `/manifest/*` to the API, so the start page and
 * scope belong to this site (browsers drop them otherwise, and the CSP only allows our own origin).
 */
export const tenantManifestPath = (slug: string, app: TenantApp) =>
  `/manifest/${encodeURIComponent(slug)}${app === "staff" ? ".staff" : ""}.webmanifest`;

/**
 * On an ISP's pages, make the page's one manifest that ISP's (its name, logo and start page), so
 * "Install" gives the ISP's app rather than NetPort's. Browsers read only the first manifest link,
 * so the default NetPort link in index.html is repointed rather than joined by a second one.
 */
export function useTenantPwa(opts: {
  slug?: string | null;
  appName?: string | null;
  themeColor?: string | null;
  logoUrl?: string | null;
  pathname?: string;
  search?: string;
}) {
  const { appName, themeColor, logoUrl } = opts;
  const pathname = opts.pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  const search = opts.search ?? (typeof window !== "undefined" ? window.location.search : "");
  const ctx = detectHostContext();
  const slug = opts.slug || ("slug" in ctx ? ctx.slug : null) || null;
  const app = tenantAppFor(pathname, search);

  useEffect(() => {
    if (!slug || !isTenantSurface(ctx)) return;

    const href = tenantManifestPath(slug, app);
    const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]'));
    let link = links[0];
    links.slice(1).forEach((l) => l.remove());
    if (!link) {
      link = document.createElement("link");
      link.rel = "manifest";
      document.head.appendChild(link);
    }
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);

    if (themeColor) {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.appendChild(meta);
      }
      meta.content = themeColor;
    }

    // iPhone "Add to Home Screen" ignores the manifest and uses these instead.
    if (logoUrl) {
      let icon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
      if (!icon) {
        icon = document.createElement("link");
        icon.rel = "apple-touch-icon";
        document.head.appendChild(icon);
      }
      icon.href = logoUrl;
    }
    const title = appName && appName !== "NetPort" ? appName : null;
    if (title) {
      document.title = app === "staff" ? `${title} Staff` : title;
      let t = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
      if (!t) {
        t = document.createElement("meta");
        t.name = "apple-mobile-web-app-title";
        document.head.appendChild(t);
      }
      t.content = app === "staff" ? `${title} Staff` : title;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ctx is re-derived each render from the URL; slug covers it.
  }, [slug, app, appName, themeColor, logoUrl]);
}
