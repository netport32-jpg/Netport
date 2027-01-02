import { CODE_NAMES, kes2 } from "@/components/tax/tax-words";
import type { TaxPaper } from "./tax-api";
import { escapeHtml as e, qrSvg } from "./voucher-print";

/** Only KRA's own address goes into the QR: a phone that scans it must land at KRA. */
export const kraLink = (url: string | null): string | null => {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" && /(^|\.)kra\.go\.ke$/i.test(u.hostname) ? url : null;
  } catch {
    return null;
  }
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" }) : "");

/** One tax invoice on A4, with what KRA asks to be on it. */
export function taxInvoiceHtml(d: TaxPaper & { original?: { number: string; kraNumber: string | null } | null }): string {
  const link = kraLink(d.kraUrl);
  const credit = d.kind === "credit_note";
  const row = (k: string, v: string | null | undefined) => (v ? `<tr><th>${e(k)}</th><td>${e(v)}</td></tr>` : "");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${e(credit ? "Credit note" : "Tax invoice")} ${e(d.number)}</title><style>
@page { size: A4; margin: 16mm; }
body { font: 11pt/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; margin: 0 auto; max-width: 178mm; }
h1 { font-size: 19pt; margin: 0 0 2mm; } p { margin: 0; } .top { display: flex; justify-content: space-between; gap: 10mm; border-bottom: 0.5mm solid #111; padding-bottom: 5mm; }
.muted { color: #555; } table { width: 100%; border-collapse: collapse; margin-top: 6mm; } th { text-align: left; font-weight: 600; vertical-align: top; } th, td { padding: 1.6mm 2mm 1.6mm 0; overflow-wrap: anywhere; }
.items th, .items td { border-bottom: 0.2mm solid #bbb; } .num { text-align: right; white-space: nowrap; } .total { font-size: 13pt; font-weight: 700; }
.kra { display: flex; gap: 8mm; align-items: center; margin-top: 8mm; padding: 5mm; border: 0.3mm solid #111; } .kra table { margin: 0; font-size: 9.5pt; } .kra th { width: 38mm; } svg { flex: none; }
@media screen { body { padding: 10mm; } }
</style></head><body>
<div class="top"><div><h1>${credit ? "Credit note" : "Tax invoice"}</h1><p class="muted">${e(d.number)}</p><p class="muted">${e(when(d.soldAt))}</p></div>
<div><p><strong>${e(d.sellerName)}</strong></p><p>KRA PIN ${e(d.sellerPin)}</p><p>${e(d.sellerAddress)}</p></div></div>
<table>${row("Customer", d.buyerName)}${row("Customer KRA PIN", d.buyerPin)}${credit ? row("Corrects invoice", d.original ? `${d.original.number}${d.original.kraNumber ? ` (KRA ${d.original.kraNumber})` : ""}` : null) + row("Reason", d.reason) : ""}</table>
<table class="items"><tr><th>What for</th><th>Tax</th><th class="num">Amount</th></tr>
<tr><td>${e(d.description)}</td><td>${e(d.taxCode ? CODE_NAMES[d.taxCode].replace(/^D: .*/, "D: not for VAT") : "")}</td><td class="num">${e(kes2(d.price))}</td></tr>
${d.discount ? `<tr><td>Discount</td><td></td><td class="num">-${e(kes2(d.discount))}</td></tr>` : ""}
<tr><td colspan="2">Amount without tax</td><td class="num">${e(kes2(d.amount - (d.tax ?? 0)))}</td></tr>
<tr><td colspan="2">Tax</td><td class="num">${e(kes2(d.tax ?? 0))}</td></tr>
<tr class="total"><td colspan="2">Total${credit ? " given back" : ""}</td><td class="num">${e(kes2(d.amount))}</td></tr></table>
${d.status === "accepted" ? `<div class="kra">${link ? qrSvg(link, 34) : ""}<table>${row("KRA invoice number", d.kraNumber)}${row("KRA serial number", d.kraSerial)}${row("Receipt signature", d.kraSignature)}${row("Internal data", d.kraInternal)}${row("Accepted", when(d.acceptedAt))}${d.byHand ? row("Note", "Made at KRA by the seller. The seller's KRA paper is the original.") : ""}</table></div>${link ? `<p class="muted" style="margin-top:3mm">Scan the code to check this at KRA.</p>` : ""}` : `<p style="margin-top:8mm"><strong>Not a tax invoice yet: KRA has not accepted it.</strong></p>`}
</body></html>`;
}

/** Opens the print window, where "Save as PDF" is too. False when the browser blocked it. */
export function printTaxInvoice(d: Parameters<typeof taxInvoiceHtml>[0]): boolean {
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  // security-check: taxInvoiceHtml escapes every value
  w.document.write(taxInvoiceHtml(d));
  w.document.close();
  setTimeout(() => {
    w.focus();
    w.print();
  }, 300);
  return true;
}
