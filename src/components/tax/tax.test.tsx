import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaxOverview, TaxSellerApi } from "@/lib/tax-api";

const perms = { list: [] as string[] };
vi.mock("@/components/admin/useAdminPermissions", () => ({ useAdminPermissions: () => ({ can: (c: string) => perms.list.includes(c) }) }));
const mine = vi.fn();
vi.mock("@/lib/tax-api", async (real) => {
  const m = await real<typeof import("@/lib/tax-api")>();
  return { ...m, customerTax: { ...m.customerTax, mine: () => mine() } };
});
import AdminTaxPage from "@/pages/admin/AdminTaxPage";
import { MyKraPin, MyTaxInvoices } from "./CustomerTaxCards";
import { TaxConsole } from "./TaxConsole";

const show = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
const overview = (p: Partial<TaxOverview> = {}): TaxOverview => ({
  mode: "off", startDate: null,
  details: { kraPin: null, registeredName: null, address: null, branch: null, vatRegistered: null, chargesExcise: null, exciseCleared: false, hotspotSales: null },
  steps: {}, connection: { provider: "DigiTax", environment: null, keyEnding: null, connectedAt: null, businessName: null, problem: null },
  checklist: (["details", "excise", "codes", "accountant", "agreement", "kra_signup", "connected", "test", "live"] as const).map((key) => ({ key, done: false })),
  canStart: { automatic: false, by_hand: false }, counts: { toFix: 0, waiting: 0, accepted: 0, byHand: 0 }, holdUp: null, everReal: false, ...p,
});
const client = (o: TaxOverview, over: Partial<TaxSellerApi> = {}) => ({ base: "/tax", overview: vi.fn(async () => o), lines: vi.fn(async () => []), days: vi.fn(async () => []), documents: vi.fn(async () => ({ data: [], meta: { page: 1, limit: 25, total: 0, hasMore: false } })), saveDetails: vi.fn(async () => o), setMode: vi.fn(async () => o), ...over }) as unknown as TaxSellerApi;

describe("tax invoices on screen", () => {
  beforeEach(() => { perms.list = []; mine.mockReset(); });

  it("is a page that does not exist without the permission, and does not say why", () => {
    show(<AdminTaxPage />);
    expect(screen.getByText("404")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/tax|eTIMS|permission/i);
  });

  it("a customer sees nothing until their provider issues tax invoices", async () => {
    mine.mockResolvedValue({ available: false, kraPin: null, invoices: [] });
    const { container } = show(<><MyKraPin /><MyTaxInvoices /></>);
    await waitFor(() => expect(mine).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("opens the first step that is not done and cannot be switched on before", async () => {
    show(<TaxConsole client={client(overview())} canManage />);
    expect(await screen.findByLabelText("KRA PIN")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch on" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Do it by hand" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("KRA PIN"), { target: { value: "12345" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("asks before real invoices start", async () => {
    const o = overview({ canStart: { automatic: true, by_hand: true } });
    const c = client(o);
    show(<TaxConsole client={c} canManage />);
    fireEvent.click(await screen.findByRole("button", { name: "Switch on" }));
    expect(screen.getByText("Send real invoices to KRA?")).toBeInTheDocument();
    expect(c.setMode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(c.setMode).toHaveBeenCalledWith("automatic", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)));
  });

  it("somebody who may only look gets no buttons that change anything", async () => {
    show(<TaxConsole client={client(overview({ mode: "automatic", startDate: "2027-01-01", holdUp: "first_check" }))} canManage={false} />);
    expect(await screen.findByText(/NetPort checks your very first real invoice/)).toBeInTheDocument();
    for (const name of [/Switch off/, /by hand/, /^Save/, /^Connect$/]) expect(screen.queryByRole("button", { name })).toBeNull();
  });
});
