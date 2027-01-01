import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { Plan } from "@/lib/types";

const features = { speedTestUrl: null as string | null };
const flags = { routerSelfService: true };
vi.mock("@/hooks/use-branding", () => ({
  useBranding: () => ({ branding: { appName: "Kilima", supportPhone: "0700 111 222" }, tenant: null, isLoading: false, flag: (k: string) => (flags as Record<string, boolean>)[k] ?? false, features }),
}));
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  getMyPlanChangeQuote: vi.fn(),
  getPaymentInstructions: vi.fn(),
  getMyRouter: vi.fn(),
}));
vi.mock("./ConnectionCheckCard", () => ({ ConnectionCheckCard: () => null }));

import * as api from "@/lib/api";
import RouterPage from "@/pages/app/RouterPage";
import { WhatCustomersSee } from "@/components/settings/PaymentMethodsSections";
import { PaymentSheet } from "./PaymentSheet";

const PLAN = { id: "p1", name: "Home 10", price: 1000, speedMbps: 10, billingCycleDays: 30, validity: { unit: "days", value: 30 } } as unknown as Plan;
const show = (ui: ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  features.speedTestUrl = "https://speed.example.test/";
  flags.routerSelfService = true;
  vi.mocked(api.getMyPlanChangeQuote).mockResolvedValue({ mode: "renewal", amount: 1000, toPay: 1000, toPayOutside: 1000, discount: 0 } as never);
});

it.each([
  ["Wi-Fi self-service is off", false, null],
  ["no router is linked", true, null],
  ["the router cannot be loaded", true, new Error("down")],
])("My router shows the speed test when %s", async (_state, selfService, error) => {
  flags.routerSelfService = selfService;
  vi.stubGlobal("fetch", async () => (error ? Promise.reject(error) : new Response("null", { status: 200 })));
  if (error) vi.mocked(api.getMyRouter).mockRejectedValue(error);
  else vi.mocked(api.getMyRouter).mockResolvedValue({ router: null, recentCommands: [] } as never);
  show(<RouterPage />);
  expect(await screen.findByRole("link", { name: /Test my speed/ })).toHaveAttribute("href", "https://speed.example.test/");
  vi.unstubAllGlobals();
});

it("the pay screen lists every method, with M-Pesa prompts beside a Paybill without them", async () => {
  vi.mocked(api.getPaymentInstructions).mockResolvedValue({
    accountNumber: "KN1", creditBalance: 0, leftToPay: null, banks: [], otherMethods: [],
    mpesa: { type: "paybill", paybill: "123456", collectionMode: "instructions_only", stkEnabled: true },
    gateways: [{ provider: "stripe", name: "Stripe", label: "Card", pays: "Card", currency: "KES", kesPerUsd: null }],
  } as never);
  show(<PaymentSheet plan={PLAN} onClose={() => undefined} />);
  expect(await screen.findByRole("button", { name: /M-Pesa prompt/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /M-Pesa Paybill/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Card/ })).toBeInTheDocument();
  expect(screen.queryByText(/can't take payments/)).toBeNull();
});

it("the pay screen gives the ISP's number when there is nothing to pay with", async () => {
  vi.mocked(api.getPaymentInstructions).mockResolvedValue({ accountNumber: "KN1", creditBalance: 0, leftToPay: null, mpesa: null, banks: [], gateways: [], otherMethods: [] } as never);
  show(<PaymentSheet plan={PLAN} onClose={() => undefined} />);
  expect(await screen.findByText(/Kilima can't take payments here right now/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "0700 111 222" })).toHaveAttribute("href", "tel:0700111222");
});

it("Settings says what shows, and why the rest does not", async () => {
  const methods = [
    { name: "M-Pesa Paybill 123456", detail: "Main", state: "shown", reason: null },
    { name: "Stripe: Card", detail: "Stripe", state: "hidden", reason: "Not connected" },
  ];
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ methods }), { status: 200 }));
  show(<WhatCustomersSee />);
  expect(await screen.findByText(/M-Pesa Paybill 123456/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByText("Not connected")).toBeInTheDocument());
  vi.unstubAllGlobals();
});
