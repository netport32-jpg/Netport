import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const perms = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("@/components/admin/useAdminPermissions", () => ({ useAdminPermissions: () => ({ can: (p: string) => perms.list.includes(p) }) }));
vi.mock("@/lib/spreadsheet", async (orig) => ({ ...(await orig<typeof import("@/lib/spreadsheet")>()), readStatement: vi.fn() }));
vi.mock("@/lib/statements-api", () => ({
  statementsApi: { preview: vi.fn(), import: vi.fn(), page: vi.fn(), get: vi.fn(), lines: vi.fn(), differences: vi.fn(), requestUndo: vi.fn(), approveUndo: vi.fn(), rejectUndo: vi.fn() },
  missedPaymentsApi: { list: vi.fn(), set: vi.fn(), check: vi.fn() },
}));
vi.mock("@/lib/admin-api", async (orig) => {
  const page = { data: [], meta: { page: 1, limit: 50, total: 0, hasMore: false } };
  return { ...(await orig<typeof import("@/lib/admin-api")>()), adminApi: { pagePayments: vi.fn(async () => page), pageReversals: vi.fn(async () => page), pageHeldPayments: vi.fn(async () => page), pageSuspensePayments: vi.fn(async () => page), listCustomers: vi.fn(async () => []), approvePayment: vi.fn(), decideHeldPayment: vi.fn() } };
});
import { readStatement, SpreadsheetError } from "@/lib/spreadsheet";
import { missedPaymentsApi, statementsApi, type StatementImportDetail, type StatementPreview, type StatementTotals } from "@/lib/statements-api";
import { ApiError } from "@/lib/api";
import { adminApi, type AdminPayment, type ReversalRequest } from "@/lib/admin-api";
import AdminPaymentsPage from "@/pages/admin/AdminPaymentsPage";
import { MissedPaymentsSettings } from "./MissedPaymentsSettings";

const totals = (t: Partial<StatementTotals>): StatementTotals => ({
  ...Object.fromEntries(["credited", "claim", "recorded", "held", "unmatched", "small", "error"].map((k) => [k, { count: 0, amount: 0 }])) as StatementTotals,
  ...t,
});
const seen: StatementPreview = {
  provider: "mpesa",
  accounts: [{ id: "a1", name: "Main (600100)" }],
  accountId: "a1",
  periodFrom: "2026-12-01T08:00:00Z",
  periodTo: "2026-12-31T08:00:00Z",
  payments: 2,
  ignored: 3,
  totals: totals({ credited: { count: 1, amount: 1500 }, unmatched: { count: 1, amount: 50 }, error: { count: 1, amount: 0 } }),
  errors: [{ line: 9, code: "X", message: "The date on this line cannot be read." }],
  lines: [
    { line: 7, code: "TA1", amount: 1500, paidAt: "2026-12-02T08:00:00Z", accountRef: "NP1", payer: "JANE", outcome: "credited", customer: { id: "c1", name: "Jane Doe", accountNumber: "NP1" } },
    { line: 8, code: "TA2", amount: 50, paidAt: null, accountRef: null, payer: "JOHN", outcome: "unmatched", customer: null },
  ],
  linesLeftOut: 0,
  importedBefore: { id: "i0", at: "2026-12-30T08:00:00Z", by: "Mary", undone: false },
};
const done: StatementImportDetail = {
  id: "i1", provider: "mpesa", account: "Main", fileName: "dec.csv", status: "completed", periodFrom: seen.periodFrom, periodTo: seen.periodTo, importedBy: "Mary",
  createdAt: "2026-12-31T08:00:00Z", payments: 3, ignored: 3, totals: seen.totals, undoable: 2, undo: null, errors: seen.errors,
};
const ALL = ["payments.import", "payments.refund", "payments.approve"];

const show = (ui: React.ReactElement, at = "/admin/payments") =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[at]}>{ui}</MemoryRouter></QueryClientProvider>);
const choose = () => fireEvent.change(screen.getByLabelText("Statement file"), { target: { files: [new File(["x"], "dec.csv")] } });

beforeEach(() => {
  vi.clearAllMocks();
  perms.list = ALL;
  vi.mocked(statementsApi.page).mockResolvedValue({ data: [done], meta: { page: 1, limit: 20, total: 1, hasMore: false } });
  vi.mocked(statementsApi.get).mockResolvedValue(done);
});

