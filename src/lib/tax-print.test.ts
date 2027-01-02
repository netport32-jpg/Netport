import { describe, expect, it } from "vitest";
import type { TaxPaper } from "./tax-api";
import { kraLink, taxInvoiceHtml } from "./tax-print";

const paper: TaxPaper = {
  id: "1", number: "ACME-I000001", kind: "invoice", status: "accepted", soldAt: "2027-01-02T09:00:00Z", description: "Home 10 Mbps", price: 1160, discount: 0, amount: 1160, tax: 160, taxCode: "B",
  buyerName: "Mary <script>alert(1)</script>", buyerPin: "P051234567X", sellerName: "Acme & Sons", sellerPin: "P000000001T", sellerAddress: "Nairobi", reason: null,
  kraNumber: "KRA-77", kraSerial: "KRACU01", kraSignature: "ABCD", kraInternal: "EFGH", kraUrl: "https://etims.kra.go.ke/common/link?Data=x", acceptedAt: "2027-01-02T09:01:00Z", byHand: false,
};

describe("printed tax invoice", () => {
  it("carries what KRA asks for, and nothing in it can run", () => {
    const html = taxInvoiceHtml(paper);
    for (const x of ["ACME-I000001", "P000000001T", "P051234567X", "KES 1,160.00", "KES 1,000.00", "KES 160.00", "KRA-77", "KRACU01", "ABCD", "Acme &amp; Sons", "<svg"]) expect(html).toContain(x);
    expect(html).not.toContain("<script>");
  });
  it("only KRA's own address becomes a code to scan", () => {
    expect(kraLink("https://etims.kra.go.ke/x")).not.toBeNull();
    for (const bad of ["http://etims.kra.go.ke/x", "https://kra.go.ke.evil.com/x", "https://evilkra.go.ke/x", "javascript:alert(1)", null]) expect(kraLink(bad)).toBeNull();
    expect(taxInvoiceHtml({ ...paper, kraUrl: "https://evil.com" })).not.toContain("<svg");
  });
  it("says so when KRA has not accepted it, and names the invoice a credit note corrects", () => {
    expect(taxInvoiceHtml({ ...paper, status: "waiting" })).toContain("KRA has not accepted it");
    const html = taxInvoiceHtml({ ...paper, kind: "credit_note", reason: "Refund", original: { number: "ACME-I000009", kraNumber: "KRA-9" } });
    expect(html).toContain("Credit note");
    expect(html).toContain("ACME-I000009 (KRA KRA-9)");
  });
});
