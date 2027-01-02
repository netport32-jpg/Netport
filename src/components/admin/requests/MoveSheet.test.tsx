import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { HouseMove } from "@/lib/moves-api";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/moves-api", async (orig) => ({ ...(await orig<typeof import("@/lib/moves-api")>()), movesApi: { page: vi.fn(), get: vi.fn(), offer: vi.fn(), notCovered: vi.fn(), cancel: vi.fn(), book: vi.fn(), pause: vi.fn() } }));
vi.mock("@/lib/ops-api", async (orig) => ({ ...(await orig<typeof import("@/lib/ops-api")>()), opsApi: { listStaff: vi.fn().mockResolvedValue([]) } }));
import { movesApi } from "@/lib/moves-api";
import { useAuth } from "@/stores/auth";
import { MoveSheet } from "./MoveSheet";

const MOVE: HouseMove = {
  id: "m1", ref: "MOVE-0001", status: "new", area: "Ruiru", address: "Flat B4", moveDate: "2027-02-01", phone: "254712345678", notes: null, feeKes: null, feePaid: false, refundPercent: 50, refundedKes: 0,
  offerNote: null, visitStart: null, visitEnd: null, canCancel: true, closeReason: null, closedBy: null, createdAt: new Date().toISOString(), answeredAt: null, acceptedAt: null, bookedAt: null, doneAt: null, closedAt: null,
  customer: { id: "c1", fullName: "Mary Wanjiru", phone: "254700000001", accountNumber: "A-1" }, from: { area: "Kasarani", address: "Plot 7" }, lat: null, lng: null, accuracyM: null, hasPin: true,
  plan: "Home 10", planStatus: "active", expiresAt: null, pausedUntil: null, jobId: null, jobRef: null, jobStatus: null, technicianName: null,
};
function show(over: Partial<HouseMove> = {}, permissions: PermissionCode[] = ["customers.view", "requests.manage", "jobs.manage", "customers.suspend"]) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "Asha" }, permissions, staffRoles: [] } as unknown as Session });
  const m = { ...MOVE, ...over };
  vi.mocked(movesApi.get).mockResolvedValue(m);
  for (const f of ["offer", "cancel", "book", "pause", "notCovered"] as const) vi.mocked(movesApi[f]).mockResolvedValue(m);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><MoveSheet id="m1" onClose={() => undefined} /></MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => vi.clearAllMocks());

it("shows from and to, and sends a price; no visit can be booked yet", async () => {
  show();
  expect(await screen.findByText("Plot 7, Kasarani")).toBeInTheDocument();
  expect(screen.getByText("Flat B4, Ruiru")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Book visit" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "We cover it" }));
  expect(await screen.findByRole("button", { name: "Send the price" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Moving fee (KES)"), { target: { value: "1500" } });
  fireEvent.click(screen.getByRole("button", { name: "Send the price" }));
  await waitFor(() => expect(movesApi.offer).toHaveBeenCalledWith("m1", 1500, null));
});

it("says what goes back: by the rule when the customer asked, all of it when the ISP stops", async () => {
  show({ status: "accepted", feeKes: 1001, feePaid: true });
  fireEvent.click(await screen.findByRole("button", { name: "Cancel move" }));
  expect(await screen.findByText("KES 1,001", { selector: "strong" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.getByText("KES 501", { selector: "strong" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "They stay" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel move" }));
  await waitFor(() => expect(movesApi.cancel).toHaveBeenCalledWith("m1", "They stay", true));
});

it("warns about an unpaid fee when booking, and a role that may only look has no buttons", async () => {
  show({ status: "accepted", feeKes: 800 });
  fireEvent.click(await screen.findByRole("button", { name: "Book visit" }));
  expect(await screen.findByText(/fee is not paid yet/)).toBeInTheDocument();
});

it("a role that may only look has no buttons", async () => {
  show({}, ["customers.view"]);
  expect(await screen.findByText("Your role can see moves but not change them.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "We cover it" })).toBeNull();
});
