/** Build step only (scripts/prerender.mjs): turns each public page into HTML. Never part of the app itself. */
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StaticRouter } from "react-router-dom";
import { Hero } from "@/components/landing/Hero";
import HomeSections from "@/components/landing/HomeSections";
import { SiteFooter } from "@/components/landing/SiteFooter";
import { SiteHeader } from "@/components/landing/SiteHeader";
import { SITE } from "@/config/site";
import PrivacyPage from "@/pages/legal/PrivacyPage";
import SecurityPage from "@/pages/legal/SecurityPage";
import TermsPage from "@/pages/legal/TermsPage";
import { GuidePage, GuidesPage } from "./GuidePages";
import { AboutPage, HotspotPage, MikrotikPage, MpesaPage, PricingPage } from "./ProductPages";
import { PUBLIC_GUIDES, SITE_PAGES, SITE_URL, pageUrl, structuredData, type SitePageInfo } from "./pages";

const Home = () => (
  <div className="mk min-h-screen">
    <SiteHeader />
    <main id="main">
      <Hero />
      <HomeSections />
    </main>
    <SiteFooter />
  </div>
);

const VIEWS: Record<string, JSX.Element> = {
  "/": <Home />,
  "/pricing": <PricingPage />,
  "/mpesa-billing": <MpesaPage />,
  "/mikrotik-billing": <MikrotikPage />,
  "/hotspot-billing": <HotspotPage />,
  "/guides": <GuidesPage />,
  "/about": <AboutPage />,
  [SITE.routes.privacy]: <PrivacyPage />,
  [SITE.routes.terms]: <TermsPage />,
  [SITE.routes.security]: <SecurityPage />,
  ...Object.fromEntries(PUBLIC_GUIDES.map((slug) => [`/guides/${slug}`, <GuidePage slug={slug} />])),
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

function head(page: SitePageInfo) {
  const url = page.path === "/" ? `${SITE_URL}/` : pageUrl(page.path);
  const image = `${SITE_URL}/og-image.png`;
  const tags: [string, string, string][] = [
    ["name", "description", page.description],
    ["name", "robots", "index, follow, max-image-preview:large"],
    ["property", "og:type", page.path.startsWith("/guides/") ? "article" : "website"],
    ["property", "og:site_name", SITE.name],
    ["property", "og:locale", "en_KE"],
    ["property", "og:url", url],
    ["property", "og:title", page.title],
    ["property", "og:description", page.description],
    ["property", "og:image", image],
    ["property", "og:image:width", "1200"],
    ["property", "og:image:height", "630"],
    ["property", "og:image:alt", "NetPort: ISP billing software for Kenya"],
    ["name", "twitter:card", "summary_large_image"],
  ];
  return [
    `<link rel="canonical" href="${url}" />`,
    ...tags.map(([k, n, v]) => `<meta ${k}="${n}" content="${esc(v)}" />`),
    // A closing tag inside the data must not end the script.
    `<script type="application/ld+json">${JSON.stringify(structuredData(page)).replace(/</g, "\\u003c")}</script>`,
  ].join("\n    ");
}

/** `pricing`: what the live server answers, or null to use the usual prices. */
export function renderPages(pricing: unknown) {
  return SITE_PAGES.map((page) => {
    const view = VIEWS[page.path];
    if (!view) throw new Error(`${page.path} is in src/site/pages.ts but has no page in src/site/render.tsx`);
    const client = new QueryClient();
    if (pricing) client.setQueryData(["public-pricing"], pricing);
    const body = renderToString(
      <QueryClientProvider client={client}>
        <StaticRouter location={page.path}>{view}</StaticRouter>
      </QueryClientProvider>,
    );
    return { path: page.path, title: esc(page.title), head: head(page), body };
  });
}

export const sitemap = () =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${SITE_PAGES.map(
    (p) => `  <url><loc>${p.path === "/" ? `${SITE_URL}/` : pageUrl(p.path)}</loc><lastmod>${p.updated}</lastmod></url>`,
  ).join("\n")}\n</urlset>\n`;

export const robots = () =>
  `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
