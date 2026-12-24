import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { platformApi } from "@/lib/platform-api";
import type { Tenant } from "@/lib/platform-types";
import PlatformTenantsPage from "./PlatformTenantsPage";

const isp = (over: Partial<Tenant>) =>
  ({ id: "1", slug: "acme", name: "Acme Net", ownerName: "A", ownerEmail: "a@x.test", country: "KE", status: "active", planTier: "starter", customerCount: 3, mrrKes: 0, nextInvoiceAt: "2027-01-15T00:00:00Z", createdAt: "2026-01-01T00:00:00Z", ...over }) as Tenant;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Tenants page", () => {
  it("shows deleted ISPs with their erase date and restores one", async () => {
    // Radix menus need these in jsdom.
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => undefined;
    const gone = isp({ id: "2", slug: "gone", name: "Gone Net", status: "cancelled", deletedAt: "2026-12-24T00:00:00Z", scheduledPurgeAt: "2027-01-23T09:00:00Z" });
    vi.spyOn(platformApi, "listTenants").mockImplementation(async (q) => (q?.includeDeleted ? [isp({}), gone] : [isp({})]));
    vi.spyOn(platformApi, "listPlans").mockResolvedValue([]);
    vi.spyOn(platformApi, "metrics").mockRejectedValue(new Error("not needed"));
    const restore = vi.spyOn(platformApi, "restoreTenant").mockResolvedValue(isp({ id: "2", name: "Gone Net" }));

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><PlatformTenantsPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("Acme Net");
    expect(screen.queryByText("Gone Net")).toBeNull();

    fireEvent.keyDown(screen.getAllByRole("combobox")[0], { key: "Enter" });
    fireEvent.keyDown(await screen.findByRole("option", { name: "Deleted" }), { key: "Enter" });
    await screen.findByText("Gone Net");
    expect(screen.queryByText("Acme Net")).toBeNull();
    expect(screen.getByText(/Erased on .*2027/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("Restore Gone Net?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("2"));
  });
});
