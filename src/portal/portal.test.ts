import { normalizePhone, validityText } from "./i18n";
import { esc, onColor, renderPortal, themeStyle } from "./render";
import { confirmLoginHost, loginHref, readRouterParams } from "./router";
import type { PortalConfig, PortalState, PortalTheme } from "./types";

const NAS = "6f1c8f7e-0000-4000-8000-000000000001";
const theme: PortalTheme = {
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
    { id: "terms", enabled: true },
  ],
  texts: {
    en: { headline: "Get online", subline: "Pick a package", promo: "<b>Half price</b> today", supportNote: "Need help?" },
    sw: { headline: "Ingia mtandaoni", subline: "Chagua kifurushi", promo: "", supportNote: "" },
  },
  defaultLanguage: "en",
  termsUrl: "javascript:alert(1)",
  showPoweredBy: true,
};
const config: PortalConfig = {
  isp: { name: 'Café "Net" <script>', logoUrl: null, supportPhone: "0700 111 222", whatsappNumber: "+254 700 111 222" },
  theme,
  packages: [
    { id: "p1", name: "1 Hour", price: 20, speedMbps: 5, validity: { unit: "hours", value: 1 }, isPopular: true },
    { id: "p2", name: "<img src=x onerror=alert(1)>", price: 1500, speedMbps: 10, uploadMbps: 5, validity: { unit: "days", value: 30 }, deviceLimit: 3 },
  ],
  device: null,
  payments: { stk: true },
};
const state = (over: Partial<PortalState> = {}): PortalState => ({ lang: "en", config, screen: { name: "home" }, promo: "", routerError: null, ...over });
const dom = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};

