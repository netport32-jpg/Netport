import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ConnectionRequest } from "@/lib/connection-requests-api";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/connection-requests-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/connection-requests-api")>()),
  connectionRequestsApi: {
    page: vi.fn(), summary: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), contacted: vi.fn(), noCoverage: vi.fn(), reopen: vi.fn(),
    cancel: vi.fn(), book: vi.fn(), sendPrompt: vi.fn(), settings: vi.fn(), setSettings: vi.fn(),
  },
}));
vi.mock("@/lib/admin-api", async (orig) => ({ ...(await orig<typeof import("@/lib/admin-api")>()), adminApi: { listPlans: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/lib/ops-api", async (orig) => ({ ...(await orig<typeof import("@/lib/ops-api")>()), opsApi: { listStaff: vi.fn().mockResolvedValue([]) } }));

import { ApiError } from "@/lib/api";
import { connectionRequestsApi as requests } from "@/lib/connection-requests-api";
import { useAuth } from "@/stores/auth";
import { windowProblem } from "@/components/admin/requests/request-draft";
import AdminRequestsPage from "./AdminRequestsPage";

const REQ: ConnectionRequest = {
  id: "r1", ref: "REQ-0012", source: "referral", status: "new", fullName: "Kevin Otieno", phone: "254712345678", altPhone: null, email: null,
  area: "Kahawa West", address: "Blue gate", lat: null, lng: null, accuracyM: null, preferredDate: null, notes: null,
  plan: { id: "p1", name: "Home 10", price: 2500 }, referrer: { id: "c1", name: "Mary Wanjiru" }, customerId: null, customerAccountNumber: null,
  jobId: null, jobRef: null, jobStatus: null, visitStart: null, technicianName: null, amountDue: null, payWhen: null, paidAt: null,
  createdAt: new Date(Date.now() - 5 * 3_600_000).toISOString(), contactedAt: null, bookedAt: null, installedAt: null, connectedAt: null,
  closeReason: null, waitingTooLong: true,
};
const STAFF: PermissionCode[] = ["customers.view", "customers.edit", "requests.manage", "jobs.manage", "plans.view", "staff.view"];

function show(permissions: PermissionCode[], rows: ConnectionRequest[] = [REQ], url = "/admin/requests", failure?: ApiError) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "Asha" }, permissions, staffRoles: [] } as unknown as Session });
  vi.mocked(requests.page).mockResolvedValue({ data: rows, meta: { page: 1, limit: 25, total: rows.length, hasMore: false } });
  if (failure) vi.mocked(requests.page).mockRejectedValue(failure);
  vi.mocked(requests.get).mockImplementation(async (id) => rows.find((r) => r.id === id)!);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}><AdminRequestsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requests.summary).mockResolvedValue({ new: 1, contacted: 0, booked: 0, installed: 0, noCoverage: 3, waitingTooLong: 1, noCoverageAreas: [{ area: "Juja Farm", count: 3 }] });
});

