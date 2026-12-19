import { describe, expect, it } from "vitest";
import type { CustomField, SavedMapping } from "@/lib/import-api";
import type { Sheet } from "@/lib/spreadsheet";
import { draftFrom, missingRequiredCustom, splitOptions, valuesFrom } from "@/components/admin/customers/custom-field-values";
import { DEFAULT_MAPPING, buildPayload, displaySample, isDateField, issuesCsv, mappingFits, needsDefaultRouter, samplesFor, unmatchedPlans } from "./import-logic";

const sheet: Sheet = {
  headers: ["Client", "Mobile", "Package", "Notes"],
  rows: [
    ["Jane", "0712345678", "Home 10 Mbps", "private"],
    ["John", "0723456789", "GOLD-50", ""],
    ["Amina", "0733456789", "gold 50", ""],
    ["Otis", "", "", ""],
  ],
  truncated: 0,
  firstLine: 3,
};

describe("import mapping helpers", () => {
  it("shows distinct sample values from a column", () => {
    expect(samplesFor(sheet, "Package")).toEqual(["Home 10 Mbps", "GOLD-50", "gold 50"]);
    expect(samplesFor(sheet, undefined)).toEqual([]);
  });

  it("shows Excel day numbers as dates, only for date fields", () => {
    expect(displaySample("46418", true)).toBe("31 Jan 2027");
    expect(displaySample("46418", false)).toBe("46418");
    expect(displaySample("31/01/2027", true)).toBe("31/01/2027");
    expect(displaySample("712345678", true)).toBe("712345678");
    expect(isDateField({ key: "expiresAt" })).toBe(true);
    expect(isDateField({ key: "custom.installed", type: "date" })).toBe(true);
    expect(isDateField({ key: "phone" })).toBe(false);
  });

  it("lists package names that need matching, ignoring case and punctuation, most used first", () => {
    expect(unmatchedPlans(sheet, "Package", ["home 10 mbps"])).toEqual([{ name: "GOLD-50", count: 2 }]);
  });

  it("needs a default router only when services come without a router column", () => {
    expect(needsDefaultRouter("customers", { ...DEFAULT_MAPPING, columns: { username: "U" } })).toBe(true);
    expect(needsDefaultRouter("customers", { ...DEFAULT_MAPPING, columns: { username: "U", router: "R" } })).toBe(false);
    expect(needsDefaultRouter("customers", { ...DEFAULT_MAPPING, columns: { username: "U" }, defaultNasId: "n" })).toBe(false);
    expect(needsDefaultRouter("payments", { ...DEFAULT_MAPPING, columns: { username: "U" } })).toBe(false);
  });

  it("uses a saved mapping only when all its columns are in the file", () => {
    const saved = (columns: Record<string, string>) => ({ id: "1", name: "x", target: "customers", updatedAt: "", mapping: { ...DEFAULT_MAPPING, columns } }) as SavedMapping;
    expect(mappingFits(saved({ fullName: "Client", phone: "Mobile" }), sheet.headers)).toBe(true);
    expect(mappingFits(saved({ fullName: "Client", phone: "Phone" }), sheet.headers)).toBe(false);
    expect(mappingFits(saved({}), sheet.headers)).toBe(false);
  });

  it("sends only mapped columns, the first data line, and a trimmed source name", () => {
    const p = buildPayload(sheet, "customers", "clients.xlsx", { ...DEFAULT_MAPPING, columns: { fullName: "Client", phone: "Mobile", email: "Gone" }, sourceSystem: "  ", planMap: { "GOLD-50": "p1", x: "" } });
    expect(p.headers).toEqual(["Client", "Mobile"]);
    expect(p.rows[0]).toEqual(["Jane", "0712345678"]);
    expect(p.firstLine).toBe(3);
    expect(p.mapping.columns).toEqual({ fullName: "Client", phone: "Mobile" });
    expect(p.mapping.sourceSystem).toBeUndefined();
    expect(p.mapping.planMap).toEqual({ "GOLD-50": "p1" });
  });

  it("writes the problem list as formula-safe CSV", () => {
    const csv = issuesCsv([{ row: 4, field: "phone", message: '"=1+1" is not a phone' }, { row: 5, field: null, message: "=HYPERLINK()" }], (k) => (k === "phone" ? "Phone" : k));
    expect(csv).toBe('"row","column","problem"\r\n"4","Phone","""=1+1"" is not a phone"\r\n"5","","\'=HYPERLINK()"\r\n');
  });
});

describe("custom field form values", () => {
  const fields = [
    { key: "block", type: "select", required: true, options: ["A", "B"] },
    { key: "units", type: "number", required: false },
    { key: "vip", type: "boolean", required: false },
  ] as CustomField[];

  it("turns inputs into typed values, sends only changes, and clears with null", () => {
    const original = { block: "A", units: 3 };
    const draft: Record<string, string> = { ...draftFrom(fields, original), units: "", vip: "true" };
    expect(draft.block).toBe("A");
    expect(valuesFrom(fields, draft, original)).toEqual({ units: null, vip: true });
    expect(valuesFrom(fields, { ...draft, units: "4.5" }, original)).toEqual({ units: 4.5, vip: true });
  });

  it("knows which required fields are empty", () => {
    expect(missingRequiredCustom(fields, { block: " " }).map((f) => f.key)).toEqual(["block"]);
  });

  it("splits options by line or comma without duplicates", () => {
    expect(splitOptions("Block A\nBlock B, Block A\n\n")).toEqual(["Block A", "Block B"]);
  });
});
