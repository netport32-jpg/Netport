import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { basisLine } from "@/components/platform/DraftInvoices";
import { buildOverrides } from "@/components/platform/TenantOps";
import { IspStatusView } from "@/pages/public/StatusPage";
import { ISP_DOC_GUIDES } from "./isp-docs";
import type { PlatformInvoice } from "./platform-types";
import { FEATURE_KEYS, LIMIT_KEYS, tightestLimit, type FeatureKey, type IspStatusPage, type LimitKey, type PlanLimit } from "./s10-api";

const limit = (key: LimitKey, used: number, max: number | null, state: PlanLimit["state"]): PlanLimit => ({ key, label: key, used, limit: max, state });

describe("plan limits", () => {
  it("warns about the worst limit and ignores small ones that are simply in use", () => {
    expect(tightestLimit([limit("routers", 1, 1, "blocked"), limit("sites", 4, null, "ok")])).toBeNull();
    expect(tightestLimit([limit("customers", 140, 150, "near"), limit("staff", 11, 10, "blocked")])?.key).toBe("staff");
  });
});

describe("exceptions per ISP", () => {
  const follow = {
    limits: Object.fromEntries(LIMIT_KEYS.map((k) => [k, { mode: "plan", value: "" }])) as Parameters<typeof buildOverrides>[0],
    features: Object.fromEntries(FEATURE_KEYS.map((k) => [k, "plan"])) as Record<FeatureKey, "plan" | "on" | "off">,
  };
  it("clears the exceptions when everything follows the plan", () => {
    expect(buildOverrides(follow.limits, follow.features, "old note")).toBeNull();
  });
  it("tells no limit, a number and a switched-off feature apart", () => {
    const limits = { ...follow.limits, routers: { mode: "none" as const, value: "" }, staff: { mode: "set" as const, value: "0" } };
    expect(buildOverrides(limits, { ...follow.features, whatsapp: "off" }, " deal ")).toEqual({ limits: { routers: null, staff: 0 }, features: { whatsapp: false }, note: "deal" });
  });
});

it("explains a draft's amount and flags an overlap", () => {
  const inv = (billingBasis: Record<string, unknown>) => ({ billingBasis }) as unknown as PlatformInvoice;
  expect(basisLine(inv({ model: "per_active_subscriber", rateKes: 6, activeSubscribers: 2500 })).text).toBe("2,500 subscribers × KES 6");
  expect(basisLine(inv({ model: "percent_of_collections", percentBps: 150, collectionsKes: 10000 })).text).toBe("1.5% of KES 10,000 collected");
  expect(basisLine(inv({ model: "active_plus_hotspot", rateKes: 20, percentBps: 250, homeSubscribers: 300, hotspotKes: 80000, minimumKes: 5000 })).text).toBe(
    "300 PPPoE customers × KES 20 + 2.5% of KES 80,000 hotspot (minimum KES 5,000)",
  );
  expect(basisLine(inv({ model: "flat_monthly", rateKes: 2500, overlaps: ["NP-2026-00007"] })).warning).toContain("NP-2026-00007");
});

describe("public status page", () => {
  const base: IspStatusPage = {
    isp: { name: "Acme Net", logoUrl: null, primaryColor: null, supportPhone: "0700000000", whatsappNumber: null },
    state: "ok",
    sites: [{ name: "Kilimani", state: "ok" }],
    open: [],
    history: [],
    historyDays: 30,
    checkedAt: "2026-12-17T10:00:00Z",
  };
  it("says when nothing is wrong", () => {
    render(<IspStatusView s={base} />);
    expect(screen.getByRole("status")).toHaveTextContent("No known problems");
  });
  it("shows an open outage without a past expected time", () => {
    const open = { id: "1", place: "Kilimani", resolved: false, message: "We are fixing a cable.", startedAt: "2026-12-17T08:00:00Z", resolvedAt: null, eta: "2020-01-01T00:00:00Z", minutes: 120 };
    render(<IspStatusView s={{ ...base, state: "problem", sites: [{ name: "Kilimani", state: "problem" }], open: [open] }} />);
    expect(screen.getByRole("status")).toHaveTextContent("a problem we're working on");
    expect(screen.getByText("We are fixing a cable.")).toBeInTheDocument();
    expect(screen.queryByText(/expected back/)).toBeNull();
  });
});

/** "What's new" is written in the API but points at pages here. */
it("release notes only link to pages and guides that exist", () => {
  const file = "backend/src/whats-new/releases.ts";
  expect(existsSync(file)).toBe(true);
  const app = readFileSync("src/App.tsx", "utf8");
  for (const [, link] of readFileSync(file, "utf8").matchAll(/link: '([^']+)'/g)) {
    const [, area, page, slug] = link.split("?")[0].split("/");
    expect(app, link).toContain(`<Route path="/${area}"`.replace('<Route path="/', 'path="/'));
    // "/admin" alone is the area's first page.
    expect(app, link).toContain(page ? `<Route path="${page}"` : `<Route index`);
    if (page === "docs") expect(ISP_DOC_GUIDES.map((g) => g.slug), link).toContain(slug);
  }
});
