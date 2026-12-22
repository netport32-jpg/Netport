import { describe, expect, it } from "vitest";
import type { TeamMember } from "./reports-api";
import { sortMembers } from "./team-sort";

const m = (name: string, over: Partial<TeamMember> = {}): TeamMember => ({
  id: name, name, department: null, reviewCode: "X", staffNumber: 1, fieldOnly: false, ticketsResolved: 0, avgResolutionHours: null,
  withinSla: null, openTickets: 0, jobsDone: 0, installs: 0, repairs: 0, jobsOnTime: null, rating: null, ratings: 0, score: 0, comments: [], ...over,
});

describe("sortMembers", () => {
  const list = [m("Ann", { score: 5, rating: 4.5 }), m("Ben", { score: 9, rating: null }), m("Cy", { score: 1, rating: 3 })];
  it("sorts by score both ways", () => {
    expect(sortMembers(list, "score", "desc").map((x) => x.name)).toEqual(["Ben", "Ann", "Cy"]);
    expect(sortMembers(list, "score", "asc").map((x) => x.name)).toEqual(["Cy", "Ann", "Ben"]);
  });
  it("keeps people without a rating last in either direction", () => {
    expect(sortMembers(list, "rating", "desc").map((x) => x.name)).toEqual(["Ann", "Cy", "Ben"]);
    expect(sortMembers(list, "rating", "asc").map((x) => x.name)).toEqual(["Cy", "Ann", "Ben"]);
  });
  it("sorts names alphabetically", () => {
    expect(sortMembers(list, "name", "desc").map((x) => x.name)).toEqual(["Cy", "Ben", "Ann"]);
  });
});
