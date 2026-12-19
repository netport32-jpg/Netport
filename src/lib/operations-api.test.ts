import { describe, expect, it } from "vitest";
import { describeGrant, describeJobEvent } from "./operations-api";

describe("describeGrant", () => {
  it("words each kind of compensation the way staff read it", () => {
    expect(describeGrant({ kind: "time", mode: "fixed", seconds: 86_400 })).toBe("1 day extra");
    expect(describeGrant({ kind: "time", mode: "fixed", seconds: 3 * 86_400 })).toBe("3 days extra");
    expect(describeGrant({ kind: "time", mode: "fixed", seconds: 7_200 })).toBe("2 hours extra");
    expect(describeGrant({ kind: "time", mode: "outage", unit: "day" })).toBe("Outage length, rounded up to the day");
    expect(describeGrant({ kind: "credit", amount: 1500 })).toBe("KES 1,500 credit");
  });
});

describe("describeJobEvent", () => {
  const ev = (type: string, body: string | null, data: unknown = null) => ({ id: "x", type, actorType: "staff", actorName: "Wanjiru", body, data, at: "2026-12-17T10:00:00Z" });
  it("says what happened even when the event has no text", () => {
    expect(describeJobEvent(ev("status", null, { from: "scheduled", to: "en_route" }))).toBe("is on the way");
    expect(describeJobEvent(ev("check_in", null, { to: "on_site" }))).toBe("arrived on site");
    expect(describeJobEvent(ev("checklist", "Find the fault", { done: true }))).toBe("ticked “Find the fault”");
    expect(describeJobEvent(ev("status", "Re-aligned the CPE", { to: "done" }))).toBe("finished the job: Re-aligned the CPE");
    expect(describeJobEvent(ev("note", "Gate code 1234"))).toBe("Gate code 1234");
  });
});
