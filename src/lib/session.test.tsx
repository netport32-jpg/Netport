import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "./types";

const MIN = 60_000;
const b64 = (v: object) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let n = 0;
/** What the API sends: a 15-minute token stamped with the server's clock. */
const session = (user = "jane", serverNow = Date.now()): Session => {
  const iat = Math.floor(serverNow / 1000);
  return {
    accessToken: `h.${b64({ iat, exp: iat + 900, n: ++n })}.s`,
    expiresAt: new Date(serverNow + 15 * MIN).toISOString(),
    role: "subscriber",
    user: { id: user, ispId: "i", fullName: user, email: "", phone: "", accountNumber: "", status: "active", createdAt: "" },
    tenant: { id: "i", slug: "isp", name: "ISP", status: "active" },
    permissions: [],
    staffRoles: [],
  };
};
const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 });
const fail = (status: number, error: string) => new Response(JSON.stringify({ statusCode: status, error, message: error }), { status });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

type Handler = (path: string, init: RequestInit) => Response | Promise<Response>;
let handler: Handler;
let calls: string[];
const tokenOf = (init: RequestInit) => (init.headers as Record<string, string>).Authorization?.slice(7);
const count = (path: string) => calls.filter((c) => c === path).length;

/** One tab: its own copy of the app's memory. Tabs share storage, locks and channels. */
async function openTab() {
  vi.resetModules();
  const api = await import("./api");
  const { useAuth } = await import("@/stores/auth");
  return { api, useAuth, session: () => useAuth.getState().session, status: () => useAuth.getState().status };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("np_cleared_v1", "1");
  sessionStorage.clear();
  calls = [];
  handler = () => fail(500, "UNSET");
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(path);
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      Promise.resolve().then(() => handler(path, init)).then(resolve, reject);
    });
  });
  let tail: Promise<unknown> = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: (_: string, fn: () => Promise<unknown>) => (tail = tail.catch(() => undefined).then(fn)) },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  handler = offline;
});

