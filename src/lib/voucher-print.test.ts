import { describe, expect, it } from "vitest";
import { escapeHtml, qrSvg, qrTarget, voucherCsv, voucherSheetHtml, type PrintCard, type PrintOptions } from "./voucher-print";

const opts = (over: Partial<PrintOptions> = {}): PrintOptions => ({
  layout: "a4-21",
  ispName: "Kasarani Wi-Fi",
  logoUrl: null,
  color: "#0f766e",
  wifiName: "Kasarani Free",
  dnsName: "wifi.kasarani.local",
  planName: "Day pass",
  validityText: "",
  price: 50,
  supportPhone: "0712345678",
  showQr: true,
  language: "both",
  batchName: "December",
  ...over,
});
const cards = (n: number, pin: string | null = null): PrintCard[] =>
  Array.from({ length: n }, (_, i) => ({ code: `ABCD${String(i).padStart(4, "2")}`, display: `ABCD-${String(i).padStart(4, "2")}`, pin, serial: i + 1 }));

describe("voucher print sheet", () => {
  it("puts 21 cards on each A4 page and breaks pages", () => {
    const html = voucherSheetHtml(cards(45), opts());
    expect(html.match(/<section class="sheet">/g)).toHaveLength(3);
    expect(html.match(/<div class="card">/g)).toHaveLength(45);
    expect(html).toContain("grid-template-columns: repeat(3, minmax(0, 1fr))");
  });

  it("uses one strip for a thermal roll", () => {
    const html = voucherSheetHtml(cards(5), opts({ layout: "thermal-58" }));
    expect(html.match(/<section class="sheet">/g)).toHaveLength(1);
    expect(html).toContain("size: 58mm auto");
  });

  it("escapes everything the ISP typed", () => {
    const html = voucherSheetHtml(cards(1), opts({ ispName: `<img src=x onerror=alert(1)>`, wifiName: `"><script>x</script>` }));
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("drops unsafe logo URLs and colours", () => {
    const html = voucherSheetHtml(cards(1), opts({ logoUrl: "javascript:alert(1)", color: "red;}body{display:none" }));
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("display:none");
    expect(voucherSheetHtml(cards(1), opts({ logoUrl: "https://cdn.example.com/l.png" }))).toContain('src="https://cdn.example.com/l.png"');
  });

  it("prints a QR for single-code cards and none for code + PIN", () => {
    expect(voucherSheetHtml(cards(1), opts())).toContain("<svg");
    expect(voucherSheetHtml(cards(1, "1234"), opts())).not.toContain("<svg");
    expect(voucherSheetHtml(cards(1), opts({ showQr: false }))).not.toContain("<svg");
  });

  it("drops the QR and instructions where they cannot fit or scan", () => {
    const tiny = voucherSheetHtml(cards(1), opts({ layout: "a4-65" }));
    expect(tiny).not.toContain("<svg");
    expect(tiny).not.toContain('class="how"');
    expect(tiny).toContain('<div class="plan">Day pass</div>');
    const mid = voucherSheetHtml(cards(1), opts({ layout: "a4-40" }));
    expect(mid).toContain('width="12mm"');
    expect(mid).not.toContain('class="how"');
  });

  it("scales only the on-screen preview", () => {
    expect(voucherSheetHtml(cards(1), opts(), { preview: true })).toContain("zoom: 0.8");
    expect(voucherSheetHtml(cards(1), opts())).not.toContain("zoom");
  });

  it("shows instructions in both languages", () => {
    const html = voucherSheetHtml(cards(1), opts());
    expect(html).toContain("Join “Kasarani Free”");
    expect(html).toContain("Unganisha “Kasarani Free”");
    expect(voucherSheetHtml(cards(1), opts({ language: "sw" }))).toContain('lang="sw"');
  });
});

describe("QR", () => {
  it("targets the router login with the code filled in", () => {
    expect(qrTarget("wifi.kasarani.local", "ABCD2345")).toBe("http://wifi.kasarani.local/login?username=ABCD2345&password=ABCD2345");
  });
  it("refuses a hotspot address that is not a host name", () => {
    expect(qrTarget("evil.com/phish?", "X")).toBeNull();
    expect(qrTarget("localhost", "X")).toBeNull();
  });
  it("renders a square SVG", () => {
    const svg = qrSvg("http://wifi.local/login?username=A", 15);
    expect(svg).toMatch(/viewBox="0 0 (\d+) \1"/);
    expect(svg).toContain('width="15mm"');
  });
});

describe("CSV", () => {
  it("has a header and one row per card", () => {
    const csv = voucherCsv(cards(2, "0042"), opts());
    expect(csv.trim().split("\n")).toEqual(["serial,code,pin,package,price", "1,ABCD-2220,0042,Day pass,50", "2,ABCD-2221,0042,Day pass,50"]);
  });
  it("neutralises spreadsheet formulas", () => {
    const csv = voucherCsv(cards(1), opts({ planName: "=HYPERLINK(\"http://x\")" }));
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
  });
});

describe("escapeHtml", () => {
  it("escapes the five specials", () => expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"));
});
