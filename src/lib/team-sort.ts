import type { TeamMember } from "@/lib/reports-api";

export type SortKey = "score" | "name" | "rating" | "ticketsResolved" | "avgResolutionHours" | "withinSla" | "installs" | "repairs" | "jobsOnTime" | "openTickets";


/** Sort with "no data" always last, whichever direction. */
export function sortMembers(list: TeamMember[], key: SortKey, dir: "asc" | "desc"): TeamMember[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    if (key === "name") return sign * a.name.localeCompare(b.name);
    const x = a[key] as number | null;
    const y = b[key] as number | null;
    if (x === null && y === null) return a.name.localeCompare(b.name);
    if (x === null) return 1;
    if (y === null) return -1;
    return sign * (x - y) || a.name.localeCompare(b.name);
  });
}