describe("never signed out by accident", () => {
  it.each([
    ["no connection", offline],
    ["the server restarting", () => fail(503, "HTTP_503")],
    ["a server fault", () => fail(500, "INTERNAL")],
    ["too many requests", () => fail(429, "RATE_LIMITED")],
    ["a login page of a Wi-Fi network", () => new Response("<html>", { status: 200 })],
  ])("keeps the session when a renewal meets %s", async (_name, answer) => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = (path) => (path === "/auth/refresh" ? answer() : fail(401, "TOKEN_EXPIRED"));
    await expect(tab.api.request("/me")).rejects.toMatchObject({ name: "ApiError" });
    expect(tab.session()).not.toBeNull();
    // Back to normal: the same call works without signing in.
    const fresh = session();
    handler = (path, init) => (path === "/auth/refresh" ? ok(fresh) : tokenOf(init) === fresh.accessToken ? ok({ id: "jane" }) : fail(401, "TOKEN_EXPIRED"));
    await expect(tab.api.request("/me")).resolves.toEqual({ id: "jane" });
  });

  it("opening the app without a connection waits and carries on, instead of asking to sign in", async () => {
    vi.useFakeTimers();
    const tab = await openTab();
    handler = offline;
    await tab.api.bootstrapSession();
    expect(tab.status()).not.toBe("anonymous");
    handler = () => ok(session());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(tab.session()?.user.id).toBe("jane");
  });

  it("carries on as soon as the connection returns", async () => {
    const tab = await openTab();
    handler = offline;
    await tab.api.bootstrapSession();
    handler = () => ok(session());
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(tab.session()).not.toBeNull());
  });

  it("asks again when another tab renewed at the same moment", async () => {
    const tab = await openTab();
    let first = true;
    handler = () => {
      if (!first) return ok(session());
      first = false;
      return fail(401, "REFRESH_RACE");
    };
    await tab.api.bootstrapSession();
    expect(tab.session()?.user.id).toBe("jane");
  });

  it("two tabs share one renewal", async () => {
    const [one, two] = [await openTab(), await openTab()];
    const old = session();
    one.useAuth.getState().login(old);
    two.useAuth.getState().login(old);
    let current = old.accessToken;
    handler = async (path, init) => {
      if (path === "/auth/refresh") {
        await new Promise((r) => setTimeout(r, 30));
        const s = session();
        current = s.accessToken;
        return ok(s);
      }
      return tokenOf(init) === current ? ok({}) : fail(401, "SESSION_REVOKED");
    };
    current = "renewed elsewhere";
    await Promise.all([one.api.request("/me"), two.api.request("/me")]);
    expect(one.session()).not.toBeNull();
    expect(two.session()).not.toBeNull();
    await waitFor(() => expect(one.session()?.accessToken).toBe(two.session()?.accessToken));
    expect(count("/auth/refresh")).toBeLessThanOrEqual(2);
  });

  it.each([
    ["three hours ahead", 3 * 60 * MIN],
    ["three hours behind", -3 * 60 * MIN],
    ["two months behind", -60 * 24 * 60 * MIN],
  ])("renews once per token, on time, when this device's clock is %s", async (_n, skew) => {
    vi.useFakeTimers();
    const tab = await openTab();
    const server = () => Date.now() - skew;
    handler = () => ok(session("jane", server()));
    tab.useAuth.getState().login(session("jane", server()));
    await vi.advanceTimersByTimeAsync(13 * MIN);
    expect(count("/auth/refresh")).toBe(0);
    await vi.advanceTimersByTimeAsync(1.5 * MIN);
    expect(count("/auth/refresh")).toBe(1);
  });

  it("a renewal that fails in the background is tried again", async () => {
    vi.useFakeTimers();
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = offline;
    await vi.advanceTimersByTimeAsync(14.5 * MIN);
    const next = session();
    handler = () => ok(next);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(tab.session()?.accessToken).toBe(next.accessToken);
  });

  it("a renewal that never answers gives up, so other tabs are not held back", async () => {
    vi.useFakeTimers();
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = () => new Promise<Response>(() => undefined);
    const r = tab.api.refreshSession();
    await vi.advanceTimersByTimeAsync(MIN);
    await expect(r).resolves.toBeNull();
    expect(tab.session()).not.toBeNull();
  });

  it("a mistyped two-step code does not sign the person out, and is sent once", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = (path) => (path === "/auth/refresh" ? ok(session()) : fail(401, "MFA_INVALID"));
    await expect(tab.api.request("/auth/step-up", { method: "POST", body: {}, noStepUp: true })).rejects.toMatchObject({ code: "MFA_INVALID" });
    expect(tab.session()).not.toBeNull();
    expect(count("/auth/step-up")).toBe(1);
  });

  it("does sign out when the server says the session is over", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = () => fail(401, "SESSION_REVOKED");
    await expect(tab.api.request("/me")).rejects.toMatchObject({ status: 401 });
    expect(tab.status()).toBe("anonymous");
  });

  it("never repeats one person's request as another person", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session("jane"));
    handler = (path) => (path === "/auth/refresh" ? ok(session("peter")) : fail(401, "SESSION_REVOKED"));
    await expect(tab.api.request("/payments/initiate", { method: "POST", body: {} })).rejects.toMatchObject({ status: 401 });
    expect(count("/payments/initiate")).toBe(1);
  });
});

