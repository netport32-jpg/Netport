import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { LeftToPay, Plan } from "@/lib/types";

vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  getMyPlanChangeQuote: vi.fn(),
  getPaymentInstructions: vi.fn(),
  initiatePayment: vi.fn(),
  getMySubscription: vi.fn(),
  listMyPayments: vi.fn(),
}));
vi.mock("@/lib/portal-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/portal-api")>()),
  getMyReferralCode: vi.fn(),
  listMyReferralRewards: vi.fn(),
  listMyReferrals: vi.fn(),
}));
vi.mock("@/hooks/use-branding", () => ({ useBranding: () => ({ branding: { appName: "Kilima" }, tenant: null, flag: () => true, features: {} }) }));
vi.mock("@/lib/sms-gateways-api", async (orig) => ({ ...(await orig<typeof import("@/lib/sms-gateways-api")>()), consentApi: { audience: vi.fn() } }));
vi.mock("@/lib/admin-api", async (orig) => {
  const real = await orig<typeof import("@/lib/admin-api")>();
  return { ...real, adminApi: { ...real.adminApi, listBroadcasts: vi.fn(), sendBroadcast: vi.fn(), listMessageTemplates: vi.fn().mockResolvedValue([]) } };
});

import { getMyPlanChangeQuote, getMySubscription, getPaymentInstructions, initiatePayment, listMyPayments } from "@/lib/api";
import { getMyReferralCode, listMyReferralRewards, listMyReferrals } from "@/lib/portal-api";
import { consentApi } from "@/lib/sms-gateways-api";
import PaymentsPage from "@/pages/app/PaymentsPage";
import ReferralsPage from "@/pages/app/ReferralsPage";
import AdminBroadcastsPage from "@/pages/admin/AdminBroadcastsPage";
import { useAuth } from "@/stores/auth";
import type { Session } from "@/lib/types";
import { PaymentSheet } from "./PaymentSheet";
import { buildReceiptText, leftToShow } from "./helpers";

const LEFT: LeftToPay = { amount: 400, price: 1000, credit: 600, planId: "p1", planName: "Home 10", dueNow: true };
const PLAN = { id: "p1", name: "Home 10", price: 1000, speedMbps: 10, billingCycleDays: 30, validity: { unit: "days", value: 30 } } as unknown as Plan;

const show = (ui: ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPaymentInstructions).mockResolvedValue({ accountNumber: "KN1", creditBalance: 600, leftToPay: LEFT, mpesa: { type: "paybill", paybill: "123456", collectionMode: "stk_live", stkEnabled: true }, banks: [] } as never);
});

describe("what is left to pay", () => {
  it("fills the pay screen with the server's figure, which can be changed", async () => {
    vi.mocked(getMyPlanChangeQuote).mockResolvedValue({ mode: "renewal", amount: 1000, toPay: 400, toPayOutside: 400, discount: 0 } as never);
    vi.mocked(initiatePayment).mockResolvedValue({ id: "x", status: "processing", amount: 150 } as never);
    show(<PaymentSheet plan={PLAN} onClose={() => undefined} />);
    const amount = (await screen.findByLabelText(/Amount to pay now/)) as HTMLInputElement;
    await waitFor(() => expect(amount.value).toBe("400"));
    fireEvent.change(amount, { target: { value: "0" } });
    expect(screen.getByText(/1 shilling or more/)).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "150" } });
    fireEvent.click(screen.getByRole("button", { name: /M-Pesa prompt/ }));
    fireEvent.change(await screen.findByLabelText("M-Pesa number"), { target: { value: "0712345678" } });
    fireEvent.submit(screen.getByLabelText("M-Pesa number").closest("form")!);
    await waitFor(() => expect(initiatePayment).toHaveBeenCalledWith(expect.objectContaining({ planId: "p1", amount: 150 })));
  });

  it("offers to try again when the price cannot be loaded", async () => {
    vi.mocked(getMyPlanChangeQuote).mockRejectedValue(new Error("no network"));
    show(<PaymentSheet plan={PLAN} onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: /try again/i }));
    await waitFor(() => expect(getMyPlanChangeQuote).toHaveBeenCalledTimes(2));
  });

  it("is on the payments page and the receipt, and hidden when nothing was started", async () => {
    vi.mocked(getMySubscription).mockResolvedValue({ leftToPay: LEFT } as never);
    vi.mocked(listMyPayments).mockResolvedValue([]);
    show(<PaymentsPage />);
    expect(await screen.findByText(/Left to pay for Home 10/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pay now" })).toHaveAttribute("href", "/app/subscription");
    expect(buildReceiptText({ ispName: "Kilima", amount: 600, accountNumber: "KN1", date: "2027-01-01T08:00:00Z", leftToPay: 400 } as never)).toMatch(/Left to pay: KES\s?400/);
    expect(leftToShow({ ...LEFT, credit: 0, dueNow: false })).toBeNull();
    expect(leftToShow({ ...LEFT, amount: 0 })).toBeNull();
  });
});

it("a waiting friend reward shows its date", async () => {
  useAuth.setState({ status: "authenticated", session: { role: "subscriber", accessToken: "t", user: { id: "c1", fullName: "Jane", status: "active" } } as unknown as Session });
  vi.mocked(getMyReferralCode).mockResolvedValue({ code: "JANE1", shareUrl: "https://x.test/r/JANE1", rewardDescription: "KES 200 credit", eligible: true } as never);
  vi.mocked(listMyReferralRewards).mockResolvedValue({ data: [{ id: "r1", rewardType: "credit", rewardValue: 200, description: "KES 200 credit", status: "pending", givenAt: null, state: "waiting", waitingUntil: "2027-01-15T09:00:00Z", expiresAt: null, createdAt: "2027-01-01T09:00:00Z" }] } as never);
  vi.mocked(listMyReferrals).mockResolvedValue({ data: [] } as never);
  show(<ReferralsPage />);
  expect((await screen.findAllByText(/Waiting until .*15/)).length).toBeGreaterThan(0);
});

it("staff choose Offer or Service notice and see who is left out and why", async () => {
  const { adminApi } = await import("@/lib/admin-api");
  vi.mocked(adminApi.listBroadcasts).mockResolvedValue([]);
  vi.mocked(consentApi.audience).mockResolvedValue({ kind: "offer", total: 10, recipients: 5, excludedNoConsent: 3, excludedOfferToday: 2 } as never);
  show(<AdminBroadcastsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /send/i }));
  expect(await screen.findByText("Choose Offer or Service notice.")).toBeInTheDocument();
  expect(consentApi.audience).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: "Offer" }));
  expect(await screen.findByText(/2 left out: they already got an offer today/)).toBeInTheDocument();
  expect(screen.getByText(/haven't agreed to offers/)).toBeInTheDocument();
  expect(vi.mocked(consentApi.audience).mock.calls.at(-1)).toEqual(["all", "promo", undefined, "offer"]);
  fireEvent.click(screen.getByRole("radio", { name: "Service notice" }));
  await waitFor(() => expect(vi.mocked(consentApi.audience).mock.calls.at(-1)).toEqual(["all", "system", undefined, "notice"]));
});
