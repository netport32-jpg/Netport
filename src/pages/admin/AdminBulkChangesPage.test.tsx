import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { BulkChange, BulkPreview } from "@/lib/bulk-api";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/bulk-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/bulk-api")>()),
  bulkApi: { preview: vi.fn(), create: vi.fn(), list: vi.fn(), get: vi.fn(), act: vi.fn(), areas: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/lib/admin-api", async (orig) => ({ ...(await orig<typeof import("@/lib/admin-api")>()), adminApi: { listPlans: vi.fn().mockResolvedValue([]) } }));

import { ApiError } from "@/lib/api";
import { bulkApi } from "@/lib/bulk-api";
import { useAuth } from "@/stores/auth";
import AdminBulkChangesPage from "./AdminBulkChangesPage";

const ROWS: BulkPreview["rows"] = [
  { customerId: "c1", fullName: "Mary Wanjiru", accountNumber: "A-1", before: { area: "Kasarani" }, after: { area: "Ruiru" }, moneyKes: 0, skip: null },
  { customerId: "c2", fullName: "Peter Otieno", accountNumber: "A-2", before: { area: "Ruiru" }, after: null, moneyKes: 0, skip: "Already in this area" },
];
const PREVIEW: BulkPreview = { fingerprint: "f1", change: 1, skip: 1, moneyKes: 0, needsApproval: false, aloneUpTo: 50, sms: null, rows: ROWS };
const CHANGE = {
  id: "b1", ref: "BULK-1", action: "area", params: { action: "area", area: "Ruiru" }, reason: "New mast", status: "done", changeCount: 1, moneyKes: 0,
  createdById: "s1", createdBy: "Asha", createdAt: new Date().toISOString(), decidedBy: null, decisionNote: null, undoUntil: null,
  counts: { pending: 0, done: 1, skipped: 1, failed: 0, undone: 0, kept: 0 },
  items: [{ customerId: "c1", fullName: "Mary Wanjiru", accountNumber: "A-1", before: { area: "Kasarani" }, after: { area: "Ruiru" }, moneyKes: 0, status: "done", note: null }],
} as unknown as Awaited<ReturnType<typeof bulkApi.get>>;

function show(url: string | { pathname: string; state: unknown }, permissions: PermissionCode[] = ["customers.view", "customers.edit", "customers.bulk", "customers.suspend"]) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "Asha" }, permissions, staffRoles: [] } as unknown as Session });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/admin/customers/changes" element={<AdminBulkChangesPage />} />
          <Route path="/admin/customers/changes/:id" element={<AdminBulkChangesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const choose = async (label: string, option: string) => {
  fireEvent.keyDown(screen.getByLabelText(label), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
};

// jsdom has no layout; the select list scrolls to its first choice.
Element.prototype.scrollIntoView = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(bulkApi.preview).mockResolvedValue(PREVIEW);
  vi.mocked(bulkApi.create).mockResolvedValue(CHANGE as unknown as Awaited<ReturnType<typeof bulkApi.create>>);
  vi.mocked(bulkApi.get).mockResolvedValue(CHANGE);
});

const toPreview = async () => {
  show({ pathname: "/admin/customers/changes/new", state: { ids: ["c1", "c2"] } });
  expect(screen.getByText("2 customers you ticked")).toBeInTheDocument();
  await choose("What should happen", "Change the area");
  fireEvent.change(screen.getByLabelText("New area"), { target: { value: "Ruiru" } });
  fireEvent.click(screen.getByRole("button", { name: "See what will change" }));
  await screen.findByText("Already in this area");
};

it("shows old and new and who is left out, and sends nothing before a reason and Confirm", async () => {
  await toPreview();
  expect(screen.getByText("Nothing has changed yet. Check the list, then confirm.")).toBeInTheDocument();
  expect(screen.getByText("Kasarani")).toBeInTheDocument();
  const confirm = screen.getByRole("button", { name: "Confirm for 1 customer" });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Why are you doing this?"), { target: { value: "New mast" } });
  expect(bulkApi.create).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(bulkApi.create).toHaveBeenCalledWith(expect.objectContaining({ who: { ids: ["c1", "c2"] }, fingerprint: "f1", reason: "New mast" })));
  expect(await screen.findByText("1 changed, 1 left out.")).toBeInTheDocument();
});

it("a list that changed meanwhile is shown again, with a new key", async () => {
  vi.mocked(bulkApi.create).mockRejectedValueOnce(new ApiError(409, "BULK_PREVIEW_OLD", "Somebody changed"));
  await toPreview();
  fireEvent.change(screen.getByLabelText("Why are you doing this?"), { target: { value: "New mast" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm for 1 customer" }));
  await waitFor(() => expect(bulkApi.preview).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "Confirm for 1 customer" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Confirm for 1 customer" }));
  await waitFor(() => expect(bulkApi.create).toHaveBeenCalledTimes(2));
  const [a, b] = vi.mocked(bulkApi.create).mock.calls.map(([x]) => x.requestKey);
  expect(a).not.toBe(b);
});

it("needs a filter or ticked people, and offers only what the role may do", async () => {
  show("/admin/customers/changes/new", ["customers.view", "customers.bulk", "customers.suspend"]);
  expect(screen.getByText("Choose at least one filter first.")).toBeInTheDocument();
  fireEvent.keyDown(screen.getByLabelText("What should happen"), { key: "ArrowDown" });
  expect(await screen.findByRole("option", { name: "Suspend" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Change the package" })).toBeNull();
});

it("a change that waits says so, and the one who asked can withdraw it", async () => {
  vi.mocked(bulkApi.get).mockResolvedValue({ ...CHANGE, status: "requested", moneyKes: 900, counts: { ...CHANGE.counts, pending: 1, done: 0 } } as BulkChange as typeof CHANGE);
  vi.mocked(bulkApi.act).mockImplementation(async () => {
    const next = { ...CHANGE, status: "cancelled" } as typeof CHANGE;
    vi.mocked(bulkApi.get).mockResolvedValue(next);
    return next;
  });
  show("/admin/customers/changes/b1");
  expect(await screen.findByText("Waiting for approval")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
  await waitFor(() => expect(bulkApi.act).toHaveBeenCalledWith("b1", "cancel"));
  expect(await screen.findByText("Withdrawn")).toBeInTheDocument();
});
