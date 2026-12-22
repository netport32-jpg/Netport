import { describe, expect, it } from "vitest";
import { rangeFor } from "./time-range";

const now = new Date(2026, 11, 22, 15, 30); // 22 Dec 2026 15:30 local

describe("rangeFor", () => {
  it("any time has no bounds", () => {
    expect(rangeFor("all", {}, now)).toEqual({});
  });

  it("today starts at local midnight", () => {
    expect(rangeFor("today", {}, now)).toEqual({ from: new Date(2026, 11, 22).toISOString() });
  });

  it("yesterday is a closed day", () => {
    expect(rangeFor("yesterday", {}, now)).toEqual({
      from: new Date(2026, 11, 21).toISOString(),
      to: new Date(2026, 11, 22).toISOString(),
    });
  });

  it("last 7 days includes today", () => {
    expect(rangeFor("7d", {}, now).from).toBe(new Date(2026, 11, 16).toISOString());
  });

  it("last hour is relative to now", () => {
    expect(rangeFor("1h", {}, now).from).toBe(new Date(2026, 11, 22, 14, 30).toISOString());
  });

  it("custom range includes the end day", () => {
    expect(rangeFor("custom", { from: "2026-12-01", to: "2026-12-05" }, now)).toEqual({
      from: new Date(2026, 11, 1).toISOString(),
      to: new Date(2026, 11, 6).toISOString(),
    });
  });

  it("custom range swaps reversed dates", () => {
    expect(rangeFor("custom", { from: "2026-12-05", to: "2026-12-01" }, now)).toEqual({
      from: new Date(2026, 11, 1).toISOString(),
      to: new Date(2026, 11, 6).toISOString(),
    });
  });

  it("custom range with one side open", () => {
    expect(rangeFor("custom", { from: "2026-12-01" }, now)).toEqual({ from: new Date(2026, 11, 1).toISOString(), to: undefined });
    expect(rangeFor("custom", { from: "garbage" }, now)).toEqual({ from: undefined, to: undefined });
  });
});
