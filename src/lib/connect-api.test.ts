import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  answerUnknown, checkForm, checkoutBack, cleanPhone, connectApi, isSettling, nairobiDay, ownPath, paidSoFar, pollEvery, rememberCheckout,
  serverFieldErrors, trackHref, type ConnectForm, type Tracking,
} from "./connect-api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const NOW = Date.parse("2026-12-31T22:30:00Z"); // already 1 January in Nairobi
const good: ConnectForm = { plan: "p1", fullName: "Jane Wanjiru", phone: "0712 345 678", area: "Kahawa West", altPhone: "", email: "", preferredDate: "", notes: "" };

const pay = (due: number, latest: unknown = null) => ({ due, latest }) as Tracking["payment"];
const tracking = (over: Partial<Tracking>) => ({ status: "installed", price: 2500, payment: pay(2500), ...over }) as Tracking;

describe("phone numbers", () => {
  it("reads the ways people write one", () => {
    for (const raw of ["0712 345 678", "0712-345-678", "+254 712 345 678", "254712345678", "712345678"]) expect(cleanPhone(raw)).toBe("0712345678");
    expect(cleanPhone("0112345678")).toBe("0112345678");
  });
  it("refuses what is not a Kenyan mobile number", () => {
    for (const raw of ["", "0712", "0201234567", "07123456789", "+1 712 345 678 90"]) expect(cleanPhone(raw)).toBeNull();
  });
});

describe("checkForm", () => {
  it("passes a short complete form", () => expect(checkForm(good, NOW)).toEqual({}));
  it("names every missing field", () => {
    expect(Object.keys(checkForm({ ...good, plan: "", fullName: " ", phone: "12", area: "" }, NOW))).toEqual(["plan", "fullName", "phone", "area"]);
  });
  it("checks the optional fields only when filled", () => {
    expect(checkForm({ ...good, altPhone: "0712345678" }, NOW).altPhone).toMatch(/same/);
    expect(checkForm({ ...good, email: "jane@" }, NOW).email).toBeTruthy();
  });
  it("counts days in Nairobi", () => {
    expect(nairobiDay(0, NOW)).toBe("2027-01-01");
    expect(checkForm({ ...good, preferredDate: "2026-12-31" }, NOW).preferredDate).toBeTruthy();
    expect(checkForm({ ...good, preferredDate: "2027-01-01" }, NOW)).toEqual({});
    expect(checkForm({ ...good, preferredDate: nairobiDay(60, NOW) }, NOW)).toEqual({});
    expect(checkForm({ ...good, preferredDate: nairobiDay(61, NOW) }, NOW).preferredDate).toBeTruthy();
  });
});

describe("errors", () => {
  it("puts the server's messages on the fields", () => {
    const err = new ApiError(400, "VALIDATION_FAILED", "no", { details: [{ path: "planId", message: "Gone" }, { path: "code", message: "x" }] });
    expect(serverFieldErrors(err)).toEqual({ plan: "Gone" });
  });
  it("knows when the request may still have gone through", () => {
    expect(answerUnknown(new ApiError(0, "NETWORK_ERROR", ""))).toBe(true);
    expect(answerUnknown(new ApiError(503, "X", ""))).toBe(true);
    expect(answerUnknown(new ApiError(422, "SELF_REFERRAL", ""))).toBe(false);
  });
});

describe("requests", () => {
  it("gives up on a server that never answers", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: string, o: RequestInit) => new Promise((_r, no) => o.signal!.addEventListener("abort", () => no(new DOMException("", "AbortError")))));
    const got = connectApi.track("tok").catch((e) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await got).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });
  it("sends the token only in the path of its own request", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "1", status: "pending", message: null })));
    vi.stubGlobal("fetch", fetch);
    await connectApi.pay("a/b", { idempotencyKey: "k" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/public\/connect\/a%2Fb\/pay$/);
    expect(init.body).toBe('{"idempotencyKey":"k"}');
  });
});

describe("payment state", () => {
  it("shows what came in after a part payment", () => {
    expect(paidSoFar({ price: 2500, payment: pay(1500) })).toBe(1000);
    expect(paidSoFar({ price: 2500, payment: pay(2500) })).toBe(0);
    expect(paidSoFar({ price: null, payment: pay(100) })).toBe(0);
  });
  it("asks often only while a prompt is open, and stops at the end", () => {
    expect(pollEvery(tracking({}))).toBe(25_000);
    expect(pollEvery(tracking({ payment: pay(2500, { id: "a", status: "processing" }) }))).toBe(3_000);
    expect(pollEvery(tracking({ status: "connected", payment: null }))).toBe(false);
    expect(pollEvery(tracking({ status: "cancelled", payment: null }))).toBe(false);
  });
  it("waits for a full payment to be counted, not for a part payment", () => {
    const latest = { id: "a", status: "success", message: null };
    expect(isSettling(tracking({ payment: pay(2500, latest) }))).toBe(true);
    expect(isSettling(tracking({ payment: pay(1000, latest) }))).toBe(false);
  });
});

describe("links", () => {
  it("keeps the ISP in the link where it has no address of its own", () => {
    expect(trackHref("tok")).toBe("/track/tok");
    window.history.replaceState(null, "", "/join/X?tenant=acme");
    expect(trackHref("tok")).toBe("/track/tok?tenant=acme");
  });
  it("follows only pages of this site", () => {
    expect(ownPath("/auth/login")).toBe("/auth/login");
    for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", "javascript:alert(1)", null]) expect(ownPath(bad)).toBeNull();
  });
  it("finds the tracking page of the payment it started, for two hours", () => {
    vi.useFakeTimers();
    rememberCheckout("p1", "/track/tok");
    expect(checkoutBack("p1")).toBe("/track/tok");
    expect(checkoutBack("p2")).toBeNull();
    vi.advanceTimersByTime(2 * 3_600_000 + 1);
    expect(checkoutBack("p1")).toBeNull();
  });
});
