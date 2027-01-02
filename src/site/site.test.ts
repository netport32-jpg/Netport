import fs from "node:fs";
import path from "node:path";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { docGuideBySlug } from "@/lib/isp-docs";
import { dropStaticCopy, usePageTitle, useSiteHead } from "./head";
import { PUBLIC_GUIDES, SITE_PAGES, structuredData } from "./pages";
import { renderPages, robots, sitemap } from "./render";
import { answer } from "../../scripts/vercel-rules.mjs";

const root = path.resolve(__dirname, "../..");
const config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
const pageFile = (p: string) => `/_site/${p === "/" ? "home" : p.slice(1)}.html`;
const files = new Set(["/shell.html", "/portal.html", "/404.html", "/_site/sitemap.xml", "/_site/robots.txt", "/_isp/robots.txt", "/favicon.svg", ...SITE_PAGES.map((p) => pageFile(p.path))]);
const ask = (host: string, p: string) => answer(config, files, host, p) as { status: number; file?: string; location?: string; proxy?: string; headers: Record<string, string> };

const US = "netport.co.ke";
const ISPS = ["baraka.netport.co.ke", "portal.baraka-isp.co.ke", "netport.co.ke.evil.test", "notnetport.co.ke"];

describe("what each address answers", () => {
  it("NetPort's address: every public page is a full page", () => {
    for (const p of SITE_PAGES) expect(ask(US, p.path), p.path).toMatchObject({ status: 200, file: pageFile(p.path) });
    for (const p of SITE_PAGES) expect(ask(US, p.path).headers["X-Robots-Tag"], p.path).toBeUndefined();
  });

  it("an ISP's address never shows NetPort's website, sitemap or prices", () => {
    for (const host of ISPS) {
      for (const p of SITE_PAGES) expect(ask(host, p.path), host + p.path).toMatchObject({ status: 200, file: "/shell.html" });
      expect(ask(host, "/robots.txt").file).toBe("/_isp/robots.txt");
      expect(ask(host, "/sitemap.xml").status).toBe(404);
    }
  });

  it("every address in the app still opens the app, on NetPort's address and on an ISP's", () => {
    const app = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
    const routes = [...app.matchAll(/path="(\/[^"]*)"/g)].map((m) => m[1].replace(/:\w+/g, "x1"));
    expect(routes.length).toBeGreaterThan(25);
    const more = ["/app/payments", "/admin/customers/8f0c", "/platform/tax", "/auth/google", "/auth/staff", "/auth/reset-password", "/reseller/buy", "/legal/refunds", "/legal/data-processing"];
    for (const p of [...routes, ...more]) {
      expect(ask(US, p).status, p).toBe(200);
      for (const host of ISPS.slice(0, 2)) expect(ask(host, p), p).toMatchObject({ status: 200, file: "/shell.html" });
      if (!SITE_PAGES.some((s) => s.path === p)) expect(ask(US, p).file, p).toBe("/shell.html");
    }
  });

  it("a wrong address is a real 404, and the second addresses move to the first", () => {
    for (const p of ["/nonsense", "/pricing/x", "/guides/owner-onboarding", "/wp-login.php"]) expect(ask(US, p), p).toMatchObject({ status: 404 });
    expect(ask("www.netport.co.ke", "/pricing")).toMatchObject({ status: 308, location: "https://netport.co.ke/pricing" });
    expect(ask(US, "/pricing/")).toMatchObject({ status: 308, location: "/pricing" });
    expect(ask("www.netport.co.ke", "/").location).toBe("https://netport.co.ke/");
    expect(ask("netport.vercel.app", "/admin/customers").location).toBe("https://netport.co.ke/admin/customers");
  });

  it("the Wi-Fi page, app files and proxied files are as before", () => {
    for (const host of [US, ...ISPS]) {
      expect(ask(host, "/hotspot/abc").file).toBe("/portal.html");
      expect(ask(host, "/favicon.svg").file).toBe("/favicon.svg");
      expect(ask(host, "/manifest/baraka.webmanifest").proxy).toContain("/public/manifest/baraka.webmanifest");
    }
  });

  it("private screens stay out of search engines; sign-in and portals may be found", () => {
    for (const p of ["/admin", "/admin/customers", "/platform", "/app/payments", "/track/abc", "/pay/return", "/auth/reset-password", "/shell", "/_site/home"])
      expect(ask(US, p).headers["X-Robots-Tag"], p).toBe("noindex");
    for (const p of ["/auth/staff", "/auth/signup", "/login", "/status/netport"]) expect(ask(US, p).headers["X-Robots-Tag"], p).toBeUndefined();
    expect(ask(ISPS[0], "/").headers["X-Robots-Tag"]).toBeUndefined();
  });
});