describe("captive portal renderer", () => {
  it("renders ISP copy and packages as text, never markup", () => {
    const d = dom(renderPortal(state()));
    expect(d.querySelector("script")).toBeNull();
    expect(d.querySelector("img")).toBeNull();
    expect(d.querySelector("b")).toBeNull();
    expect(d.textContent).toContain('Café "Net" <script>');
    expect(d.textContent).toContain("<b>Half price</b> today");
    expect(d.querySelectorAll("[data-action=choose]")).toHaveLength(2);
    expect(d.textContent).toContain("KES 1,500");
    expect(d.textContent).toContain("10/5 Mbps · 3 devices");
    // Unsafe terms URL is dropped; support links are sanitised.
    expect(d.querySelector('a[href^="javascript"]')).toBeNull();
    expect(d.querySelector<HTMLAnchorElement>('a[href^="tel:"]')!.getAttribute("href")).toBe("tel:0700111222");
    expect(d.querySelector<HTMLAnchorElement>('a[href^="https://wa.me/"]')!.getAttribute("href")).toBe("https://wa.me/254700111222");
  });

  it("follows the theme: block order, disabled blocks, language", () => {
    const html = renderPortal(state());
    expect(html.indexOf("np-promo")).toBeLessThan(html.indexOf("np-pkgs"));
    expect(html).not.toContain('data-bind="promo"'); // voucher block disabled
    const sw = dom(renderPortal(state({ lang: "sw" })));
    expect(sw.querySelector("h1")!.textContent).toBe("Ingia mtandaoni");
    expect(sw.textContent).toContain("Nunua");
    expect(sw.textContent).toContain("siku 30");
  });

  it("theme styles only accept real colours and https images", () => {
    const css = themeStyle({ ...theme, colors: { ...theme.colors, primary: "red;}body{x:y" }, backgroundImageUrl: 'https://x.test/a.png") ; evil' });
    expect(css).toContain("--np-primary:#0f766e");
    expect(css).not.toContain("--np-bg-image");
    expect(onColor("#ffffff")).toBe("#111111");
    expect(onColor("#0b3d2e")).toBe("#ffffff");
    expect(esc(`<a href="x">'`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;");
  });

  it("checkout, waiting, device-limit and claim screens", () => {
    const pkg = config.packages[0];
    const buy = dom(renderPortal(state({ screen: { name: "buy", pkg, phone: "0712", error: "Enter a valid number" } })));
    expect(buy.querySelector("form[data-form=pay]")).not.toBeNull();
    expect(buy.querySelector("[role=alert]")!.textContent).toBe("Enter a valid number");
    expect(buy.querySelector("input[name=phone]")!.getAttribute("aria-invalid")).toBe("true");
    expect(buy.textContent).toContain("Pay KES 20 with M-Pesa");
    const noStk = dom(renderPortal({ ...state({ screen: { name: "buy", pkg, phone: "" } }), config: { ...config, payments: { stk: false } } }));
    expect(noStk.querySelector("button[type=submit]")).toBeNull();
    expect(renderPortal(state({ screen: { name: "waiting", pkg, phone: "0712345678" } }))).toContain("Check your phone");
    const devices = dom(renderPortal(state({ screen: { name: "devices", devices: [{ id: "d1", mac: "AA:BB:••:••:EE:FF", label: null, lastSeenAt: null }] } })));
    expect(devices.querySelector("[data-action=remove-device]")!.getAttribute("data-id")).toBe("d1");
    expect(dom(renderPortal(state({ screen: { name: "claim_code", phone: "0712345678" } }))).querySelector("input[autocomplete=one-time-code]")).not.toBeNull();
  });

  it("known devices get a one-tap connect; loading and offline states have no config", () => {
    const known = dom(renderPortal({ ...state(), config: { ...config, device: { status: "active", planName: "1 Hour", expiresAt: "2026-12-16T15:00:00Z", phoneHint: "07•• ••• 678" } } }));
    expect(known.querySelector("[data-action=connect]")).not.toBeNull();
    expect(renderPortal({ ...state(), config: null, screen: { name: "offline" } })).toContain("data-action=\"reload\"");
  });

  it("vouchers: entry on the home page, a form with optional PIN, and offline use", () => {
    expect(dom(renderPortal(state())).querySelector("[data-action=voucher]")).not.toBeNull();
    const form = dom(renderPortal(state({ screen: { name: "voucher", code: "kas-<x>", pin: "", error: "Enter the code exactly as printed on the card." } })));
    expect(form.querySelector("form[data-form=voucher] input[name=code]")!.getAttribute("value")).toBe("kas-<x>");
    expect(form.querySelector("input[name=pin]")!.hasAttribute("required")).toBe(false);
    expect(form.querySelector("[role=alert]")!.textContent).toMatch(/exactly as printed/);
    // Offline: the voucher is still offered, and its form says why it may still work.
    const offline = dom(renderPortal({ ...state(), config: null, screen: { name: "offline" } }));
    expect(offline.querySelector("[data-action=voucher]")).not.toBeNull();
    const offlineForm = dom(renderPortal({ ...state(), config: null, screen: { name: "voucher", code: "", pin: "" } }));
    expect(offlineForm.textContent).toContain("router may still accept");
    expect(dom(renderPortal(state({ lang: "sw" }))).textContent).toContain("Una vocha ya Wi-Fi?");
  });
});

describe("outages and offers (§8.2, §7.4)", () => {
  it("shows a confirmed outage as plain text on every screen", () => {
    const notice = { ref: "INC-4", status: "confirmed" as const, message: "Problem in <b>Kasarani</b> since 14:10.", eta: null, startedAt: "2026-12-17T11:10:00Z" };
    const d = dom(renderPortal({ ...state(), config: { ...config, notice } }));
    const box = d.querySelector(".np-notice");
    expect(box?.getAttribute("role")).toBe("status");
    expect(box?.textContent).toContain("Problem in <b>Kasarani</b> since 14:10.");
    expect(box?.querySelector("b")).toBeNull();
    expect(dom(renderPortal(state())).querySelector(".np-notice")).toBeNull();
  });

  it("asks for offers consent with an unticked box", () => {
    const buy = dom(renderPortal(state({ screen: { name: "buy", pkg: config.packages[0], phone: "" } })));
    const box = buy.querySelector<HTMLInputElement>("input[name=offers]");
    expect(box).not.toBeNull();
    expect(box!.checked).toBe(false);
    expect(box!.hasAttribute("checked")).toBe(false);
  });
});

describe("router parameters and login", () => {
  it("reads and validates what the router passed", () => {
    const r = readRouterParams({
      pathname: `/hotspot/${NAS}`,
      search: "?mac=aa-bb-cc-dd-ee-ff&ip=10.5.50.9&login=http%3A%2F%2F10.5.50.1%2Flogin&orig=http%3A%2F%2Fexample.com%2F&err=&cid=ef&cch=0102ff",
    })!;
    expect(r).toMatchObject({ nasId: NAS, mac: "AA:BB:CC:DD:EE:FF", ip: "10.5.50.9", loginUrl: "http://10.5.50.1/login", error: null, chapId: "ef", chapChallenge: "0102ff" });
    const bad = readRouterParams({ pathname: `/hotspot/${NAS}`, search: "?mac=zz&ip=1.2.3&login=javascript:alert(1)&orig=http://u:p@x.test/&cid=xyz" })!;
    expect(bad).toMatchObject({ mac: null, ip: null, loginUrl: null, origUrl: null, chapId: null });
    expect(readRouterParams({ pathname: "/hotspot/not-a-uuid", search: "" })).toBeNull();
  });

  it("logs in with a GET to the router's own login URL", () => {
    const r = readRouterParams({ pathname: `/hotspot/${NAS}`, search: "?login=http%3A%2F%2Fhotspot.lan%2Flogin&orig=http%3A%2F%2Fexample.com%2Fnews" })!;
    // Credentials go to the router only: never to a site named in a link someone shared.
    for (const login of ["https://evil.example/login", "http://10.5.50.1.evil.example/login", "http://8.8.8.8/login"]) {
      const x = readRouterParams({ pathname: `/hotspot/${NAS}`, search: `?login=${encodeURIComponent(login)}` })!;
      expect(x.loginUrl).toBeNull();
      confirmLoginHost(x, "wifi.myisp.co.ke");
      expect(x.loginUrl).toBeNull();
    }
    const own = readRouterParams({ pathname: `/hotspot/${NAS}`, search: `?login=${encodeURIComponent("http://wifi.myisp.co.ke/login")}` })!;
    confirmLoginHost(own, "wifi.myisp.co.ke");
    expect(own.loginUrl).toBe("http://wifi.myisp.co.ke/login");
    const href = new URL(loginHref(r, { username: "AA:BB:CC:DD:EE:FF", password: "abc", chap: true })!);
    expect(href.origin + href.pathname).toBe("http://hotspot.lan/login");
    expect(Object.fromEntries(href.searchParams)).toEqual({ username: "AA:BB:CC:DD:EE:FF", password: "abc", dst: "http://example.com/news" });
    expect(loginHref({ ...r, loginUrl: null }, { username: "a", password: "b", chap: false })).toBeNull();
  });

  it("normalises Kenyan phone numbers and validity labels", () => {
    expect(normalizePhone("0712 345 678")).toBe("254712345678");
    expect(normalizePhone("+254 110 345 678")).toBe("254110345678");
    expect(normalizePhone("0812345678")).toBeNull();
    expect(validityText("en", { unit: "hours", value: 1 })).toBe("1 hour");
    expect(validityText("sw", { unit: "months", value: 2 })).toBe("miezi 2");
  });
});
