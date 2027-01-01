import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { SaasReceivingPublic } from "@/lib/admin-api";
import type { SentMessage, SmsWalletDetail } from "@/lib/messages-api";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/messages-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/messages-api")>()),
  messagesApi: { wallet: vi.fn(), page: vi.fn(), exportCsv: vi.fn(), previewResend: vi.fn(), resend: vi.fn(), entries: vi.fn(), warnings: vi.fn(), saveWarnings: vi.fn(), settings: vi.fn(), saveSettings: vi.fn() },
}));
vi.mock("@/lib/sms-gateways-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/sms-gateways-api")>()),
  smsGatewaysApi: { list: vi.fn().mockResolvedValue([]), inbound: vi.fn().mockResolvedValue({ data: [] }), presets: vi.fn().mockResolvedValue([]) },
}));

import { ApiError } from "@/lib/api";
import { messagesApi as messages, smsCostText } from "@/lib/messages-api";
import { smsTopUp } from "@/lib/topup-bonus";
import { useAuth } from "@/stores/auth";
import { levelHint } from "@/components/admin/messages/BalanceWarnings";
import AdminMessagesPage from "./AdminMessagesPage";

const WARNINGS = { lowBalanceKes: 60, urgentBalanceKes: 30, staffIds: [], sms: false, staff: [{ id: "s1", name: "Jane Accounts", email: "jane@isp.test" }], minKes: 10, maxKes: 100_000, priceKes: 0.6, perDayKes: 30, used: true };
const WALLET: SmsWalletDetail = {
  balanceKes: 1198.8, priceKes: 0.6, messagesLeft: 1998, lowBalanceKes: 60, lowBalance: false, usedThisMonthKes: 6, sentThisMonth: 10, ownGateways: 0, platformFallback: true, minTopUpKes: 50,
};
const RECEIVING = { stkAvailable: true, checkoutAvailable: false, mpesaEnabled: false, bankEnabled: false } as unknown as SaasReceivingPublic;
const MSG: SentMessage = {
  id: "m1", channel: "sms", type: "notice", toMasked: "2547***11", customer: { id: "c1", name: "Mary Wanjiru", accountNumber: "KN1001" }, text: "Your internet is back on.", hidden: false,
  result: "not_delivered", reason: "The phone network could not deliver it: the phone is off, out of reach, or the number is wrong.", error: null, parts: 1, costKes: 0.6, ownGateway: false,
  deliveredAt: null, resendOfId: null, resentAt: null, canResend: true, createdAt: "2027-01-01T08:00:00Z",
};
const ALL: PermissionCode[] = ["messages.view", "messages.resend", "messages.wallet", "messages.gateways", "customers.view"];

function show(permissions = ALL, rows: SentMessage[] = [MSG], url = "/admin/messages") {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "Asha" }, permissions, staffRoles: [] } as unknown as Session });
  vi.mocked(messages.page).mockResolvedValue({ data: rows, meta: { page: 1, limit: 25, total: rows.length, hasMore: false } });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}><AdminMessagesPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(messages.wallet).mockResolvedValue({ sms: WALLET, receiving: RECEIVING });
  vi.mocked(messages.settings).mockResolvedValue({ senderId: null, platformFallback: true });
  vi.mocked(messages.warnings).mockResolvedValue(WARNINGS);
  vi.mocked(messages.previewResend).mockResolvedValue({ messages: 1, parts: 1, costKes: 0.6, enough: true, mayArriveTwice: 0, refused: [] });
  vi.mocked(messages.resend).mockResolvedValue({ queued: 1, refused: [] });
});

