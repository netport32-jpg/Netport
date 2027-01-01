import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/infra-api", async (orig) => {
  const m = await orig<typeof import("@/lib/infra-api")>();
  return { ...m, infraApi: { ...m.infraApi, collections: vi.fn(), closeCollection: vi.fn(), bookCollection: vi.fn(), collectionHistory: vi.fn() } };
});
import { infraApi, type EquipmentCollection } from "@/lib/infra-api";
import { useAuth } from "@/stores/auth";
import { CollectionsSection } from "./CollectionsSection";

const line: EquipmentCollection = {
  id: "l1", status: "waiting", kind: "onu", model: "HG8145", serial: "SN9", leftReason: "cancelled", leftAt: "2026-12-01T09:00:00Z", daysWaiting: 31, resolvedAt: null,
  customer: { id: "c1", name: "Asha", accountNumber: "A1", deleted: false, phone: null, address: null }, job: null,
};
function show(permissions: PermissionCode[], rows = [line]) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "S" }, permissions, staffRoles: [] } as unknown as Session });
  vi.mocked(infraApi.collections).mockResolvedValue({ data: rows, meta: { total: rows.length, page: 1, limit: 50 } } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><CollectionsSection /></MemoryRouter></QueryClientProvider>);
}

describe("Equipment to collect", () => {
  beforeEach(() => vi.clearAllMocks());

  it("needs a reason before something is lost", async () => {
    vi.mocked(infraApi.closeCollection).mockResolvedValue({});
    show(["equipment.view", "equipment.manage"]);
    expect(await screen.findByText("31 days")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Lost" }));
    const save = screen.getByRole("button", { name: "Mark as lost" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Moved away" } });
    fireEvent.click(save);
    await waitFor(() => expect(infraApi.closeCollection).toHaveBeenCalledWith("l1", { outcome: "lost", note: "Moved away" }));
  });

  it("says whether a collected item works", async () => {
    vi.mocked(infraApi.closeCollection).mockResolvedValue({});
    show(["equipment.view", "equipment.manage"]);
    fireEvent.click(await screen.findByRole("button", { name: "Collected" }));
    fireEvent.click(screen.getByRole("button", { name: "Faulty" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as collected" }));
    await waitFor(() => expect(infraApi.closeCollection).toHaveBeenCalledWith("l1", { outcome: "collected", condition: "faulty", note: null }));
  });

  it("shows only the actions this person may do", async () => {
    show(["equipment.view"]);
    await screen.findByText("HG8145");
    expect(screen.queryByRole("button", { name: "Collected" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Book a visit" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Asha" })).toBeNull();
    expect(screen.getByRole("button", { name: "History" })).toBeInTheDocument();
  });

  it("does not offer a second visit while one is open", async () => {
    show(["equipment.manage", "jobs.manage"], [{ ...line, job: { id: "j1", ref: "JOB-7", status: "open", open: true, technician: null, scheduledStart: null, scheduledEnd: null } }]);
    expect(await screen.findByRole("link", { name: "JOB-7" })).toHaveAttribute("href", "/admin/jobs/j1");
    expect(screen.queryByRole("button", { name: "Book a visit" })).toBeNull();
  });
});
