import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Plan } from "@/lib/types";
import { PackageEditor } from "./PackageEditor";

vi.mock("@/lib/admin-api", () => ({ adminApi: { planAllowlist: vi.fn().mockResolvedValue([]), listCustomers: vi.fn().mockResolvedValue([]) } }));

const renderEditor = (plan: Plan | null, onSave = vi.fn()) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PackageEditor plan={plan} saving={false} onCancel={() => undefined} onSave={onSave} />
    </QueryClientProvider>,
  );
  return onSave;
};

const capped: Plan = {
  id: "p1", ispId: "t", name: "Capped 20", speedMbps: 20, price: 2000, billingCycleDays: 30, description: "", features: [], isActive: true, sortOrder: 0,
  validity: { unit: "days", value: 30 }, dataCapMb: 51_200, fupMbps: 2, visibility: "public", visibleOn: ["portal", "app"],
};

describe("PackageEditor", () => {
  it("creates a package with the defaults and sends validity, not legacy days", async () => {
    const onSave = renderEditor(null);
    fireEvent.change(screen.getByPlaceholderText("Home 10"), { target: { value: "Home 15" } });
    fireEvent.click(screen.getByRole("button", { name: "Create package" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const { payload, allowlist } = onSave.mock.calls[0][0];
    expect(payload).toMatchObject({ name: "Home 15", validity: { unit: "days", value: 30 }, visibility: "public", dataCapMb: null, burst: null });
    expect(payload).not.toHaveProperty("billingCycleDays");
    expect(allowlist).toBeNull();
  });

  it("keeps an existing cap and FUP on edit (GB shown, MB sent)", async () => {
    const onSave = renderEditor(capped);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0].payload).toMatchObject({ dataCapMb: 51_200, fupMbps: 2, visibleOn: ["portal", "app"] });
  });

  it("jumps to the tab with the problem instead of failing silently", async () => {
    const onSave = renderEditor({ ...capped, fupMbps: 25 });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Must be below the normal speed")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Speed & data" }).getAttribute("data-state")).toBe("active");
    expect(onSave).not.toHaveBeenCalled();
  });
});