describe("what search engines read", () => {
  const pages = renderPages(null) as { path: string; title: string; head: string; body: string }[];

  it("each page has its own title and description, of a length that is shown whole", () => {
    expect(new Set(SITE_PAGES.map((p) => p.title)).size).toBe(SITE_PAGES.length);
    expect(new Set(SITE_PAGES.map((p) => p.description)).size).toBe(SITE_PAGES.length);
    for (const p of SITE_PAGES) {
      expect(p.title.length, p.path).toBeLessThanOrEqual(70);
      expect(p.title, p.path).toContain("NetPort");
      expect(p.description.length, p.path).toBeGreaterThanOrEqual(70);
      expect(p.description.length, p.path).toBeLessThanOrEqual(165);
    }
  });

  it("each page has one main heading, its words, and one full address", () => {
    for (const p of pages) {
      expect(p.body.match(/<h1/g), p.path).toHaveLength(1);
      expect(p.body, p.path).not.toContain("<script");
      expect(p.head).toContain(`<link rel="canonical" href="https://netport.co.ke${p.path}" />`);
    }
  });

  it("every link between public pages leads somewhere", () => {
    for (const p of pages)
      for (const [, to] of p.body.matchAll(/href="(\/[^"#?]*)/g)) expect(ask(US, to).status, `${p.path} → ${to}`).toBe(200);
  });

  it("every public page can be reached from the home page", () => {
    const links = new Map(pages.map((p) => [p.path, [...p.body.matchAll(/href="(\/[^"#?]*)/g)].map((m) => m[1])]));
    const seen = new Set(["/"]);
    for (const p of seen) for (const to of links.get(p) ?? []) if (links.has(to)) seen.add(to);
    expect([...links.keys()].filter((p) => !seen.has(p))).toEqual([]);
  });

  it("the facts for search engines hold no ratings or reviews, and the site's name is NetPort", () => {
    const home = structuredData(SITE_PAGES[0]) as { "@graph": Record<string, unknown>[] };
    expect(home["@graph"].find((g) => g["@type"] === "WebSite")).toMatchObject({ name: "NetPort", url: "https://netport.co.ke/" });
    expect(JSON.stringify(SITE_PAGES.map(structuredData))).not.toMatch(/aggregateRating|"review/i);
  });

  it("the sitemap lists exactly the public pages, and robots.txt points to it", () => {
    expect([...sitemap().matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual(SITE_PAGES.map((p) => `https://netport.co.ke${p.path}`));
    for (const p of SITE_PAGES) expect(p.updated <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), p.path).toBe(true);
    expect(robots()).toContain("Sitemap: https://netport.co.ke/sitemap.xml");
  });

  it("only guides meant for everyone are public", () => {
    for (const slug of PUBLIC_GUIDES) expect(docGuideBySlug(slug)?.audience ?? "isp").toBe("isp");
  });
});

describe("the ready-made copy", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="static">words</div><div id="root"></div>';
  });
  it("is taken away once, and doing it twice is harmless", () => {
    dropStaticCopy();
    dropStaticCopy();
    expect(document.getElementById("static")).toBeNull();
    expect(document.getElementById("root")).not.toBeNull();
  });
});

describe("moving between pages", () => {
  const described = () => document.head.querySelector<HTMLMetaElement>('meta[name="description"]')?.content;

  it("each page brings its own title and description, and takes them away again", () => {
    document.head.innerHTML = "<title>NetPort</title>";
    const pricing = renderHook(() => useSiteHead("/pricing"));
    expect(document.title).toMatch(/^NetPort pricing/);
    expect(described()).toMatch(/worked examples/);
    pricing.unmount();
    expect(document.title).toBe("NetPort");
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull();
    expect(described()).toBeUndefined();
  });

  it("the sign-in title does not stay in the console, and never replaces an ISP's own", () => {
    const signIn = renderHook(() => usePageTitle("Log in to NetPort"));
    expect(document.title).toBe("Log in to NetPort");
    signIn.unmount();
    expect(document.title).toBe("NetPort");
    const again = renderHook(() => usePageTitle("Log in to NetPort"));
    document.title = "Baraka Fibre";
    again.unmount();
    expect(document.title).toBe("Baraka Fibre");
  });
});
