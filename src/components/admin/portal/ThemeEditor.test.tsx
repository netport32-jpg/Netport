import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeEditor, themeProblems } from "./ThemeEditor";
import type { PortalTemplate } from "@/lib/hotspot-api";
import type { PortalTheme } from "@/portal/types";

const clean: PortalTheme = {
  template: "clean",
  colors: { primary: "#0f766e", background: "#ffffff", surface: "#f4f4f5", text: "#111111", muted: "#555555" },
  font: "system",
  radius: "rounded",
  packagesLayout: "grid",
  logoUrl: null,
  backgroundImageUrl: null,
  blocks: [
    { id: "promo", enabled: true },
    { id: "packages", enabled: true },
    { id: "access_code", enabled: true },
    { id: "voucher", enabled: false },
    { id: "already_paid", enabled: true },
    { id: "support", enabled: true },
    { id: "terms", enabled: false },
  ],
  texts: {
    en: { headline: "Get online", subline: "", promo: "", supportNote: "" },
    sw: { headline: "Ingia mtandaoni", subline: "", promo: "", supportNote: "" },
  },
  defaultLanguage: "en",
  termsUrl: null,
  showPoweredBy: true,
};
const bold: PortalTheme = { ...clean, template: "bold", colors: { ...clean.colors, primary: "#f59e0b", background: "#111111", surface: "#1f1f1f", text: "#ffffff" }, radius: "pill" };
const templates: PortalTemplate[] = [
  { id: "clean", label: "Clean", description: "", theme: clean },
  { id: "bold", label: "Bold", description: "", theme: bold },
];
const isp = { name: "Cafe Net", logoUrl: null, supportPhone: null, whatsappNumber: null };
const packages = [{ id: "p1", name: "1 Hour", price: 20, speedMbps: 5, validity: { unit: "hours" as const, value: 1 } }];

function setup(theme = clean) {
  const onChange = vi.fn();
  render(<ThemeEditor name="Main" theme={theme} templates={templates} isp={isp} packages={packages} onChange={onChange} onNameChange={vi.fn()} />);
  return onChange;
}

describe("portal theme editor", () => {
  it("previews the portal in a sandboxed frame with the real renderer", () => {
    setup();
    const frame = screen.getByTitle("Portal preview") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toContain("Get online");
    expect(frame.getAttribute("srcdoc")).toContain("KES 20");
  });

  it("reorders sections and keeps Packages always on", () => {
    const onChange = setup();
    expect(screen.getByRole("switch", { name: "Show Packages" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Move Packages up" }));
    expect(onChange.mock.calls[0][0].blocks.map((b: { id: string }) => b.id).slice(0, 2)).toEqual(["packages", "promo"]);
  });

  it("switching style keeps the ISP's words", () => {
    const onChange = setup({ ...clean, texts: { ...clean.texts, en: { ...clean.texts.en, headline: "Karibu Mama Mboga Wi-Fi" } } });
    fireEvent.click(screen.getByRole("radio", { name: "Bold" }));
    const next = onChange.mock.calls[0][0] as PortalTheme;
    expect(next.template).toBe("bold");
    expect(next.colors.background).toBe("#111111");
    expect(next.texts.en.headline).toBe("Karibu Mama Mboga Wi-Fi");
  });

  it("warns about unreadable colours and the server's other rules", () => {
    setup({ ...clean, colors: { ...clean.colors, text: "#eeeeee" } });
    expect(screen.getByRole("alert").textContent).toMatch(/contrast/);
    expect(themeProblems(clean)).toEqual([]);
    expect(themeProblems({ ...clean, colors: { ...clean.colors, text: "#fafafa" } })).toHaveLength(2);
    expect(themeProblems({ ...clean, logoUrl: "http://x.test/logo.png" })).toEqual(["Logo must be an https:// link."]);
    expect(themeProblems({ ...clean, texts: { ...clean.texts, sw: { ...clean.texts.sw, headline: " " } } })).toEqual(["Add a Swahili headline."]);
  });
});