describe("Messages page", () => {
  it("shows the money left, what one message costs, and every message", async () => {
    show();
    const bar = await screen.findByRole("region", { name: "Message balance" });
    expect(within(bar).getByText(/1,198\.80/)).toBeInTheDocument();
    expect(within(bar).getByText("1,998 messages")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Mary Wanjiru" })).toHaveAttribute("href", "/admin/customers/c1");
    expect(screen.getByText("Your internet is back on.")).toBeInTheDocument();
    expect(screen.getByText(/the phone is off/)).toBeInTheDocument();
  });

  it("without the money permission, shows no balance, charges or settings", async () => {
    show(["messages.view"]);
    await screen.findByText("Mary Wanjiru");
    expect(screen.queryByRole("region", { name: "Message balance" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Sent messages", "Not delivered"]);
    expect(screen.queryByRole("button", { name: /again/ })).not.toBeInTheDocument();
    expect(messages.wallet).not.toHaveBeenCalled();
  });

  it("never shows a code", async () => {
    show(ALL, [{ ...MSG, type: "code", text: null, hidden: true, result: "sent", reason: null, canResend: false }]);
    expect(await screen.findByText("Sign-in code (hidden)")).toBeInTheDocument();
  });

  it("sends chosen messages again only after showing the cost", async () => {
    show(ALL, [MSG, { ...MSG, id: "m2", customer: { id: "c2", name: "Kevin Otieno", accountNumber: null }, result: "unsure" }], "/admin/messages?tab=problems");
    vi.mocked(messages.previewResend).mockResolvedValue({ messages: 2, parts: 2, costKes: 1.2, enough: true, mayArriveTwice: 1, refused: [] });
    fireEvent.click(await screen.findByRole("checkbox", { name: /Choose all 2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send 2 again" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(await within(dialog).findByText("KES 1.20")).toBeInTheDocument();
    expect(within(dialog).getByText(/some people can get it twice/)).toBeInTheDocument();
    expect(messages.resend).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(messages.resend).toHaveBeenCalledWith(["m1", "m2"]));
    expect(messages.page).toHaveBeenCalledWith(expect.objectContaining({ result: "problem" }));
  });

  it("does not send when the balance is too low", async () => {
    vi.mocked(messages.previewResend).mockResolvedValue({ messages: 1, parts: 1, costKes: 0.6, enough: false, mayArriveTwice: 0, refused: [] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Send the message to Mary Wanjiru again" }));
    const dialog = await screen.findByRole("alertdialog");
    await within(dialog).findByText(/Top up first/);
    expect(within(dialog).getByRole("button", { name: "Send again" })).toBeDisabled();
  });

  it("lists every charge and top-up with the balance after it", async () => {
    vi.mocked(messages.entries).mockResolvedValue({
      data: [
        { id: "e1", direction: "debit", reason: "broadcast", amountKes: 1.2, balanceAfterKes: 1197.6, parts: 2, note: null, createdAt: "2027-01-01T08:00:00Z" },
        { id: "e2", direction: "credit", reason: "mpesa_topup", amountKes: 1030, balanceAfterKes: 1198.8, parts: 0, note: null, createdAt: "2027-01-01T07:00:00Z" },
      ],
      meta: { page: 1, limit: 25, total: 2, hasMore: false },
    });
    show(ALL, [MSG], "/admin/messages?tab=money");
    expect(await screen.findByText("-KES 1.20")).toBeInTheDocument();
    expect(screen.getByText("+KES 1,030.00")).toBeInTheDocument();
    expect(screen.getByText("Balance KES 1,197.60")).toBeInTheDocument();
  });

  it("opens the top-up with what the amount gives", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Top up" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("KES 1,030.00")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Amount (KES)"), { target: { value: "20" } });
    expect(within(dialog).getByText("The smallest top-up is KES 50.")).toBeInTheDocument();
  });

  it("says what a warning level means and saves both levels, staff and SMS", async () => {
    vi.mocked(messages.saveWarnings).mockResolvedValue(WARNINGS);
    show(["messages.view", "messages.wallet"], [MSG], "/admin/messages?tab=settings");
    const low = await screen.findByLabelText("First warning at (KES)");
    expect(screen.getByText("About 100 messages, around 2 days at your usual use.")).toBeInTheDocument();
    fireEvent.change(low, { target: { value: "120" } });
    expect(screen.getByText("About 200 messages, around 4 days at your usual use.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Sender name")).not.toBeInTheDocument(); // needs the gateway permission
    const button = screen.getByRole("button", { name: "Save warnings" });
    fireEvent.change(screen.getByLabelText("Urgent warning at (KES)"), { target: { value: "120" } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Urgent warning at (KES)"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Jane Accounts/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /send them an SMS/ }));
    fireEvent.click(button);
    await waitFor(() => expect(messages.saveWarnings).toHaveBeenCalledWith({ lowBalanceKes: 120, urgentBalanceKes: 50, staffIds: ["s1"], sms: true }));
  });

  it("leaves the days out when there is too little history", () => {
    expect(levelHint(60, 0.6, null)).toBe("About 100 messages.");
    expect(levelHint(10, 0.6, 30)).toBe("About 16 messages, less than a day at your usual use.");
  });

  it("offers a retry when loading fails, and says when there is nothing to fix", async () => {
    const { unmount } = show(ALL, [], "/admin/messages?tab=problems");
    expect(await screen.findByText("Nothing to fix")).toBeInTheDocument();
    unmount();
    vi.mocked(messages.page).mockReset();
    show();
    vi.mocked(messages.page).mockRejectedValue(new ApiError(500, "INTERNAL", "Server trouble"));
    fireEvent.change(await screen.findByLabelText("Customer or phone"), { target: { value: "Mary" } });
    expect(await screen.findByText("Server trouble")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("money for messages", () => {
  it("matches the server's bonus table", () => {
    expect([500, 1000, 5000, 10_000].map((k) => smsTopUp(k, 0.6).creditKes)).toEqual([500, 1030, 5300, 11_000]);
    expect(smsTopUp(1000, 0.6).messages).toBe(1716);
  });
  it("says what a send costs, or that NetPort charges nothing", () => {
    expect(smsCostText(10, 1, 6, 1198.8)).toBe("10 messages: KES 6.00. You have KES 1,198.80.");
    expect(smsCostText(1, 2, null, null)).toContain("your own SMS gateway");
  });
});
