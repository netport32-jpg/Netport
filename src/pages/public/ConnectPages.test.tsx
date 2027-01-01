import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { rememberCheckout, type TrackPayment, type Tracking } from "@/lib/connect-api";
import { useAuth } from "@/stores/auth";
import PayReturnPage from "@/pages/PayReturnPage";
import ConnectPage from "./ConnectPage";
import TrackPage from "./TrackPage";

type Answer = { status?: number; body: unknown } | "offline";
let answers: Record<string, Answer | (() => Answer)>;
let calls: { path: string; body: Record<string, unknown> | null }[];
const err = (status: number, error: string, message = "no"): Answer => ({ status, body: { statusCode: status, error, message } });
const sent = (path: string) => calls.filter((c) => c.path === path);

const PLANS = [
  { id: "p10", name: "Home 10", speedMbps: 10, price: 2500, billingCycleDays: 30, kind: "pppoe" },
  { id: "h1", name: "Wi-Fi 1 hour", speedMbps: 5, price: 20, billingCycleDays: 1, kind: "hotspot" },
];

beforeEach(() => {
  window.history.replaceState(null, "", "/?tenant=acme");
  window.scrollTo = () => undefined;
  useAuth.setState({ session: null, status: "anonymous" });
  calls = [];
  answers = {
    "/public/tenant-branding": { body: { tenant: { id: "t", slug: "acme", name: "Acme Net", status: "active" }, branding: { appName: "Acme Net", primaryColor: "#0055aa", logoUrl: "", supportPhone: "0700 111 222" }, features: {}, legal: { hasPrivacy: true, hasTerms: true } } },
    "/public/connect": { body: { enabled: true, ispName: "Acme Net", supportPhone: "0700 111 222", payWhen: "after_install" } },
    "/public/referrals/FRIEND1": { body: { valid: true, referrerFirstName: "Achieng", rewardDescription: "KES 300 off" } },
    "/public/referrals/OLD": { body: { valid: false, referrerFirstName: null, rewardDescription: null } },
    "/public/plans": { body: { data: PLANS, meta: {} } },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const method = init.method ?? "GET";
    calls.push({ path: method === "GET" ? `GET ${path}` : path, body: init.body ? JSON.parse(init.body as string) : null });
    const a = answers[`${method} ${path}`] ?? answers[path];
    const r = typeof a === "function" ? a() : a;
    if (!r) throw new Error(`no answer for ${method} ${path}`);
    if (r === "offline") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

const open = (path: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/join/:code" element={<ConnectPage />} />
          <Route path="/connect" element={<ConnectPage />} />
          <Route path="/track/:token" element={<TrackPage />} />
          <Route path="/pay/return" element={<PayReturnPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

async function fill() {
  fireEvent.click(await screen.findByRole("radio", { name: /Home 10/ }));
  type("Your name", "Jane Wanjiru");
  type("Phone number", "0712 345 678");
  type("Estate, building or landmark", "Kahawa West");
}

const track = (over: Partial<Tracking> = {}): Tracking => ({
  ref: "REQ-0012", firstName: "Jane", phoneMasked: "0712 *** 678", ispName: "Acme Net", supportPhone: "0700 111 222", planName: "Home 10", price: 2500,
  status: "new", payWhen: "after_install",
  steps: [
    { key: "received", label: "Request received", at: "2026-12-30T08:00:00Z", state: "done" },
    { key: "contacted", label: "We call you", at: null, state: "current" },
    { key: "connected", label: "Connected", at: null, state: "todo" },
  ],
  visit: null, closeReason: null, payment: null, loginUrl: null, ...over,
});
const pay = (over: Partial<TrackPayment> = {}): TrackPayment => ({
  due: 2500, canPay: true, prompt: { available: true, phoneMasked: "0712 *** 678" }, latest: null, gateways: [], otherMethods: [], banks: [],
  manual: { type: "paybill", paybill: "400200", tillNumber: null, accountReference: "AC-0412", displayName: "Acme Net" }, ...over,
});

describe("asking for internet", () => {
  it("shows the ISP and who sent the invite, never NetPort's promises", async () => {
    open("/join/FRIEND1");
    expect(await screen.findByText("Achieng invited you")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Get internet from Acme Net");
    expect(document.body.textContent).not.toMatch(/same-day|fibre/i);
    await screen.findByRole("radio", { name: /Home 10/ });
    expect(screen.queryByText(/Wi-Fi 1 hour/)).toBeNull();
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("/privacy?tenant=acme");
  });

  it("says what is missing next to the fields and sends nothing", async () => {
    open("/connect");
    await screen.findByRole("radio", { name: /Home 10/ });
    type("Phone number", "0712");
    press("Send my request");
    const phone = screen.getByLabelText("Phone number");
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(phone.getAttribute("aria-describedby")).toContain("phone-error");
    expect(screen.getByText("Enter your name.")).toBeTruthy();
    expect(screen.getByText(/Pick a package/)).toBeTruthy();
    expect(sent("/public/connect")).toHaveLength(0);
  });

  it("keeps one key through a lost answer, then opens the tracking page", async () => {
    let n = 0;
    answers["POST /public/connect"] = () => (++n === 1 ? "offline" : { status: 201, body: { outcome: "created", ref: "REQ-0012", token: "tok", phoneMasked: "0712 *** 678" } });
    answers["/public/connect/tok"] = { body: track() };
    open("/join/FRIEND1");
    await fill();
    press("Send my request");
    fireEvent.submit(screen.getByRole("button", { name: /Sending/ }).closest("form")!);
    expect(await screen.findByText(/You will not send it twice/)).toBeTruthy();
    expect(sent("/public/connect")).toHaveLength(1);
    press("Send my request");
    expect(await screen.findByText(/The team will call you on 0712 \*\*\* 678/)).toBeTruthy();
    expect(screen.getByText("REQ-0012")).toBeTruthy();
    const [a, b] = sent("/public/connect");
    expect(a.body).toMatchObject({ code: "FRIEND1", planId: "p10", fullName: "Jane Wanjiru", phone: "0712345678", area: "Kahawa West" });
    expect(b.body!.idempotencyKey).toBe(a.body!.idempotencyKey);
  });

  it("explains an open request without giving details or a login page", async () => {
    answers["POST /public/connect"] = { body: { outcome: "already_open", phoneMasked: "0712 *** 678" } };
    open("/connect");
    await fill();
    press("Send my request");
    expect(await screen.findByText("We already have a request for this number")).toBeTruthy();
    expect(screen.getByText("0712 *** 678")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
  });

  it("lets a person with an old invite carry on without it", async () => {
    answers["POST /public/connect"] = { body: { outcome: "already_open", phoneMasked: "x" } };
    open("/join/OLD");
    expect(await screen.findByText(/This invite does not work any more/)).toBeTruthy();
    await fill();
    press("Send my request");
    await waitFor(() => expect(sent("/public/connect")).toHaveLength(1));
    expect(sent("/public/connect")[0].body).not.toHaveProperty("code");
  });

  it("gives the phone number when the invite is old and the website form is off", async () => {
    answers["/public/connect"] = { body: { enabled: false, ispName: "Acme Net", supportPhone: "0700 111 222", payWhen: "after_install" } };
    open("/join/OLD");
    expect(await screen.findByText("This invite no longer works")).toBeTruthy();
    expect(screen.getByRole("link", { name: /0700 111 222/ }).getAttribute("href")).toBe("tel:0700111222");
  });

  it("carries on when the phone refuses to share its location, and can remove one", async () => {
    let refuse = true;
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), {
      geolocation: { getCurrentPosition: (ok: (p: unknown) => void, no: (e: unknown) => void) => (refuse ? no({ code: 1, PERMISSION_DENIED: 1 }) : ok({ coords: { latitude: -1.2, longitude: 36.9, accuracy: 12 } })) },
    }));
    open("/connect");
    await fill();
    press("Use my location");
    expect(await screen.findByText(/carry on without it/)).toBeTruthy();
    refuse = false;
    press("Use my location");
    expect(await screen.findByText(/right to about 12 m/)).toBeTruthy();
    press("Remove my location");
    expect(await screen.findByRole("button", { name: "Use my location" })).toBeTruthy();
  });
});

describe("following a request", () => {
  it("is private: no referrer and not for search engines", async () => {
    answers["/public/connect/tok"] = { body: track() };
    const { unmount } = open("/track/tok");
    await screen.findByText("REQ-0012");
    expect(document.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe("no-referrer");
    unmount();
    expect(document.querySelector('meta[name="referrer"]')).toBeNull();
  });

  it("sends one prompt, waits, and shows the end by itself", async () => {
    let t = track({ status: "installed", payment: pay() });
    answers["/public/connect/tok"] = () => ({ body: t });
    answers["/public/connect/tok/pay"] = { body: { id: "pay1", status: "pending", message: null } };
    open("/track/tok");
    const button = await screen.findByRole("button", { name: "Pay KES 2,500 with M-Pesa" });
    expect(screen.queryByText("400200")).toBeNull();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText("Check your phone")).toBeTruthy();
    expect(screen.getByText(/sent to 0712 \*\*\* 678/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Waiting for M-Pesa/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(sent("/public/connect/tok/pay")).toHaveLength(1);
    t = track({ status: "connected", loginUrl: "/auth/login" });
    expect(await screen.findByText("You are connected", {}, { timeout: 5_000 })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/auth/login?tenant=acme");
    answers["/public/connect/tok/login-link"] = { body: { sent: true } };
    press("Send my login link again");
    expect(await screen.findByText(/We sent a new link by SMS/)).toBeTruthy();
  }, 10_000);

  it("shows why a payment failed, the Paybill, and a new try with a new key and number", async () => {
    let t = track({ status: "installed", payment: pay({ latest: { id: "old", status: "failed", message: "Not enough money in M-Pesa." } }) });
    answers["/public/connect/tok"] = () => ({ body: t });
    answers["/public/connect/tok/pay"] = () => {
      t = { ...t, payment: pay({ latest: { id: `p${sent("/public/connect/tok/pay").length}`, status: "failed", message: "Cancelled." } }) };
      return { body: { ...t.payment!.latest! } };
    };
    open("/track/tok");
    expect(await screen.findByText("Not enough money in M-Pesa.")).toBeTruthy();
    expect(screen.getByText("400200")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy Account number" })).toBeTruthy();
    press("Use another number");
    type("M-Pesa number to pay from", "0722");
    press(/Try again/);
    expect(screen.getByText(/Enter a Safaricom number/)).toBeTruthy();
    expect(sent("/public/connect/tok/pay")).toHaveLength(0);
    type("M-Pesa number to pay from", "0722 000 111");
    press(/Try again/);
    await screen.findByText("Cancelled.");
    await waitFor(() => expect((screen.getByRole("button", { name: /Try again/ }) as HTMLButtonElement).disabled).toBe(false));
    press(/Try again/);
    await waitFor(() => expect(sent("/public/connect/tok/pay")).toHaveLength(2));
    const [a, b] = sent("/public/connect/tok/pay");
    expect(a.body!.phone).toBe("0722000111");
    expect(b.body!.idempotencyKey).not.toBe(a.body!.idempotencyKey);
  });

  it("keeps the key when the answer to a payment is lost", async () => {
    answers["/public/connect/tok"] = { body: track({ status: "installed", payment: pay() }) };
    answers["/public/connect/tok/pay"] = "offline";
    open("/track/tok");
    fireEvent.click(await screen.findByRole("button", { name: /^Pay KES/ }));
    expect(await screen.findByText(/could not confirm that the prompt was sent/)).toBeTruthy();
    press(/^Pay KES/);
    await waitFor(() => expect(sent("/public/connect/tok/pay")).toHaveLength(2));
    const [a, b] = sent("/public/connect/tok/pay");
    expect(b.body!.idempotencyKey).toBe(a.body!.idempotencyKey);
  });

  it("asks for what is left after a part payment", async () => {
    answers["/public/connect/tok"] = { body: track({ status: "installed", payment: pay({ due: 1500, latest: { id: "x", status: "success", message: null } }) }) };
    open("/track/tok");
    expect(await screen.findByText("KES 1,000 received, KES 1,500 left to pay")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pay KES 1,500 with M-Pesa" })).toBeTruthy();
    press("Pay another way");
    expect(screen.getByText("400200")).toBeTruthy();
  });

  it("shows the Paybill straight away when the ISP has no prompt", async () => {
    answers["/public/connect/tok"] = { body: track({ status: "installed", payment: pay({ prompt: { available: false, phoneMasked: "" } }) }) };
    open("/track/tok");
    expect(await screen.findByText("400200")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /with M-Pesa/ })).toBeNull();
  });

  it("shows the other ways straight away when a payment page will not open", async () => {
    const gateways = [{ provider: "paystack", name: "Paystack", label: "Card or mobile money", pays: "Card, M-Pesa", currency: "KES" as const, kesPerUsd: null }];
    answers["/public/connect/tok"] = { body: track({ status: "installed", payment: pay({ gateways }) }) };
    answers["/public/connect/tok/checkout"] = { status: 502, body: { error: "GATEWAY_REQUEST_FAILED", message: "Paystack is not working right now. Please pay another way." } };
    open("/track/tok");
    fireEvent.click(await screen.findByRole("button", { name: /Card or mobile money/ }));
    expect(await screen.findByText(/Paystack is not working right now/)).toBeTruthy();
    expect(screen.getByText("400200")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pay KES 2,500 with M-Pesa" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/email/i);
  });

  it("gives the ISP's number when nothing can take a payment", async () => {
    answers["/public/connect/tok"] = { body: track({ status: "installed", payment: pay({ canPay: false, prompt: { available: false, phoneMasked: "" }, manual: null }) }) };
    open("/track/tok");
    expect(await screen.findByText(/You can't pay on this page right now/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /0700 111 222/ })[0].getAttribute("href")).toBe("tel:0700111222");
  });

  it("shows a link that ended, and a closed request, with the ISP's number", async () => {
    answers["/public/connect/tok"] = err(404, "REQUEST_NOT_FOUND");
    open("/track/tok");
    expect(await screen.findByText("This link does not work any more")).toBeTruthy();
    expect(screen.getByRole("link", { name: /0700 111 222/ })).toBeTruthy();
    cleanup();
    answers["/public/connect/tok"] = { body: track({ status: "no_coverage", closeReason: "No line on your street yet." }) };
    open("/track/tok");
    expect(await screen.findByText("No line on your street yet.")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
  });
});

describe("coming back from a card page", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("leads back to the tracking page without a sign-in", async () => {
    answers[`/public/checkout/${id}/verify`] = { body: { status: "success", amount: 2500 } };
    rememberCheckout(id, "/track/tok?tenant=acme");
    open(`/pay/return?payment=${id}`);
    const link = await screen.findByRole("link", { name: "See your progress" });
    expect(link.getAttribute("href")).toBe("/track/tok?tenant=acme");
    await act(async () => undefined);
  });
  it("still leads customers to their account", async () => {
    answers[`/public/checkout/${id}/verify`] = { body: { status: "success", amount: 2500 } };
    open(`/pay/return?payment=${id}`);
    expect((await screen.findByRole("link")).getAttribute("href")).toBe("/app");
  });
});
