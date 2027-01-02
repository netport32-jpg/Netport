import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { SITE, companyLine, legalLinks } from "@/config/site";
import ProcessingPage from "@/pages/legal/ProcessingPage";
import RefundsPage from "@/pages/legal/RefundsPage";
import SecurityPage from "@/pages/legal/SecurityPage";
import { LEGAL_DOC_LIST, blanksIn, policyDraft } from "./isp-policy-drafts";

vi.stubGlobal("scrollTo", () => undefined);
const page = (el: JSX.Element) => render(<MemoryRouter>{el}</MemoryRouter>);

describe("policies", () => {
  it("links only to documents that are in force", () => {
    const to = legalLinks().map((l) => l.to);
    expect(to).toContain(SITE.routes.security);
    expect(to.includes(SITE.routes.refunds)).toBe(!!SITE.inForce.refunds);
    expect(to.includes(SITE.routes.processing)).toBe(!!SITE.inForce.processing);
  });

  it("marks drafts clearly, and not what is in force", () => {
    page(<RefundsPage draft />);
    page(<ProcessingPage draft />);
    expect(screen.getAllByText(/Draft for the lawyer/)).toHaveLength(2);
    page(<SecurityPage />);
    expect(screen.getAllByText(/Draft for the lawyer/)).toHaveLength(2);
  });

  it("shows the company only once the owner gave its details", () => {
    expect(companyLine({ registeredName: null, companyNumber: "1", registeredAddress: "x" })).toBeNull();
    expect(companyLine({ registeredName: "Example Ltd", companyNumber: "PVT-1", registeredAddress: null })).toBe("Example Ltd, company no. PVT-1");
  });

  it("promises nothing on the website that is not true", () => {
    const home = readFileSync("src/components/landing/HomeSections.tsx", "utf8");
    expect(home).not.toMatch(/on Pro\b|\(Pro\)|two hubs/);
    expect(readFileSync("src/pages/legal/PrivacyPage.tsx", "utf8")).not.toContain("We register with");
  });

  it("writes a draft with the ISP's own details, and leaves its decisions open", () => {
    for (const d of LEGAL_DOC_LIST) {
      const text = policyDraft(d.key, { name: "Baraka Fibre", phone: "0712 000 111", email: "help@baraka.test" });
      expect(text, d.key).toContain("Baraka Fibre");
      expect(text, d.key).toContain("0712 000 111");
      expect(blanksIn(text), d.key).toBeGreaterThan(0);
    }
    expect(policyDraft("refunds", { name: "" })).toContain("[fill in: your company name]");
  });
});
