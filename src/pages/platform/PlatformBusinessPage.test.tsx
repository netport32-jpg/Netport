import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/business-api", async (orig) => ({ ...(await orig<typeof import("@/lib/business-api")>()), businessApi: { overview: vi.fn() } }));
import { businessApi, type BusinessOverview } from "@/lib/business-api";
import PlatformBusinessPage from "./PlatformBusinessPage";

const empty: BusinessOverview = {
  generatedAt: "2027-02-10T09:00:00Z",
  recurring: { lastCompleteMonth: "2026-12", months: [], invoices: { monthlyKes: 0, paidAheadUsedKes: 0, paidAheadKes: 0, otherKes: 0, draftKes: 0, totalKes: 0 } },
  trials: { steps: (["signed_up", "router", "customer", "payment", "paid_netport"] as const).map((step) => ({ step, isps: 0, stoppedBefore: 0 })), starting: 0, settlingDays: 14, erased: 0, stuck: [] },
  costs: { isps: [], totals: { incomeKes: 0, costKes: 0, leftKes: 0, smsCostUnknown: 0, whatsappMessages: 0 }, kesPerUsd: 130 },
  usage: { isps: 0, noCounts: 0, tooNew: 0, nearLimit: [], falling: [] },
  unpaid: { ages: [], totalKes: 0, late: [] },
  leaving: { left: 0, notRecorded: 0, pauseReasons: [] },
  cohorts: [],
};
const month = (m: string, o: object) => ({ month: m, startKes: 0, newKes: 0, grownKes: 0, shrunkKes: 0, lostKes: 0, endKes: 0, newIsps: 0, lostIsps: 0, paying: 1, complete: true, ...o });
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><PlatformBusinessPage /></MemoryRouter></QueryClientProvider>);

describe("Business page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says when there is too little data", async () => {
    vi.mocked(businessApi.overview).mockResolvedValue(empty);
    show();
    expect(await screen.findByText(/no month is finished yet/)).toBeInTheDocument();
    expect(screen.getByText(/no ISP has a monthly bill/)).toBeInTheDocument();
    expect(screen.getByText("Nothing is unpaid.")).toBeInTheDocument();
  });

  it("shows the change, unfinished months and what is not known", async () => {
    vi.mocked(businessApi.overview).mockResolvedValue({
      ...empty,
      recurring: { ...empty.recurring, months: [month("2026-11", { newKes: 1000, endKes: 1000 }), month("2026-12", { startKes: 1000, grownKes: 500, endKes: 1500 }), month("2027-01", { startKes: 1500, lostKes: 1200, endKes: 300, complete: false })] },
      costs: { ...empty.costs, totals: { ...empty.costs.totals, smsCostUnknown: 4 }, isps: [{ tenantId: "t1", name: "Kilifi Net", period: "December 2026", income: { billKes: 1500, smsKes: 1.2, aiKes: 0 }, cost: { smsKes: 0.75, aiKes: 0 }, incomeKes: 1501.2, costKes: 0.75, leftKes: 1500.45, smsSent: 9, smsCostUnknown: 4, whatsappMessages: 0 }] },
      leaving: { left: 2, notRecorded: 2, pauseReasons: [] },
    });
    show();
    const income = await screen.findByRole("region", { name: "Monthly income from ISPs" });
    const row = within(income).getByText("Dec 2026").closest("tr")!;
    expect(row).toHaveTextContent(/500/);
    // January still misses bills: its "lost" is not shown as if ISPs had left.
    const open = within(income).getByText("Jan 2027 (not finished)").closest("tr")!;
    expect(open).not.toHaveTextContent(/1,200/);
    expect(open).toHaveTextContent(/so far/);
    expect(screen.getByText("KES 1,500.45", { selector: "td strong" })).toBeInTheDocument();
    expect(screen.getByText("4 of 9 unknown")).toBeInTheDocument();
    expect(screen.getByText("Not recorded").closest("tr")).toHaveTextContent("2");
  });

  it("can be tried again", async () => {
    vi.mocked(businessApi.overview).mockRejectedValueOnce(new Error("down")).mockResolvedValue(empty);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nothing is unpaid.")).toBeInTheDocument();
  });
});