describe("signing out", () => {
  it("ends the session on the server", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = () => ok({ success: true });
    await tab.api.logout();
    expect(tab.status()).toBe("anonymous");
    await waitFor(() => expect(count("/auth/logout")).toBe(1));
  });

  it("without a connection: signed out here at once, and on the server when the connection returns", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = offline;
    await tab.api.logout();
    expect(tab.status()).toBe("anonymous");
    await waitFor(() => expect(tab.useAuth.getState().signOutPending).toBe(true));
    handler = () => ok({ success: true });
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(tab.useAuth.getState().signOutPending).toBe(false));
    expect(count("/auth/logout")).toBe(2);
  });

  it("does not come back when the app is opened again before the sign-out reached the server", async () => {
    const before = await openTab();
    before.useAuth.getState().login(session());
    handler = offline;
    await before.api.logout();
    await waitFor(() => expect(before.useAuth.getState().signOutPending).toBe(true));
    const reopened = await openTab();
    handler = (path) => (path === "/auth/refresh" ? ok(session()) : ok({ success: true }));
    await reopened.api.bootstrapSession();
    await waitFor(() => expect(count("/auth/logout")).toBe(2));
    expect(reopened.status()).toBe("anonymous");
    expect(count("/auth/refresh")).toBe(0);
  });

  it("still reaches the server when the device's storage is full", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    handler = () => ok({ success: true });
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await tab.api.logout();
    await waitFor(() => expect(count("/auth/logout")).toBe(1));
    full.mockRestore();
    expect(tab.session()).toBeNull();
  });

  it("a renewal under way does not sign the person back in", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    let answer!: (r: Response) => void;
    handler = (path) => (path === "/auth/refresh" ? new Promise<Response>((r) => (answer = r)) : ok({ success: true }));
    const renewal = tab.api.refreshSession();
    await waitFor(() => expect(count("/auth/refresh")).toBe(1));
    await tab.api.logout();
    answer(ok(session()));
    await expect(renewal).resolves.toBeNull();
    expect(tab.session()).toBeNull();
  });

  it("signs the other open tabs out too", async () => {
    const [one, two] = [await openTab(), await openTab()];
    one.useAuth.getState().login(session());
    two.useAuth.getState().login(session());
    handler = () => ok({ success: true });
    const set = vi.spyOn(Storage.prototype, "setItem");
    await one.api.logout();
    // Browsers send this event to every other tab; jsdom has only one window.
    for (const [key, newValue] of set.mock.calls) window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    set.mockRestore();
    expect(two.session()).toBeNull();
  });

  it("the next sign-in waits for the sign-out, so it is not undone by it", async () => {
    const tab = await openTab();
    tab.useAuth.getState().login(session());
    const order: string[] = [];
    handler = async (path) => {
      if (path === "/auth/logout") await new Promise((r) => setTimeout(r, 40));
      order.push(path);
      return ok(session("peter"));
    };
    await tab.api.logout();
    tab.useAuth.getState().login(await tab.api.subscriberLogin("0700000000", "x"));
    expect(order).toEqual(["/auth/logout", "/auth/subscriber/login"]);
    expect(tab.session()?.user.id).toBe("peter");
  });

  it("stops phone notifications and clears the ones showing", async () => {
    const [unsubscribe, close] = [vi.fn().mockResolvedValue(true), vi.fn()];
    const reg = { pushManager: { getSubscription: () => Promise.resolve({ unsubscribe }) }, getNotifications: () => Promise.resolve([{ close }]) };
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: () => Promise.resolve(reg) } });
    try {
      const tab = await openTab();
      tab.useAuth.getState().login(session());
      handler = offline;
      await tab.api.logout();
      await waitFor(() => expect(unsubscribe).toHaveBeenCalled());
      expect(close).toHaveBeenCalled();
    } finally {
      delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});

describe("the next person on this phone", () => {
  async function app(user: string) {
    const tab = await openTab();
    tab.useAuth.getState().login(session(user));
    const { SessionGate, RequireRole } = await import("@/components/auth/guards");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    let peek = "";
    function Page() {
      const q = useQuery({ queryKey: ["me"], queryFn: () => tab.api.request<{ name: string }>("/me") });
      const [typed] = useState(() => tab.session()?.user.id);
      peek = `${q.data?.name ?? "nothing"} ${typed}`;
      return <p>{peek}</p>;
    }
    handler = (path, init) => {
      const who = tab.session()?.user.id;
      return path === "/me" && tokenOf(init) ? ok({ name: `data of ${who}` }) : fail(401, "NO_REFRESH_TOKEN");
    };
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/app"]}>
          <SessionGate>
            <Routes>
              <Route path="/app" element={<RequireRole role="subscriber"><Page /></RequireRole>} />
              <Route path="/auth/login" element={<p>Sign in</p>} />
            </Routes>
          </SessionGate>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { ...tab, qc };
  }

  it("finds nothing kept after a sign-out", async () => {
    const a = await app("jane");
    await screen.findByText("data of jane jane");
    act(() => a.useAuth.getState().setPendingIdentifier("0700000001"));
    a.qc.setQueryData(["me", "payments"], [{ amount: 500 }]);
    handler = () => ok({ success: true });
    await act(() => a.api.logout());
    expect(a.qc.getQueryCache().getAll().filter((q) => q.state.data !== undefined)).toEqual([]);
    expect(a.useAuth.getState().pendingIdentifier).toBeNull();
  });

  it("never sees the last person's page when the session changes to someone else", async () => {
    const a = await app("jane");
    await screen.findByText("data of jane jane");
    act(() => a.useAuth.getState().login(session("peter")));
    await screen.findByText("data of peter peter");
    expect(screen.queryByText(/jane/)).toBeNull();
  });
});
