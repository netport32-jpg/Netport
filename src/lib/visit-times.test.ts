import { describe, expect, it } from "vitest";
import { addDays, fromLocalInput, nairobiDay, toLocalInput, weekStart, windowText } from "./visit-times";

describe("visit times in Nairobi", () => {
  it("changes day at 21:00 UTC, whatever the computer's zone", () => {
    expect(nairobiDay("2027-01-04T20:59:59Z")).toBe("2027-01-04");
    expect(nairobiDay("2027-01-04T21:00:00Z")).toBe("2027-01-05");
  });
  it("goes into a field and back unchanged", () => {
    expect(toLocalInput("2026-12-31T21:30:00.000Z")).toBe("2027-01-01T00:30");
    expect(fromLocalInput("2027-01-01T00:30")).toBe("2026-12-31T21:30:00.000Z");
    expect(toLocalInput(null)).toBe("");
    expect(fromLocalInput("")).toBeNull();
  });
  it("starts weeks on Monday, over a year's end", () => {
    expect(weekStart("2027-01-03")).toBe("2026-12-28"); // a Sunday
    expect(weekStart("2026-12-28")).toBe("2026-12-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("names the second day when a visit ends on another one", () => {
    expect(windowText("2027-01-05T06:00:00Z", "2027-01-05T08:00:00Z")).toMatch(/5 Jan, 09:00 to 11:00$/);
    expect(windowText("2027-01-05T19:00:00Z", "2027-01-05T22:00:00Z")).toMatch(/5 Jan, 22:00 to .*6 Jan, 01:00$/);
    expect(windowText(null, null)).toBeNull();
  });
});
