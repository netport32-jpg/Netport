/**
 * Voucher print designer output (MASTER_PLAN §30.2): a standalone, printable HTML document —
 * A4 sheets (21 / 40 / 65 per page) or thermal rolls (58 / 80 mm). The browser's print dialog
 * makes the PDF. Pure: same input, same markup (tested), every value escaped.
 */
import { encode } from "uqr";

export type PrintLayout = "a4-21" | "a4-40" | "a4-65" | "thermal-58" | "thermal-80";

export interface PrintCard {
  code: string;
  display: string;
  pin: string | null;
  serial: number;
}

export interface PrintOptions {
  layout: PrintLayout;
  ispName: string;
  logoUrl: string | null;
  color: string;
  wifiName: string;
  /** Hotspot DNS name: the QR opens http://<dnsName>/login with the code (single-code cards). */
  dnsName: string;
  planName: string;
  validityText: string;
  price: number | null;
  supportPhone: string | null;
  showQr: boolean;
  language: "en" | "sw" | "both";
  batchName: string;
}

/**
 * Per layout: grid, font size, QR size (0 = none: too small to scan) and whether the join
 * instructions fit. A4 cards share 281 mm × 194 mm (8 mm margins); every line must fit its row.
 */
export const LAYOUTS: Record<PrintLayout, { label: string; cols: number; rows: number; thermal: boolean; width: string; fontPt: number; qrMm: number; instructions: boolean }> = {
  "a4-21": { label: "A4 · 21 per page (3 × 7)", cols: 3, rows: 7, thermal: false, width: "210mm", fontPt: 8, qrMm: 14, instructions: true },
  "a4-40": { label: "A4 · 40 per page (4 × 10)", cols: 4, rows: 10, thermal: false, width: "210mm", fontPt: 7, qrMm: 12, instructions: false },
  "a4-65": { label: "A4 · 65 per page (5 × 13)", cols: 5, rows: 13, thermal: false, width: "210mm", fontPt: 6.5, qrMm: 0, instructions: false },
  "thermal-58": { label: "Thermal roll 58 mm", cols: 1, rows: 1, thermal: true, width: "58mm", fontPt: 9, qrMm: 22, instructions: true },
  "thermal-80": { label: "Thermal roll 80 mm", cols: 1, rows: 1, thermal: true, width: "80mm", fontPt: 10, qrMm: 26, instructions: true },
};

const TEXT = {
  en: { connect: (wifi: string) => `Join “${wifi}”, open any page, enter the code.`, code: "Code", pin: "PIN", help: "Help" },
  sw: { connect: (wifi: string) => `Unganisha “${wifi}”, fungua ukurasa, weka nambari.`, code: "Nambari", pin: "PIN", help: "Msaada" },
};

