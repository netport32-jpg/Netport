import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { platformApi } from "@/lib/platform-api";
import type { Tenant } from "@/lib/platform-types";
import { TenantDetailPanel } from "./TenantDetailPanel";

const isp = (over: Partial<Tenant>) =>
  ({ id: "2", slug: "two", name: "Two Net", ownerName: "A", ownerEmail: "a@x.test", ownerPhone: "254700000000", country: "KE", status: "trial", planTier: "starter", deployment: "shared", billingModel: "flat_monthly", billingRateKes: 0, billingPercentBps: 0, customerCount: 0, mrrKes: 0, nextInvoiceAt: "2027-01-15T00:00:00Z", createdAt: "2026-12-31T00:00:00Z", emailVerified: false, ...over }) as Tenant;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(t: Tenant) {
  vi.spyOn(platformApi, "getTenant").mockResolvedValue(t);
  vi.spyOn(platformApi, "listTenantUsers").mockResolvedValue([]);
  vi.spyOn(platformApi, "listInvoices").mockResolvedValue([]);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><TenantDetailPanel tenantId="2" onSuspend={() => undefined} onReactivate={() => undefined} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

it("lets NetPort allow a second ISP for the same email", async () => {
  const allow = vi.spyOn(platformApi, "allowSecondIsp").mockResolvedValue(isp({}));
  show(isp({ secondIspWaiting: true, sameOwner: [{ id: "1", name: "One Net", by: "email" }] }));
  expect((await screen.findByRole("link", { name: "One Net" })).getAttribute("href")).toBe("/platform/tenants/1");
  fireEvent.click(screen.getByRole("button", { name: "Allow second ISP" }));
  await waitFor(() => expect(allow).toHaveBeenCalledWith("2"));
});

it("only mentions a shared phone, with nothing to allow", async () => {
  show(isp({ sameOwner: [{ id: "1", name: "One Net", by: "phone" }] }));
  await screen.findByRole("link", { name: "One Net" });
  expect(screen.queryByRole("button", { name: "Allow second ISP" })).toBeNull();
});
