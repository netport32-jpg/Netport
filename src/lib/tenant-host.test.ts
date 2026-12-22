import { afterEach, describe, expect, it, vi } from "vitest";
import { detectHostContext, isTenantSurface } from "./tenant-host";

function at(search: string) {
  window.history.replaceState(null, "", `/${search}`);
}

describe("detectHostContext", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    sessionStorage.clear();
    at("");
  });

  it("reads the ISP from the subdomain when subdomains are on", () => {
    vi.stubEnv("VITE_TENANT_BASE_DOMAIN", "netport.co.ke");
    expect(detectHostContext("acme.netport.co.ke")).toEqual({ kind: "tenant_subdomain", slug: "acme", hostname: "acme.netport.co.ke" });
    expect(detectHostContext("netport.co.ke")).toEqual({ kind: "marketing" });
  });

  it("ignores ?tenant= on the apex when subdomains are on", () => {
    vi.stubEnv("VITE_TENANT_BASE_DOMAIN", "netport.co.ke");
    at("?tenant=acme");
    expect(detectHostContext("netport.co.ke")).toEqual({ kind: "marketing" });
  });

  it("reads ?tenant= on the app host when subdomains are off", () => {
    vi.stubEnv("VITE_TENANT_BASE_DOMAIN", "netport.vercel.app");
    vi.stubEnv("VITE_TENANT_SUBDOMAINS", "false");
    at("?tenant=fibreisptest");
    const ctx = detectHostContext("netport.vercel.app");
    expect(ctx).toMatchObject({ slug: "fibreisptest" });
    expect(isTenantSurface(ctx)).toBe(true);
  });

  it("shows marketing on the app host with no tenant when subdomains are off", () => {
    vi.stubEnv("VITE_TENANT_BASE_DOMAIN", "netport.vercel.app");
    vi.stubEnv("VITE_TENANT_SUBDOMAINS", "false");
    expect(isTenantSurface(detectHostContext("netport.vercel.app"))).toBe(false);
  });

  it("still treats other hosts as custom domains when subdomains are off", () => {
    vi.stubEnv("VITE_TENANT_BASE_DOMAIN", "netport.vercel.app");
    vi.stubEnv("VITE_TENANT_SUBDOMAINS", "false");
    expect(detectHostContext("portal.acmeisp.co.ke")).toEqual({ kind: "custom_domain", hostname: "portal.acmeisp.co.ke" });
  });
});
