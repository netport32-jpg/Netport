import { describe, expect, it } from "vitest";
import { documentTotals, periodDates } from "./finance-api";

describe("documentTotals (mirrors the server)", () => {
  it("inclusive 16%", () => expect(documentTotals([{ description: "x", quantity: 1, unitPrice: 11_600, taxable: true }], 1600, true)).toEqual({ subtotal: 10_000, taxAmount: 1_600, total: 11_600 }));
  it("exclusive with an exempt line", () =>
    expect(
      documentTotals(
        [
          { description: "a", quantity: 2, unitPrice: 5_000, taxable: true },
          { description: "b", quantity: 1, unitPrice: 3_000, taxable: false },
        ],
        1600,
        false,
      ),
    ).toEqual({ subtotal: 13_000, taxAmount: 1_600, total: 14_600 }));
});

describe("periodDates", () => {
  const now = new Date(2026, 1, 14); // 14 Feb 2026
  it("last month spans the whole of January", () => expect(periodDates("last_month", now)).toEqual({ from: "2026-01-01", to: "2026-01-31" }));
  it("this quarter starts in January", () => expect(periodDates("this_quarter", now)).toEqual({ from: "2026-01-01", to: "2026-02-14" }));
  it("last 12 months starts the March before", () => expect(periodDates("last_12", now).from).toBe("2025-03-01"));
});
