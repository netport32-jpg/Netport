import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { DocsHub } from "@/components/docs/DocsHub";
import { SETTING_GUIDES } from "./setting-guides";
import { SETTINGS_DOC_GUIDES } from "./settings-docs";
import { DOC_CHAPTERS, ISP_DOC_GUIDES, docGuideBySlug, guidesFor } from "./isp-docs";

describe("help & guides", () => {
  it("never shows the NetPort team's notes to an ISP", () => {
    expect(guidesFor("admin").some((g) => g.audience === "owner")).toBe(false);
    expect(docGuideBySlug("owner-onboarding", "admin")).toBeUndefined();
    expect(docGuideBySlug("owner-onboarding", "platform")).toBeDefined();
  });

  it("has unique slugs, a known chapter and something to read in every guide", () => {
    const slugs = ISP_DOC_GUIDES.map((g) => g.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const g of ISP_DOC_GUIDES) {
      expect(DOC_CHAPTERS.map((c) => c.id), g.slug).toContain(g.chapter);
      expect(g.sections.length, g.slug).toBeGreaterThan(0);
      for (const s of g.sections) expect(Boolean(s.intro || s.steps?.length || s.points?.length), `${g.slug}: ${s.heading}`).toBe(true);
    }
  });

  it("only sends people to console pages that exist", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    for (const g of ISP_DOC_GUIDES) {
      if (!g.where) continue;
      const page = g.where.to.replace(/^\/admin\/?/, "").split("?")[0];
      expect(app, g.where.to).toContain(`path="${page}"`);
    }
  });

  it("lists the manual by chapter and finds guides by a word inside them", () => {
    render(
      <MemoryRouter initialEntries={["/admin/docs"]}>
        <Routes>
          <Route path="/admin/docs" element={<DocsHub audience="admin" basePath="/admin/docs" />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "Payments and money" })).toBeInTheDocument();
    expect(screen.queryByText("Onboarding a new ISP")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search the guides"), { target: { value: "unmatched payments" } });
    expect(screen.getByText("M-Pesa: Paybill or Till")).toBeInTheDocument();
    expect(screen.queryByText("Referrals")).toBeNull();
  });

  it("shows a guide with numbered steps and its fixes", () => {
    render(
      <MemoryRouter initialEntries={["/admin/docs/mikrotik-setup"]}>
        <Routes>
          <Route path="/admin/docs/:slug" element={<DocsHub audience="admin" basePath="/admin/docs" />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Connecting a MikroTik" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Routers & sites/ })).toHaveAttribute("href", "/admin/routers");
    expect(screen.getByText("Problems and fixes")).toBeInTheDocument();
  });

  it("has a guide for every settings section, and a link to it beside the title", () => {
    for (const slug of Object.values(SETTING_GUIDES)) expect(docGuideBySlug(slug, "admin"), slug).toBeDefined();
    const src = readFileSync("src/pages/admin/AdminSettingsPage.tsx", "utf8");
    // Every component the page shows comes from one of these files; a new one must bring its guide too.
    const files = [...new Set([...src.matchAll(/from "@\/(components\/(?:admin\/(?:settings|payments|messages)|settings)\/[^"]+)"/g)].map((m) => `src/${m[1]}.tsx`))].filter((p) => !p.endsWith("SettingsTabs.tsx") && !p.endsWith("SectionHeader.tsx"));
    expect(files.length).toBeGreaterThan(10);
    const used = new Set<string>();
    for (const p of [...files, "src/pages/admin/AdminSettingsPage.tsx"]) {
      const text = p.endsWith("AdminSettingsPage.tsx") ? src : readFileSync(p, "utf8");
      const keys = [...text.matchAll(/\bguide="(\w+)"/g)].map((m) => m[1]);
      expect(keys.length, `${p} shows a settings section without a guide`).toBeGreaterThan(0);
      // A card title written by hand must have its own link as well.
      expect(keys.length, `${p}: a title without "How this works"`).toBeGreaterThanOrEqual((text.match(/<h2/g) ?? []).length);
      keys.forEach((k) => used.add(k));
    }
    // Guides for cards on other pages: each must be linked there.
    const elsewhere = { ipAddresses: "pages/admin/AdminIpAddressesPage", idChecks: "components/admin/customers/CustomerKycCard", webhooks: "pages/admin/AdminDevelopersPage", activityLog: "pages/admin/AdminAuditPage", legalHold: "components/admin/customers/CustomerHoldCard" };
    for (const [k, p] of Object.entries(elsewhere)) expect(readFileSync(`src/${p}.tsx`, "utf8"), p).toContain(`guide="${k}"`);
    expect(Object.keys(SETTING_GUIDES).filter((k) => !used.has(k) && !(k in elsewhere))).toEqual([]);
  });

  it("answers the same questions in every setting guide", () => {
    for (const g of SETTINGS_DOC_GUIDES) {
      const heads = g.sections.map((s) => s.heading);
      for (const h of ["What it does and when to use it", "Set it up", "Check that it works", "What customers see", "Who can change it"]) expect(heads, g.slug).toContain(h);
      expect(g.fixes?.length, g.slug).toBeGreaterThan(0);
    }
  });
});
