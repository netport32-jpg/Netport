import { describe, expect, it } from "vitest";
import { tenantAppFor, tenantManifestPath } from "./use-tenant-pwa";

describe("tenantAppFor", () => {
  it("installs the staff app from staff pages", () => {
    expect(tenantAppFor("/admin")).toBe("staff");
    expect(tenantAppFor("/admin/tickets")).toBe("staff");
    expect(tenantAppFor("/auth/staff")).toBe("staff");
    expect(tenantAppFor("/auth/accept-invite")).toBe("staff");
    expect(tenantAppFor("/install", "?tenant=x&app=staff")).toBe("staff");
  });

  it("installs the customer app everywhere else", () => {
    expect(tenantAppFor("/")).toBe("customer");
    expect(tenantAppFor("/auth/login")).toBe("customer");
    expect(tenantAppFor("/install", "?tenant=x")).toBe("customer");
    expect(tenantAppFor("/administrator")).toBe("customer");
  });
});

describe("tenantManifestPath", () => {
  it("is served from this site, one file per app", () => {
    expect(tenantManifestPath("fibre", "customer")).toBe("/manifest/fibre.webmanifest");
    expect(tenantManifestPath("fibre", "staff")).toBe("/manifest/fibre.staff.webmanifest");
  });
});
