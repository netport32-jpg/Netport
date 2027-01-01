import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { DocsHub } from "@/components/docs/DocsHub";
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
});
