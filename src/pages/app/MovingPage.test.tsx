import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { MyMove } from "@/lib/moves-api";
import type { Session } from "@/lib/types";

vi.mock("@/lib/moves-api", async (orig) => ({ ...(await orig<typeof import("@/lib/moves-api")>()), myMoveApi: { get: vi.fn(), ask: vi.fn(), accept: vi.fn(), cancel: vi.fn() } }));
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), getMe: vi.fn().mockResolvedValue({}), initiatePayment: vi.fn(), getPaymentStatus: vi.fn() }));

import { ApiError, getPaymentStatus, initiatePayment } from "@/lib/api";
import { nairobiDate } from "@/lib/connection-requests-api";
import { myMoveApi, refundOf, refundWords } from "@/lib/moves-api";
import { useAuth } from "@/stores/auth";
import MovingPage from "./MovingPage";

const MOVE: MyMove = {
  id: "m1", ref: "MOVE-0001", status: "offered", area: "Ruiru", address: "Flat B4", moveDate: nairobiDate(5), phone: "254712345678", notes: null, feeKes: 1000, feePaid: false,
  refundPercent: 50, refundedKes: 0, offerNote: null, visitStart: null, visitEnd: null, canCancel: true, closeReason: null, closedBy: null, createdAt: new Date().toISOString(),
  answeredAt: null, acceptedAt: null, bookedAt: null, doneAt: null, closedAt: null, invoiceId: null, technician: null, hasPin: false,
};
function show(move: MyMove | null) {
  useAuth.setState({ status: "authenticated", session: { role: "subscriber", accessToken: "t", user: { id: "c1", fullName: "Mary", phone: "254712345678" } } as unknown as Session });
  vi.mocked(myMoveApi.get).mockResolvedValue({ move });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><MovingPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => vi.clearAllMocks());

it("asks for the new place and day, and says what is missing", async () => {
  vi.mocked(myMoveApi.ask).mockResolvedValue({ move: { ...MOVE, status: "new", feeKes: null } });
  show(null);
  const send = await screen.findByRole("button", { name: "Ask to move my internet" });
  fireEvent.click(send);
  expect(screen.getByText("Write the estate or building you are moving to.")).toBeInTheDocument();
  expect(screen.getByText("Choose the day you move.")).toBeInTheDocument();
  expect(myMoveApi.ask).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Estate or building you are moving to"), { target: { value: " Ruiru " } });
  fireEvent.change(screen.getByLabelText("Day you are moving"), { target: { value: nairobiDate(5) } });
  fireEvent.click(send);
  await waitFor(() => expect(myMoveApi.ask).toHaveBeenCalledWith(expect.objectContaining({ area: "Ruiru", moveDate: nairobiDate(5), phone: "254712345678" })));
  expect(await screen.findByText("We are checking if we reach your new place")).toBeInTheDocument();
});

it("shows the price and the refund rule before they agree, and sends the price they saw", async () => {
  vi.mocked(myMoveApi.accept).mockResolvedValue({ move: { ...MOVE, status: "accepted", invoiceId: "i1" } });
  show(MOVE);
  expect(await screen.findByText(/KES 500 goes back to your account/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Agree to/ }));
  await waitFor(() => expect(myMoveApi.accept).toHaveBeenCalledWith("m1", 1000));
  expect(await screen.findByRole("button", { name: "Pay the fee with M-Pesa" })).toBeInTheDocument();
});

it("keeps the same payment key when no answer came back, so a retry can't charge twice", async () => {
  vi.mocked(initiatePayment).mockRejectedValueOnce(new ApiError(0, "NETWORK", "No connection")).mockResolvedValueOnce({ id: "p1", status: "processing" } as never);
  vi.mocked(getPaymentStatus).mockResolvedValue({ id: "p1", status: "processing" } as never);
  show({ ...MOVE, status: "accepted", invoiceId: "i1" });
  fireEvent.click(await screen.findByRole("button", { name: "Pay the fee with M-Pesa" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Pay the fee with M-Pesa" }));
  expect(await screen.findByText("Check your phone and enter your M-Pesa PIN")).toBeInTheDocument();
  const [a, b] = vi.mocked(initiatePayment).mock.calls.map(([x]) => x);
  expect(a).toEqual({ invoiceId: "i1", phone: "254712345678", idempotencyKey: b.idempotencyKey });
});

it("says what comes back before a paid move is cancelled", async () => {
  vi.mocked(myMoveApi.cancel).mockResolvedValue({ move: { ...MOVE, status: "cancelled", refundedKes: 500 } });
  show({ ...MOVE, status: "booked", feePaid: true });
  fireEvent.click(await screen.findByRole("button", { name: "Cancel the move" }));
  const box = await screen.findByRole("alertdialog");
  expect(within(box).getByText(/KES 500 of the KES 1,000 fee goes back/)).toBeInTheDocument();
  expect(myMoveApi.cancel).not.toHaveBeenCalled();
  fireEvent.click(within(box).getByRole("button", { name: "Cancel the move" }));
  expect(await screen.findByText(/KES 500 is back on your account/)).toBeInTheDocument();
});

it("no cancel button once the technician is on the way", async () => {
  show({ ...MOVE, status: "booked", canCancel: false });
  expect(await screen.findByText(/The technician is on the way/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel the move" })).toBeNull();
});

it("refund sums match the server's", () => {
  expect([refundOf(1001, 50), refundOf(1000, 100), refundOf(1000, 0), refundOf(1, 1)]).toEqual([501, 1000, 0, 1]);
  expect(refundWords(1000, 0)).toBe("Once paid, this fee is not returned if you cancel.");
});
