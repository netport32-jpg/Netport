import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RoutingTable } from "@/lib/payment-routing-api";

vi.mock("@/lib/payment-routing-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/payment-routing-api")>()),
  paymentRoutingApi: { table: vi.fn(), set: vi.fn(), collections: vi.fn() },
}));
import { paymentRoutingApi } from "@/lib/payment-routing-api";
import { PaymentRoutingPanel } from "./PaymentRoutingPanel";

const acc = (id: string, displayName: string, extra: Partial<RoutingTable["accounts"][number]> = {}) => ({
  id, displayName, type: "paybill" as const, shortcode: id.replace(/\D/g, "") || "600000", tillNumber: null, isDefault: false, isActive: true, ...extra,
});

function renderPanel(table: RoutingTable) {
  vi.mocked(paymentRoutingApi.table).mockResolvedValue(table);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}><PaymentRoutingPanel /></QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("PaymentRoutingPanel", () => {
  it("shows what each router inherits: its site's account, or the default when the site's account is off", async () => {
    renderPanel({
      accounts: [acc("a600111", "Main paybill", { isDefault: true }), acc("a600222", "Tower partner"), acc("a600333", "Old till", { isActive: false })],
      sites: [
        { id: "s1", name: "Roysambu", collectionAccountId: "a600222" },
        { id: "s2", name: "Kasarani", collectionAccountId: "a600333" },
      ],
      routers: [
        { id: "r1", name: "Roysambu core", siteId: "s1", collectionAccountId: null },
        { id: "r2", name: "Kasarani core", siteId: "s2", collectionAccountId: null },
      ],
      customerOverrides: 2,
    });
    expect(await screen.findByText("Inherit: Site Roysambu (Tower partner)")).toBeInTheDocument();
    expect(screen.getAllByText("Inherit: Default (Main paybill)").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/switched off, so the next rule applies/)).toBeInTheDocument();
    expect(screen.getByText(/2 customers have a personal override/)).toBeInTheDocument();
  });

  it("asks for an account first when the ISP has none", async () => {
    renderPanel({ accounts: [], sites: [], routers: [], customerOverrides: 0 });
    expect(await screen.findByText("Add a Paybill or Till first")).toBeInTheDocument();
  });
});