describe("Importing a statement", () => {
  it("reads the file, shows what would happen, and imports it once with the same key", async () => {
    vi.mocked(readStatement).mockResolvedValue("csv text");
    vi.mocked(statementsApi.preview).mockResolvedValue(seen);
    vi.mocked(statementsApi.import).mockResolvedValue(done);
    show(<AdminPaymentsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Import statement/ }));
    choose();
    expect(await screen.findAllByText("Will be added to a customer")).toHaveLength(2); // the total and the line
    expect(statementsApi.preview).toHaveBeenCalledWith({ csv: "csv text", provider: "mpesa", accountId: undefined });
    expect(statementsApi.import).not.toHaveBeenCalled();
    expect(screen.getByText(/Mary already imported this file/)).toBeInTheDocument();
    expect(screen.getByText(/3 other lines left out/)).toBeInTheDocument();
    expect(screen.getByText(/Line 9:/)).toBeInTheDocument();
    expect(screen.getByText("Jane Doe · NP1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Import 2 payments" }));
    expect(await screen.findByText("Statement imported.")).toBeInTheDocument();
    expect(statementsApi.import).toHaveBeenCalledTimes(1);
    expect(statementsApi.import).toHaveBeenCalledWith(expect.objectContaining({ csv: "csv text", fileName: "dec.csv", accountId: "a1", requestKey: expect.any(String) }));
  });

  it("says what is wrong with a file, and takes pasted text too", async () => {
    vi.mocked(readStatement).mockRejectedValue(new SpreadsheetError("This is a PDF."));
    vi.mocked(statementsApi.preview).mockResolvedValue(seen);
    show(<AdminPaymentsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Import statement/ }));
    choose();
    expect(await screen.findByRole("alert")).toHaveTextContent("This is a PDF.");
    fireEvent.click(screen.getByRole("button", { name: "Paste it instead" }));
    fireEvent.change(screen.getByLabelText(/Paste the statement/), { target: { value: "Receipt No.,Paid In" } });
    fireEvent.click(screen.getByRole("button", { name: "Check it" }));
    expect(await screen.findByText("Pasted statement")).toBeInTheDocument();
  });

  it("is hidden without the permission, and the page uses plain words", () => {
    perms.list = ["payments.approve", "payments.refund"];
    show(<AdminPaymentsPage />);
    expect(screen.queryByRole("button", { name: /Import statement/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Statements" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Unmatched payments" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Refunds to approve" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/suspense|maker-checker|upsert|ledger/i);
    expect(statementsApi.page).not.toHaveBeenCalled();
  });
});

it("keeps an approved refund on the page until it is marked complete", async () => {
  const meta = { page: 1, limit: 50, total: 1, hasMore: false };
  const refund = { id: "r1", paymentId: "p1234567", amount: 100, reason: "Paid twice", status: "approved", createdAt: "2026-12-31T08:00:00Z" } as unknown as ReversalRequest;
  vi.mocked(adminApi.pageReversals).mockImplementation(async (q) => ({ data: q?.status === "approved" ? [refund] : [], meta }));
  show(<AdminPaymentsPage />, "/admin/payments?tab=refunds");
  expect(await screen.findByRole("button", { name: "Mark complete" })).toBeInTheDocument();
});

describe("Possible repeats", () => {
  const stray = { id: "u1", customerId: null, amount: 700, amountReceived: 700, providerRef: "TX1", payerName: "JANE", phone: null, createdAt: "2026-12-31T08:00:00Z", status: "pending_approval", method: "c2b", provider: "mpesa" } as unknown as AdminPayment;
  const meta = { page: 1, limit: 100, total: 1, hasMore: false };
  const ask = (id: string) => new ApiError(409, "POSSIBLE_REPEAT", `Already got KES 700 (${id}).`, { details: { payment: { id } } });
  const allocate = async () => {
    vi.mocked(adminApi.pageSuspensePayments).mockResolvedValue({ data: [stray], meta });
    vi.mocked(adminApi.listCustomers).mockResolvedValue([{ id: "c1", fullName: "Jane Doe", accountNumber: "NP1" }] as never);
    show(<AdminPaymentsPage />, "/admin/payments?tab=unmatched");
    fireEvent.click(await screen.findByRole("button", { name: "Choose customer" }));
    fireEvent.click(await screen.findByRole("button", { name: /Jane Doe/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add to this customer" }));
  };

  it("asks before it adds money twice, and sends the answer", async () => {
    vi.mocked(adminApi.approvePayment).mockRejectedValueOnce(ask("p1")).mockResolvedValueOnce({ ...stray, status: "duplicate" } as never);
    await allocate();
    expect(await screen.findByText("Already got KES 700 (p1).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "It is the same payment" }));
    await waitFor(() => expect(adminApi.approvePayment).toHaveBeenLastCalledWith("u1", { customerId: "c1", sameAs: "p1" }));
    await waitFor(() => expect(screen.queryByText("Is this money already counted?")).toBeNull());
  });

  it("asks again about a second equal payment and remembers the first answer", async () => {
    vi.mocked(adminApi.approvePayment).mockRejectedValueOnce(ask("p1")).mockRejectedValueOnce(ask("p2")).mockResolvedValueOnce({ ...stray, status: "success" } as never);
    await allocate();
    fireEvent.click(await screen.findByRole("button", { name: "It is a separate payment" }));
    expect(await screen.findByText("Already got KES 700 (p2).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "It is a separate payment" }));
    await waitFor(() => expect(adminApi.approvePayment).toHaveBeenLastCalledWith("u1", { customerId: "c1", separateFrom: ["p1", "p2"] }));
  });
});

describe("Past imports", () => {
  const open = async () => {
    show(<AdminPaymentsPage />, "/admin/payments?tab=statements");
    fireEvent.click(await screen.findByRole("button", { name: /dec\.csv/ }));
    return within(await screen.findByRole("dialog"));
  };

  it("asks for an undo with a reason", async () => {
    vi.mocked(statementsApi.requestUndo).mockResolvedValue({ ...done, undo: { status: "requested", reason: "Wrong file", requestedBy: "Mary", requestedAt: null, decidedBy: null, undoneAt: null, reversed: 0, withdrawn: 0, kept: 0 } });
    const d = await open();
    fireEvent.click(await d.findByRole("button", { name: "Undo this import" }));
    expect(d.getByRole("button", { name: "Ask to undo" })).toBeDisabled();
    fireEvent.change(d.getByLabelText("Why?"), { target: { value: "Wrong file" } });
    fireEvent.click(d.getByRole("button", { name: "Ask to undo" }));
    await waitFor(() => expect(statementsApi.requestUndo).toHaveBeenCalledWith("i1", "Wrong file"));
  });

  it("offers no undo to someone who may not refund", async () => {
    perms.list = ["payments.import"];
    const d = await open();
    expect(await d.findByText("Added to a customer")).toBeInTheDocument();
    expect(d.queryByRole("button", { name: "Undo this import" })).toBeNull();
  });

  it("shows differences and can be tried again after an error", async () => {
    vi.mocked(statementsApi.differences).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
      periodFrom: seen.periodFrom, periodTo: seen.periodTo, accountKnown: true,
      notInStatement: { total: 1, rows: [{ paymentId: "p1", code: null, amount: 700, paidAt: null, customer: { id: "c1", name: "Jane Doe", accountNumber: "NP1" } }] },
      notInNetport: { total: 0, rows: [] }, differentAmount: { total: 0, rows: [] },
      days: [{ day: "2026-12-02", statement: 100, credited: 99.5, waiting: 0, difference: -0.5 }],
    });
    const d = await open();
    const tab = await d.findByRole("tab", { name: "Differences" });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(await d.findByRole("button", { name: "Try again" }));
    expect(await d.findByText("In NetPort, not in the statement (1)")).toBeInTheDocument();
    expect(d.getByText("KES -0.50")).toBeInTheDocument();
  });
});

describe("Find missed payments", () => {
  const off = { accountId: "a1", accountName: "Main", number: "600100", enabled: false, nominatedNumber: null, lastCheckedAt: null, lastError: null, lastRecoveredAt: null, recoveredCount: 0, gapFrom: null, gapTo: null };
  it("asks for the phone number before it switches on, and says that Safaricom must approve", async () => {
    vi.mocked(missedPaymentsApi.list).mockResolvedValue([off]);
    vi.mocked(missedPaymentsApi.set).mockResolvedValue({ ...off, enabled: true });
    show(<MissedPaymentsSettings />);
    expect(await screen.findByText("This needs Safaricom's approval.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch"));
    expect(missedPaymentsApi.set).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Phone number Safaricom has/), { target: { value: "0712000111" } });
    vi.mocked(missedPaymentsApi.list).mockResolvedValue([{ ...off, enabled: true }]);
    fireEvent.click(screen.getByRole("button", { name: "Switch on" }));
    await waitFor(() => expect(missedPaymentsApi.set).toHaveBeenCalledWith("a1", { enabled: true, nominatedNumber: "0712000111" }));
    expect(await screen.findByRole("button", { name: "Check now" })).toBeInTheDocument();
  });
  it("shows the last error and a time that needs a statement", async () => {
    vi.mocked(missedPaymentsApi.list).mockResolvedValue([{ ...off, enabled: true, lastCheckedAt: "2026-12-31T08:00:00Z", lastError: "M-Pesa could not be reached.", gapFrom: "2026-12-20T08:00:00Z", gapTo: "2026-12-22T08:00:00Z" }]);
    show(<MissedPaymentsSettings />);
    expect(await screen.findByText("M-Pesa could not be reached.")).toBeInTheDocument();
    expect(screen.getByText(/Import a statement that covers/)).toBeInTheDocument();
  });
});
