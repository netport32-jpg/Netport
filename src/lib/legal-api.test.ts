import { describe, expect, it } from "vitest";
import { legalBlocks } from "./legal-api";

describe("legalBlocks", () => {
  it("turns # lines into headings and keeps paragraphs", () => {
    expect(legalBlocks("# Payment\nPay in advance.\nNo refunds.\n\n## Fair use\nBe kind.")).toEqual([
      { kind: "h", text: "Payment" },
      { kind: "p", text: "Pay in advance.\nNo refunds." },
      { kind: "h", text: "Fair use" },
      { kind: "p", text: "Be kind." },
    ]);
  });
  it("leaves HTML as text", () => expect(legalBlocks("<b>hi</b>")).toEqual([{ kind: "p", text: "<b>hi</b>" }]));
  it("ignores #hashtags without a space", () => expect(legalBlocks("#promo")).toEqual([{ kind: "p", text: "#promo" }]));
});
