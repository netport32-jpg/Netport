import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/operations-api", async (orig) => {
  const m = await orig<typeof import("@/lib/operations-api")>();
  return { ...m, jobsApi: { ...m.jobsApi, list: vi.fn(), calendar: vi.fn(), update: vi.fn(), missed: vi.fn(), answerTime: vi.fn() } };
});
import { jobsApi, type CalendarVisit, type JobDetail, type VisitCalendar } from "@/lib/operations-api";
import { addDays, nairobiDay, weekStart } from "@/lib/visit-times";
import { useAuth } from "@/stores/auth";
import AdminJobsPage from "./AdminJobsPage";

const monday = weekStart(nairobiDay());
const at = (day: string, time: string) => new Date(`${day}T${time}:00+03:00`).toISOString();
const visit = (o: Partial<CalendarVisit>): CalendarVisit => ({
  id: "j1", ref: "JOB-1", type: "install", status: "scheduled", priority: "normal", title: "Install at Asha's", address: null, customerName: "Asha", accountNumber: "A1",
  assigneeId: "t1", assigneeName: "Brian", scheduledStart: at(monday, "00:30"), scheduledEnd: at(monday, "02:00"), missedCount: 0, asked: null, clashesWith: [], ...o,
});
const calendar = (o: Partial<VisitCalendar>): VisitCalendar => ({ from: monday, days: 7, ownOnly: false, technicians: [{ id: "t1", name: "Brian" }, { id: "t2", name: "Carol" }], visits: [], needsTime: [], asks: [], late: [], ...o });
const saved = { id: "j1", ref: "JOB-1", clashes: [], assignee: null } as unknown as JobDetail;

async function show(permissions: PermissionCode[], data: VisitCalendar) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "t1", fullName: "Brian" }, permissions, staffRoles: [] } as unknown as Session });
  vi.mocked(jobsApi.list).mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 50 } } as never);
  vi.mocked(jobsApi.calendar).mockResolvedValue(data);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><AdminJobsPage /></MemoryRouter></QueryClientProvider>);
  const tab = screen.getByRole("tab", { name: "Calendar" });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
  await waitFor(() => expect(jobsApi.calendar).toHaveBeenCalledWith(monday, 7));
}

describe("Visit calendar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  });

  it("puts each visit with its technician, on its Nairobi day, and warns about clashes", async () => {
    await show(["jobs.manage"], calendar({ visits: [visit({ clashesWith: ["JOB-2"] }), visit({ id: "j3", ref: "JOB-3", title: "Nobody's", assigneeId: null, assigneeName: null })] }));
    const brian = (await screen.findByRole("rowheader", { name: "Brian" })).closest("tr")!;
    // 00:30 in Nairobi is still Sunday in UTC.
    const first = within(brian).getAllByRole("cell")[0];
    expect(within(first).getByText("00:30 to 02:00")).toBeInTheDocument();
    expect(within(first).getByText(/Same time as JOB-2/)).toBeInTheDocument();
    const nobody = screen.getByRole("rowheader", { name: "Nobody yet" }).closest("tr")!;
    expect(within(nobody).getByText("Nobody's")).toBeInTheDocument();
  });

  it("sends only what changed when a visit is moved, as Nairobi time", async () => {
    vi.mocked(jobsApi.update).mockResolvedValue(saved);
    await show(["jobs.manage"], calendar({ visits: [visit({})] }));
    fireEvent.click(await screen.findByRole("button", { name: "Move JOB-1" }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    const day = addDays(monday, 1);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: `${day}T10:00` } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: `${day}T11:00` } });
    expect(screen.getByRole("alert")).toHaveTextContent("The end must be after the start");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: `${day}T08:00` } });
    fireEvent.click(save);
    await waitFor(() => expect(jobsApi.update).toHaveBeenCalledWith("j1", { scheduledStart: at(day, "08:00"), scheduledEnd: at(day, "10:00") }));
  });

  it("needs a reason for a missed visit", async () => {
    vi.mocked(jobsApi.missed).mockResolvedValue(saved);
    await show(["jobs.manage"], calendar({ late: [visit({ scheduledStart: at(addDays(monday, -7), "09:00"), scheduledEnd: null })] }));
    fireEvent.click(await screen.findByRole("button", { name: "JOB-1 was missed" }));
    expect(screen.getByRole("button", { name: "Mark as missed" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Nobody was home" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as missed" }));
    await waitFor(() => expect(jobsApi.missed).toHaveBeenCalledWith("j1", { reason: "Nobody was home" }));
  });

  const asks = [visit({ asked: { status: "waiting", start: at(addDays(monday, 2), "08:00"), end: at(addDays(monday, 2), "12:00"), note: "I work mornings", reply: null, at: at(monday, "08:00") } })];
  it("answers a customer's wish for another time", async () => {
    vi.mocked(jobsApi.answerTime).mockResolvedValue(saved);
    await show(["jobs.manage"], calendar({ asks }));
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    fireEvent.change(screen.getByLabelText(/Message to the customer/), { target: { value: "Fully booked" } });
    fireEvent.click(screen.getByRole("button", { name: "Send and decline" }));
    await waitFor(() => expect(jobsApi.answerTime).toHaveBeenCalledWith("j1", false, "Fully booked"));
  });

  it("gives a technician no planning buttons", async () => {
    await show(["jobs.work"], calendar({ ownOnly: true, technicians: [{ id: "t1", name: "Brian" }], asks, visits: [visit({ scheduledStart: at(addDays(monday, 6), "23:00"), scheduledEnd: null })] }));
    expect(await screen.findByText(/Someone who plans the visits will answer/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Move/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /New job/ })).toBeNull();
  });

  it("is a list by day on a phone", async () => {
    Object.defineProperty(window, "innerWidth", { value: 360, configurable: true });
    await show(["jobs.view"], calendar({ visits: [visit({})] }));
    expect(await screen.findByText(/Brian/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("can be tried again after a failure", async () => {
    await show(["jobs.view"], calendar({}));
    await screen.findByText("No visits this week");
    vi.mocked(jobsApi.calendar).mockRejectedValueOnce(new Error("down"));
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() => expect(jobsApi.calendar).toHaveBeenLastCalledWith(addDays(monday, 7), 7));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No visits this week")).toBeInTheDocument();
  });
});
