import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { Session } from "@/lib/types";

vi.mock("@/lib/operations-api", async (orig) => {
  const m = await orig<typeof import("@/lib/operations-api")>();
  return { ...m, jobsApi: { ...m.jobsApi, mine: vi.fn(), askTime: vi.fn() } };
});
vi.mock("@/lib/connection-check", () => ({ connectionCheckApi: { mine: vi.fn(), forCustomer: vi.fn() } }));
import { connectionCheckApi, type ConnectionCheck } from "@/lib/connection-check";
import { jobsApi, type CustomerJob } from "@/lib/operations-api";
import { addDays, nairobiDay } from "@/lib/visit-times";
import { useAuth } from "@/stores/auth";
import { ConnectionCheckCard } from "./ConnectionCheckCard";
import { TechnicianVisitCard } from "./TechnicianVisitCard";

const Support = () => {
  const l = useLocation();
  return <p>support: {(l.state as { finding: string }).finding}{l.search}</p>;
};
const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><Routes><Route path="/" element={ui} /><Route path="/app/support" element={<Support />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
const answer = (o: Partial<ConnectionCheck>): ConnectionCheck => ({ cause: "unknown", title: "We don't know yet", text: "t", step: "support", until: null, finding: "No news for 2 hours", checkedAt: "2027-01-05T06:00:00Z", ...o });

describe("Why am I offline?", () => {
  beforeEach(() => vi.clearAllMocks());

  it("takes the finding to support without putting it in the address", async () => {
    vi.mocked(connectionCheckApi.mine).mockResolvedValue(answer({}));
    wrap(<ConnectionCheckCard />);
    expect(await screen.findByRole("heading", { name: "We don't know yet" })).toBeInTheDocument();
    expect(screen.getByText("Checked at 09:00")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Contact support" }));
    expect(screen.getByText("support: No news for 2 hours")).toBeInTheDocument();
  });

  it.each([["pay", "link", "Pay now"], ["resume", "button", "Resume now"], ["restart", "button", "Check again"], ["wait", "button", "Check again"]] as const)("gives one next step: %s", async (step, role, name) => {
    vi.mocked(connectionCheckApi.mine).mockResolvedValue(answer({ cause: "x", step }));
    wrap(<ConnectionCheckCard />);
    expect(await screen.findByRole(role, { name })).toBeInTheDocument();
    expect([...screen.queryAllByRole("link"), ...screen.queryAllByRole("button")]).toHaveLength(1);
  });

  it("does not guess when the check itself fails", async () => {
    vi.mocked(connectionCheckApi.mine).mockRejectedValue(new Error("down"));
    wrap(<ConnectionCheckCard />);
    expect(await screen.findByRole("heading", { name: "Couldn't check your internet" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });
});

describe("Asking for another visit time", () => {
  const job: CustomerJob = {
    id: "j1", ref: "JOB-1", type: "install", typeLabel: "Installation", status: "scheduled", technician: null, scheduledStart: "2027-01-05T06:00:00Z", scheduledEnd: "2027-01-05T08:00:00Z",
    enRouteAt: null, arrivedAt: null, completedAt: null, canConfirm: false, confirmedAt: null, missedAt: null, canAskTime: true, asked: null,
  };
  beforeEach(() => {
    vi.clearAllMocks();
    useAuth.setState({ status: "authenticated", session: { role: "subscriber", accessToken: "t", user: { id: "c1", fullName: "Asha" } } as unknown as Session });
  });

  it("asks in Nairobi time and promises nothing", async () => {
    vi.mocked(jobsApi.mine).mockResolvedValue([job]);
    vi.mocked(jobsApi.askTime).mockResolvedValue({});
    wrap(<TechnicianVisitCard />);
    expect(await screen.findByText(/5 Jan, 09:00 to 11:00/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ask for another time" }));
    expect(screen.getByText(/This is a question, not a booking/)).toBeInTheDocument();
    const day = addDays(nairobiDay(), 3);
    fireEvent.change(screen.getByLabelText("Which day suits you?"), { target: { value: day } });
    fireEvent.click(screen.getByRole("button", { name: /Afternoon/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(jobsApi.askTime).toHaveBeenCalledWith("j1", { start: `${day}T09:00:00.000Z`, end: `${day}T14:00:00.000Z`, note: null }));
  });

  it("shows a missed visit and the answer", async () => {
    vi.mocked(jobsApi.mine).mockResolvedValue([
      { ...job, status: "open", scheduledStart: null, scheduledEnd: null, missedAt: "2027-01-05T09:00:00Z", asked: { status: "declined", start: "2027-01-06T05:00:00Z", end: "2027-01-06T09:00:00Z", note: null, reply: "Fully booked.", at: "2027-01-05T09:00:00Z" } },
    ]);
    wrap(<TechnicianVisitCard />);
    expect(await screen.findByText("Sorry, we missed your visit")).toBeInTheDocument();
    expect(screen.getByText(/We could not come .*6 Jan, 08:00 to 12:00\. Fully booked\./)).toBeInTheDocument();
  });
});