describe("New requests", () => {
  it("shows who is waiting, for how long, and how to reach them", async () => {
    show(STAFF);
    expect(await screen.findByRole("button", { name: "Kevin Otieno" })).toBeInTheDocument();
    expect(screen.getByText("5 h")).toBeInTheDocument();
    expect(screen.getByText("Too long")).toBeInTheDocument();
    expect(await screen.findByText("1 person has waited too long for a call.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Call Kevin Otieno/ })).toHaveAttribute("href", "tel:+254712345678");
    expect(screen.getByRole("link", { name: "WhatsApp Kevin Otieno" })).toHaveAttribute("href", "https://wa.me/254712345678");
    expect(requests.page).toHaveBeenCalledWith(expect.objectContaining({ status: "open", page: 1 }));
  });

  it("opens the no-coverage people behind an area", async () => {
    show(STAFF);
    fireEvent.click(await screen.findByRole("button", { name: /Juja Farm/ }));
    await waitFor(() => expect(requests.page).toHaveBeenLastCalledWith(expect.objectContaining({ status: "no_coverage", search: "Juja Farm" })));
  });

  it("says when nobody is waiting, and offers a retry when loading fails", async () => {
    const { unmount } = show(STAFF, []);
    expect(await screen.findByText("Nobody is waiting")).toBeInTheDocument();
    unmount();
    show(STAFF, [], undefined, new ApiError(500, "INTERNAL", "Server trouble"));
    expect(await screen.findByText("Couldn't load the requests")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("lets someone with view only look, not change", async () => {
    show(["customers.view"], [REQ], "/admin/requests?id=r1");
    expect(await screen.findByText("Your role can see requests but not change them.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Book visit" })).toBeNull();
    expect(screen.queryByText("Add request")).toBeNull();
    expect(screen.queryByText("Form link and settings")).toBeNull();
    expect(screen.queryByText("Location")).toBeNull();
  });

  it("keeps booking for people who may plan field jobs", async () => {
    show(["customers.view", "customers.edit", "requests.manage"], [REQ], "/admin/requests?id=r1");
    expect(await screen.findByRole("button", { name: "Book visit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "I called them" })).toBeEnabled();
  });

  it("explains why there is nothing to choose when the ISP sells no home packages", async () => {
    show(STAFF, [{ ...REQ, plan: null }], "/admin/requests?id=r1");
    fireEvent.click(await screen.findByRole("button", { name: "Book visit" }));
    const dialog = await screen.findByRole("dialog", { name: /Book a visit/ });
    expect(await within(dialog).findByText("No home packages yet")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Add a package" })).toHaveAttribute("href", "/admin/plans");
    expect(within(dialog).getByRole("combobox", { name: "Package" })).toBeDisabled();
  });

  it("books with the package they chose and shows the server's reason when it can't", async () => {
    show(STAFF, [REQ], "/admin/requests?id=r1");
    fireEvent.click(await screen.findByRole("button", { name: "Book visit" }));
    const dialog = await screen.findByRole("dialog", { name: "Book a visit for Kevin Otieno" });
    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "2099-01-05T09:00" } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "2099-01-05T08:00" } });
    expect(within(dialog).getByText("The visit must end after it starts.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Book visit" })).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "2099-01-05T11:00" } });
    vi.mocked(requests.book).mockRejectedValueOnce(new ApiError(409, "CUSTOMER_EXISTS", "This phone number already belongs to a customer."));
    fireEvent.click(within(dialog).getByRole("button", { name: "Book visit" }));
    expect(await within(dialog).findByText("This phone number already belongs to a customer.")).toBeInTheDocument();

    vi.mocked(requests.book).mockResolvedValueOnce({ ...REQ, status: "booked", jobId: "j1", jobRef: "JOB-0004", customerId: "c9" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Book visit" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Book a visit/ })).toBeNull());
    expect(requests.book).toHaveBeenLastCalledWith("r1", {
      planId: "p1", assigneeId: null, scheduledStart: new Date("2099-01-05T09:00").toISOString(), scheduledEnd: new Date("2099-01-05T11:00").toISOString(), notes: null,
    });
  });

  it("asks before sending a prompt and retries a lost answer with the same key", async () => {
    show(STAFF, [{ ...REQ, status: "installed", customerId: "c9", amountDue: 2500, waitingTooLong: false }], "/admin/requests?id=r1");
    fireEvent.click(await screen.findByRole("button", { name: "Send M-Pesa prompt" }));
    expect(requests.sendPrompt).not.toHaveBeenCalled();
    vi.mocked(requests.sendPrompt).mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "Can't reach the server."));
    const send = await screen.findByRole("button", { name: "Send prompt for KES 2,500" });
    fireEvent.click(send);
    expect(await screen.findByText("Can't reach the server.")).toBeInTheDocument();
    vi.mocked(requests.sendPrompt).mockResolvedValueOnce({ id: "pay1", status: "pending", message: null });
    fireEvent.click(screen.getByRole("button", { name: "Send prompt for KES 2,500" }));
    expect(await screen.findByText("Prompt sent")).toBeInTheDocument();
    const keys = vi.mocked(requests.sendPrompt).mock.calls.map((c) => c[1]);
    expect(keys[0]).toBe(keys[1]);
  });

  it("checks a walk-in's phone before adding them", async () => {
    show(STAFF);
    fireEvent.click(await screen.findByRole("button", { name: "Add request" }));
    const dialog = await screen.findByRole("dialog", { name: "Add request" });
    fireEvent.change(within(dialog).getByLabelText("Full name"), { target: { value: "Grace Njeri" } });
    fireEvent.change(within(dialog).getByLabelText("Phone"), { target: { value: "12345" } });
    fireEvent.change(within(dialog).getByLabelText("Estate or building"), { target: { value: "Ruiru" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add request" }));
    expect(within(dialog).getByText("Enter a mobile number like 0712 345 678.")).toBeInTheDocument();
    expect(requests.create).not.toHaveBeenCalled();
    vi.mocked(requests.create).mockResolvedValue({ ...REQ, id: "r2", ref: "REQ-0013" });
    fireEvent.change(within(dialog).getByLabelText("Phone"), { target: { value: "0712 345 678" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add request" }));
    await waitFor(() => expect(requests.create).toHaveBeenCalledWith(expect.objectContaining({ fullName: "Grace Njeri", area: "Ruiru", planId: null }), expect.any(String)));
  });
});

describe("visit window", () => {
  it("may be empty, but not backwards or in the past", () => {
    expect(windowProblem("", "")).toBeNull();
    expect(windowProblem("", "2099-01-05T08:00")).toMatch(/starts too/);
    expect(windowProblem("2020-01-05T08:00", "")).toMatch(/has passed/);
  });
});
