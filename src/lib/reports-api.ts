import { api } from "@/lib/api";

export type ReportBucket = "day" | "week" | "month";

export interface BusinessReport {
  range: { from: string; to: string; days: number; bucket: ReportBucket; timezone: string };
  money: {
    revenue: number;
    previous: number;
    change: number | null;
    payments: number;
    payers: number;
    arpu: number;
    prevArpu: number;
    home: number;
    hotspot: number;
  };
  customers: { activeNow: number; new: number; newPrevious: number; lost: number; renewalRate: number | null; renewalsDue: number };
  support: {
    opened: number;
    resolved: number;
    avgResolutionHours: number | null;
    withinSla: number | null;
    rating: number | null;
    ratings: number;
  };
  network: { outages: number; outageMinutes: number; customersAffected: number };
  series: { bucket: string; revenue: number; payments: number }[];
  byRail: { rail: string; revenue: number; payments: number }[];
  byPlan: { id: string | null; name: string; kind: string | null; revenue: number; payments: number }[];
  bySite: { id: string | null; name: string; revenue: number; payments: number }[];
  topAreas: { area: string; customers: number }[];
}

export interface TeamMember {
  id: string;
  name: string;
  department: string | null;
  reviewCode: string;
  staffNumber: number;
  fieldOnly: boolean;
  ticketsResolved: number;
  avgResolutionHours: number | null;
  withinSla: number | null;
  openTickets: number;
  jobsDone: number;
  installs: number;
  repairs: number;
  jobsOnTime: number | null;
  rating: number | null;
  ratings: number;
  /** Ratings from customers this person never served: kept, not counted. */
  unverifiedRatings?: number;
  /** Counted ratings given within 15 minutes of closing a visit. */
  onSpotRatings?: number;
  score: number;
  comments: { rating: number | null; comment: string; at: string }[];
}

export interface TeamReport {
  range: { from: string; to: string; days: number; timezone: string };
  members: TeamMember[];
  standout: { id: string; name: string; score: number } | null;
  totals: { ticketsResolved: number; jobsDone: number; installs: number; ratings: number };
}

export interface ReportFilters {
  from: string;
  to: string;
  siteId?: string;
  planId?: string;
  service?: "home" | "hotspot";
}

const qs = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();

export const reportsApi = {
  business: (f: ReportFilters) => api.get<BusinessReport>(`/analytics/business?${qs({ ...f })}`),
  team: (f: { from: string; to: string }) => api.get<TeamReport>(`/analytics/team?${qs(f)}`),
  insights: (f: ReportFilters) => api.post<{ text: string; model: string }>("/analytics/insights", f),
};

/** Plain names for how money came in. */
export function railName(rail: string): string {
  const names: Record<string, string> = {
    mpesa_c2b: "Paybill / Till",
    mpesa_stk: "M-Pesa prompt",
    mpesa_claim: "M-Pesa (code sent in)",
    mpesa_statement: "M-Pesa statement",
    mpesa_manual: "M-Pesa (recorded by staff)",
    paystack: "Card / Paystack",
    bank: "Bank transfer",
    manual: "Cash (recorded by staff)",
  };
  return names[rail] ?? rail.replace(/_/g, " ");
}
