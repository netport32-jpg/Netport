import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/api", async (orig) => {
  const m = await orig<typeof import("@/lib/api")>();
  return { ...m, api: { ...m.api, get: vi.fn(), post: vi.fn(), put: vi.fn() } };
});
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { CreditDialog } from "@/components/admin/customers/control/CreditDialog";
import { CloseAccountCard } from "@/components/admin/billing/CloseAccountCard";
import { PaymentSteps } from "@/components/payments/PaymentSteps";
import AdminApprovalsPage from "./AdminApprovalsPage";

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const limit = { limitKes: 5000, givenTodayKes: 4000, takenTodayKes: 0, canChange: false };
const show = (ui: ReactNode, permissions: PermissionCode[] = []) => {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "me", fullName: "Brian" }, tenant: null, permissions, staffRoles: [] } as unknown as Session });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
};
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});

describe("Adjust credit", () => {
  it("says before saving that it needs a second person, and keeps one key for a retry", async () => {
    get.mockResolvedValue(limit);
    post.mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "Lost")).mockResolvedValue({ status: "pending_approval", approvalId: "a", message: "Waits" });
    const close = vi.fn();
    show(<CreditDialog customerId="c1" open onOpenChange={close} />);
    expect(await screen.findByText(/still add KES 1,000 today/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adjust credit" })).toBeDisabled();
    type(/Amount/, "1001");
    type(/Why/, "Goodwill");
    fireEvent.click(await screen.findByRole("button", { name: "Ask for approval" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask for approval" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Ask for approval" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
    expect(post.mock.calls[0]).toEqual(["/customers/c1/credit", { amount: 1001, note: "Goodwill", requestKey: expect.any(String) }]);
  });
});

describe("Approvals", () => {
  const approval = { id: "a1", kind: "credit", status: "requested", customerId: "c1", customerName: "Asha", accountNumber: "A1", seconds: 0, duration: "", amountKes: 6000, reason: "credit", note: "Storm", requestedBy: "Carol", requestedById: "other", decidedBy: null, decisionNote: null, createdAt: new Date().toISOString(), expiresAt: new Date().toISOString(), decidedAt: null };
  const serve = (a: object, canChange: boolean) => get.mockImplementation((path: string) => Promise.resolve(path.endsWith("credit-limit") ? { ...limit, canChange } : { data: [a] }) as never);

  it("shows the amount and lets another person approve", async () => {
    serve(approval, false);
    post.mockResolvedValue({ status: "approved" });
    show(<AdminApprovalsPage />, ["payments.approve"]);
    expect(await screen.findByText(/\+KES 6,000 credit/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/New daily limit/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/approvals/a1/approve", {}));
  });

  it("offers approving your own only to the owner", async () => {
    serve({ ...approval, requestedById: "me" }, false);
    show(<AdminApprovalsPage />, ["payments.approve"]);
    expect(await screen.findByRole("button", { name: "Withdraw" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  });

  it("the owner sets the limit", async () => {
    serve({ ...approval, requestedById: "me" }, true);
    vi.mocked(api.put).mockResolvedValue({ ...limit, limitKes: 0 });
    show(<AdminApprovalsPage />, ["payments.approve"]);
    expect(await screen.findByRole("button", { name: "Approve it myself" })).toBeInTheDocument();
    type(/New daily limit/, "0");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/approvals/credit-limit", { limitKes: 0 }));
  });
});

describe("Payment steps", () => {
  const steps = [
    { key: "received", state: "done", at: "2027-01-01T08:00:00Z", text: "The money arrived.", next: null },
    { key: "online", state: "stuck", at: null, text: "KES 900 is missing.", next: "Pay KES 900 more." },
  ];
  it("asks the customer's address for customers and staff's for staff, and can try again", async () => {
    get.mockRejectedValueOnce(new ApiError(500, "X", "Broken")).mockResolvedValue({ paymentId: "p", steps, note: null });
    show(<PaymentSteps paymentId="p" />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Pay KES 900 more.")).toBeInTheDocument();
    expect(screen.getByText(/needs attention/)).toBeInTheDocument();
    expect(get).toHaveBeenLastCalledWith("/me/payments/p/steps");
    show(<PaymentSteps paymentId="p" asStaff />);
    await waitFor(() => expect(get).toHaveBeenLastCalledWith("/payments/p/steps"));
  });
});

describe("Close account", () => {
  const view = { closesAt: "2027-01-15T00:00:00+03:00", exportUntil: "2027-02-14T00:00:00+03:00", onTrial: false, unpaidKes: 900, unusedCreditKes: 0, messageMoneyKes: 0, request: null };
  const waiting = { ...view, request: { id: "r", status: "waiting", reason: null, requestedBy: "Jane", requestedAt: "2027-01-01T08:00:00Z", closedAt: null } };

  it("shows what happens before asking, then offers to keep the account", async () => {
    get.mockResolvedValue(view);
    post.mockResolvedValueOnce(waiting).mockResolvedValueOnce(view);
    show(<CloseAccountCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Close account" }));
    expect(screen.getByText(/Your customers stay online/)).toBeInTheDocument();
    expect(screen.getByText(/KES 900 is still to be paid/)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Close on/ }));
    await screen.findByText(/Asked by Jane/);
    fireEvent.click(await screen.findByRole("button", { name: "Keep my account" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/saas-billing/closing/cancel", {}));
    expect(await screen.findByRole("button", { name: "Close account" })).toBeInTheDocument();
  });

  it("is not shown to someone who is not the owner", async () => {
    get.mockRejectedValue(new ApiError(403, "OWNER_ONLY", "No"));
    show(<CloseAccountCard />);
    await waitFor(() => expect(screen.queryByText(/Close this account/)).toBeNull());
    expect(screen.queryByRole("button")).toBeNull();
  });
});
