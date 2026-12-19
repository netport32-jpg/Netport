import { describe, expect, it } from "vitest";
import { dataLabel, packageFacts, speedLabel, validityLabel, validityOf, validityShort } from "./packages";
import type { Plan } from "./types";

const plan = (over: Partial<Plan> = {}): Plan => ({
  id: "p", ispId: "t", name: "Home", speedMbps: 10, price: 1500, billingCycleDays: 30, description: "", features: [], isActive: true, sortOrder: 0, ...over,
});

describe("package helpers", () => {
  it("labels validity naturally", () => {
    expect(validityLabel({ unit: "days", value: 30 })).toBe("30 days");
    expect(validityLabel({ unit: "days", value: 7 })).toBe("1 week");
    expect(validityLabel({ unit: "months", value: 1 })).toBe("1 month");
    expect(validityLabel({ unit: "hours", value: 3 })).toBe("3 hours");
    expect(validityShort({ unit: "hours", value: 3 })).toBe("3h");
  });

  it("falls back to billing days for older payloads", () => {
    expect(validityOf(plan())).toEqual({ unit: "days", value: 30 });
    expect(validityOf(plan({ validity: { unit: "months", value: 1 } }))).toEqual({ unit: "months", value: 1 });
  });

  it("describes speed, data and window", () => {
    expect(speedLabel(plan({ uploadMbps: 5 }))).toBe("10/5 Mbps");
    expect(dataLabel(51_200)).toBe("50 GB");
    expect(dataLabel(1536)).toBe("1.5 GB");
    expect(packageFacts(plan({ dataCapMb: 51_200, fupMbps: 2, timeWindow: { start: "06:00", end: "23:00" } }))).toEqual([
      "10 Mbps",
      "30 days",
      "50 GB then 2 Mbps",
      "06:00–23:00",
    ]);
  });
});

describe("package form", () => {
  it("round-trips a full package and converts GB ↔ MB", async () => {
    const { packageFormFrom, packageFormSchema, packagePayload } = await import("./packages");
    const p = plan({
      uploadMbps: 5, burst: { downMbps: 20, upMbps: 10, thresholdPct: 75, seconds: 16 }, validity: { unit: "months", value: 1 },
      dataCapMb: 51_200, fupMbps: 2, timeWindow: { start: "06:00", end: "23:00" }, visibility: "segment", visibilityRules: { tags: ["vip"] }, visibleOn: ["app"],
    });
    const payload = packagePayload(packageFormSchema.parse(packageFormFrom(p)));
    expect(payload).toMatchObject({
      uploadMbps: 5, burst: p.burst, validity: { unit: "months", value: 1 }, dataCapMb: 51_200, fupMbps: 2,
      timeWindow: p.timeWindow, visibility: "segment", visibilityRules: { tags: ["vip"] }, visibleOn: ["app"],
    });
  });

  it("switched-off sections are sent as null so edits can remove them", async () => {
    const { packageFormFrom, packageFormSchema, packagePayload } = await import("./packages");
    const f = { ...packageFormFrom(plan({ dataCapMb: 1024, fupMbps: 2 })), capGb: "", fupMbps: "" };
    const payload = packagePayload(packageFormSchema.parse(f));
    expect(payload).toMatchObject({ dataCapMb: null, fupMbps: null, burst: null, timeWindow: null, visibilityRules: null, uploadMbps: null });
  });

  it("mirrors the server's cross-field rules", async () => {
    const { packageFormFrom, packageFormSchema } = await import("./packages");
    const base = packageFormFrom(plan());
    const issues = (f: object) => packageFormSchema.safeParse({ ...base, ...f }).error?.issues.map((i) => i.path.join(".")) ?? [];
    expect(issues({ fupMbps: 2 })).toContain("fupMbps");
    expect(issues({ burstOn: true, burstDown: 5, burstUp: 20 })).toContain("burstDown");
    expect(issues({ visibility: "segment" })).toContain("ruleTags");
    expect(issues({ visibleOn: [] })).toContain("visibleOn");
    expect(issues({})).toEqual([]);
  });
});
