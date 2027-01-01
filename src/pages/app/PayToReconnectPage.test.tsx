import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { Suspense } from "react";
import type { Session } from "@/lib/types";

vi.mock("@/components/customer/PaymentSheet", () => ({
  PaymentSheet: ({ plan, onClose }: { plan: { name: string } | null; onClose: () => void }) => (plan ? <button onClick={onClose}>sheet: {plan.name}</button> : null),
}));
vi.mock("@/hooks/use-branding", () => ({
  useBranding: () => ({ branding: { appName: "Kilimani Net", supportPhone: "0722 000 000", whatsappNumber: "0722000000" }, tenant: null, flag: () => true }),
}));
import { CustomerLayout } from "@/components/customer/CustomerLayout";
import { useAuth } from "@/stores/auth";

const session = { role: "subscriber", accessToken: "t", expiresAt: new Date(Date.now() + 900_000).toISOString(), tenant: { id: "i", slug: "kil", name: "Kil" }, permissions: [], staffRoles: [], payOnly: true, user: { id: "c1", fullName: "Asha", accountNumber: "KN-1" } } as unknown as Session;
const home = { id: "p1", name: "Home 10", price: 1500 };
const left = { amount: 1000, price: 1500, credit: 500, planId: "p1", planName: "Home 10", dueNow: true };
let answers: Record<string, unknown>;
let asked: string[];

const open = (path = "/app") =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/app" element={<CustomerLayout />}>
              <Route index element={<p>the whole app</p>} />
              <Route path="usage" element={<p>usage page</p>} />
              <Route path="support" element={<p>support page</p>} />
            </Route>
          </Routes>
        </Suspense>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("the page to pay", () => {
  beforeEach(() => {
    asked = [];
    answers = { "/me/subscription": { subscription: { plan: home, leftToPay: left } }, "/me/payment-instructions": { leftToPay: left }, "/plans": { data: [home] }, "/auth/me": { payOnly: true } };
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(url).pathname;
      asked.push(path);
      const body = answers[path];
      return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response(JSON.stringify({ statusCode: 500, error: "INTERNAL", message: "Down" }), { status: 500 });
    });
    useAuth.setState({ status: "authenticated", session });
  });

  it("shows why, how much, one button to pay and how to ask, and no other menu", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "Your internet is off" })).toBeInTheDocument();
    expect(await screen.findByText(/1,000/)).toBeInTheDocument();
    expect(screen.getByText(/You already paid KES 500/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Message us" })).toHaveAttribute("href", "/app/support");
    expect(screen.getByRole("link", { name: /Call 0722/ })).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pay now" }));
    expect(screen.getByText("sheet: Home 10")).toBeInTheDocument();
    // Asks for nothing the server would refuse.
    expect(new Set(asked)).toEqual(new Set(["/me/subscription", "/me/payment-instructions", "/plans", "/auth/me"]));
  });

  it("any other page shows the same, support opens with a way back", async () => {
    const first = open("/app/usage");
    expect(await screen.findByRole("heading", { name: "Your internet is off" })).toBeInTheDocument();
    expect(screen.queryByText("usage page")).not.toBeInTheDocument();
    first.unmount();
    open("/app/support");
    expect(await screen.findByText("support page")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Back to payment" }));
    expect(await screen.findByRole("heading", { name: "Your internet is off" })).toBeInTheDocument();
  });

  it("the whole app comes back by itself after paying, once the receipt is closed", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Pay now" }));
    answers["/auth/me"] = { payOnly: false };
    answers["/auth/refresh"] = { ...session, accessToken: "t2", payOnly: false };
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(screen.queryByText("the whole app")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("sheet: Home 10"));
    expect(await screen.findByText("the whole app")).toBeInTheDocument();
  });

  it("an older bill alone: says which amount to type", async () => {
    const debt = { ...left, amount: 700, credit: 0, planId: null, planName: null };
    answers["/me/payment-instructions"] = { leftToPay: debt };
    open();
    expect(await screen.findByText(/type 700 as the amount/)).toBeInTheDocument();
  });

  it("a bill without a package: says where to pay", async () => {
    answers["/me/subscription"] = { subscription: null };
    answers["/me/payment-instructions"] = { accountNumber: "KN-1", leftToPay: { ...left, planId: null, planName: null }, mpesa: { paybill: "123456", accountReference: null } };
    open();
    expect(await screen.findByText("Pay to M-Pesa Paybill 123456, account KN-1.")).toBeInTheDocument();
  });

  it("nothing left to pay, and no answer from the server", async () => {
    answers["/me/payment-instructions"] = { leftToPay: { ...left, amount: 0 } };
    const first = open();
    expect(await screen.findByText(/Nothing is left to pay/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pay now" })).not.toBeInTheDocument();
    first.unmount();
    delete answers["/me/payment-instructions"];
    open();
    answers["/me/payment-instructions"] = { leftToPay: left };
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Pay now" })).toBeInTheDocument();
  });
});

describe("suspended while the app is open", () => {
  beforeEach(() => useAuth.setState({ status: "authenticated", session: { ...session, payOnly: false }, ended: null }));
  const serve = (refresh: Response) =>
    vi.stubGlobal("fetch", async (url: string) =>
      new URL(url).pathname === "/auth/refresh" ? refresh.clone() : new Response(JSON.stringify({ statusCode: 403, error: "PAY_ONLY", message: "Pay first" }), { status: 403 }));

  it("not paid: the next request switches to the page to pay", async () => {
    serve(new Response(JSON.stringify({ ...session, accessToken: "t3" }), { status: 200 }));
    const { api } = await import("@/lib/api");
    await expect(api.get("/me/devices")).rejects.toMatchObject({ code: "PAY_ONLY" });
    await waitFor(() => expect(useAuth.getState().session?.payOnly).toBe(true));
  });

  it("another reason: signed out, and the sign-in page is told why", async () => {
    serve(new Response(JSON.stringify({ statusCode: 401, error: "ACCOUNT_SUSPENDED", message: "x" }), { status: 401 }));
    const { refreshSession } = await import("@/lib/api");
    await refreshSession();
    expect(useAuth.getState()).toMatchObject({ session: null, ended: "suspended" });
  });
});