export function escapeHtml(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const safeImage = (u: string | null) => (u && /^https:\/\/[^\s"'()<>\\]+$/.test(u) ? u : null);

/** Where a printed QR takes the phone: the router's own login, code filled in (no API needed). */
export function qrTarget(dnsName: string, code: string): string | null {
  const host = dnsName.trim().toLowerCase();
  if (!HOST.test(host)) return null;
  const q = new URLSearchParams({ username: code, password: code });
  return `http://${host}/login?${q.toString()}`;
}

/** One compact SVG path per QR (thousands of cards stay light). */
export function qrSvg(text: string, sizeMm: number): string {
  const { data, size } = encode(text, { ecc: "M", border: 1 });
  let d = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (data[y][x]) d += `M${x} ${y}h1v1h-1z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${sizeMm}mm" height="${sizeMm}mm" shape-rendering="crispEdges" aria-hidden="true"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function card(c: PrintCard, o: PrintOptions): string {
  const L = LAYOUTS[o.layout];
  const langs = o.language === "both" ? (["en", "sw"] as const) : [o.language];
  const t = TEXT[langs[0]];
  const qr = o.showQr && L.qrMm > 0 && !c.pin ? qrTarget(o.dnsName, c.code) : null;
  const logo = safeImage(o.logoUrl);
  return `<div class="card">
  <div class="head">${logo ? `<img src="${escapeHtml(logo)}" alt="">` : ""}<span class="isp">${escapeHtml(o.ispName)}</span>${o.price !== null ? `<span class="price">KES ${escapeHtml(o.price.toLocaleString("en-KE"))}</span>` : ""}</div>
  <div class="plan">${escapeHtml(o.planName)}${o.validityText ? ` · ${escapeHtml(o.validityText)}` : ""}</div>
  <div class="body">
    <div class="codes">${
      // Small cards keep code and PIN on one line so they never spill into the footer.
      !L.instructions && c.pin
        ? `<div class="label">${escapeHtml(t.code)} · ${escapeHtml(t.pin)}</div><div class="code">${escapeHtml(c.display)} <span class="pin">${escapeHtml(c.pin)}</span></div>`
        : `<div class="label">${escapeHtml(t.code)}</div><div class="code">${escapeHtml(c.display)}</div>${c.pin ? `<div class="label">${escapeHtml(t.pin)}</div><div class="code">${escapeHtml(c.pin)}</div>` : ""}`
    }</div>
    ${qr ? qrSvg(qr, L.qrMm) : ""}
  </div>
  ${!L.instructions ? "" : langs.map((l) => `<div class="how">${escapeHtml(TEXT[l].connect(o.wifiName))}</div>`).join("")}
  <div class="foot"><span>#${c.serial}</span>${o.supportPhone ? `<span>${escapeHtml(t.help)}: ${escapeHtml(o.supportPhone)}</span>` : ""}</div>
</div>`;
}

/** `preview` scales an A4 sheet down to fit the designer's preview pane (screen only). */
export function voucherSheetHtml(cards: PrintCard[], o: PrintOptions, opts: { preview?: boolean } = {}): string {
  const L = LAYOUTS[o.layout];
  const color = HEX.test(o.color) ? o.color : "#0f766e";
  const pageSize = L.thermal ? `${L.width} auto` : "A4";
  const cardH = L.thermal ? "auto" : `${Math.floor(((297 - 16) / L.rows) * 100) / 100}mm`;
  const fs = L.fontPt;
  const sheets: string[] = [];
  const per = L.thermal ? cards.length : L.cols * L.rows;
  for (let i = 0; i < cards.length; i += per) {
    sheets.push(`<section class="sheet">${cards.slice(i, i + per).map((c) => card(c, o)).join("")}</section>`);
  }
  return `<!DOCTYPE html><html lang="${o.language === "sw" ? "sw" : "en"}"><head><meta charset="utf-8"><title>${escapeHtml(o.batchName)} · vouchers</title>
<style>
@page { size: ${pageSize}; margin: ${L.thermal ? "2mm" : "8mm"}; }
* { box-sizing: border-box; }
body { margin: 0; font: ${fs}pt/1.25 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet { display: grid; grid-template-columns: repeat(${L.cols}, minmax(0, 1fr)); ${L.thermal ? "" : `grid-auto-rows: ${cardH};`} gap: 0; page-break-after: always; break-after: page; }
.sheet:last-child { page-break-after: auto; break-after: auto; }
.card { border: 0.3mm dashed #999; padding: 1.2mm 1.8mm; display: flex; flex-direction: column; gap: 0.5mm; overflow: hidden; break-inside: avoid; min-width: 0; ${L.thermal ? "border-width: 0 0 0.3mm 0; padding: 3mm 1mm;" : ""} }
.card > * { flex-shrink: 0; min-width: 0; }
.head { display: flex; align-items: center; gap: 1.5mm; border-bottom: 0.6mm solid ${color}; padding-bottom: 0.6mm; }
.head img { height: 1.6em; max-width: 12mm; object-fit: contain; }
.isp { font-weight: 700; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.price { font-weight: 800; color: ${color}; white-space: nowrap; }
.plan { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.body { display: flex; align-items: center; justify-content: space-between; gap: 1.5mm; flex: 1 1 auto; min-height: 0; }
.codes { min-width: 0; }
.label { font-size: 0.8em; color: #555; text-transform: uppercase; letter-spacing: 0.04em; }
.code { font: 700 1.35em/1.1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: 0.04em; }
.code .pin { margin-left: 0.6em; color: #333; }
.how { font-size: 0.74em; line-height: 1.15; color: #333; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }${L.thermal ? "\n.how { white-space: normal; }" : ""}
.foot { display: flex; justify-content: space-between; font-size: 0.8em; color: #555; }
svg { flex: none; }
@media screen { body { background: #e5e7eb; padding: 12px; ${opts.preview && !L.thermal ? "zoom: 0.8;" : ""} } .sheet { background: #fff; margin: 0 auto 12px; ${L.thermal ? `width: calc(${L.width} - 4mm);` : "width: 194mm;"} box-shadow: 0 1px 4px rgba(0,0,0,.15); } }
</style></head><body>${sheets.join("")}</body></html>`;
}

/** CSV for the ISP's own records or another print shop. */
export function voucherCsv(cards: PrintCard[], o: Pick<PrintOptions, "planName" | "price">): string {
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    // Spreadsheet formula injection: neutralise leading = + - @.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = [["serial", "code", "pin", "package", "price"], ...cards.map((c) => [c.serial, c.display, c.pin ?? "", o.planName, o.price ?? ""])];
  return rows.map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
