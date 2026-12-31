import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), page: vi.fn() } }));
import { api } from "./api";
import {
  canEditRequest,
  connectionRequestsApi,
  isKenyanMobile,
  nairobiDate,
  paymentIsDue,
  requestChanges,
  requestTimeline,
  showPhone,
  waitedFor,
  type ConnectionRequest,
} from "./connection-requests-api";

const REQ: ConnectionRequest = {
  id: "r1", ref: "REQ-0012", source: "referral", status: "new", fullName: "Kevin Otieno", phone: "254712345678", altPhone: null, email: null,
  area: "Kahawa West", address: null, lat: null, lng: null, accuracyM: null, preferredDate: null, notes: null,
  plan: { id: "p1", name: "Home 10", price: 2500 }, referrer: { id: "c1", name: "Mary Wanjiru" }, customerId: null, customerAccountNumber: null,
  jobId: null, jobRef: null, jobStatus: null, visitStart: null, technicianName: null, amountDue: null, payWhen: null, paidAt: null,
  createdAt: "2026-12-30T06:00:00.000Z", contactedAt: null, bookedAt: null, installedAt: null, connectedAt: null, closeReason: null, waitingTooLong: false,
};

describe("connection requests API", () => {
  beforeEach(() => vi.clearAllMocks());

  it("calls the paths the server serves", () => {
    void connectionRequestsApi.page({ status: "open", search: "kevin", page: 2, limit: 25 });
    expect(api.page).toHaveBeenCalledWith("/connection-requests", { status: "open", search: "kevin", page: 2, limit: 25 });
    void connectionRequestsApi.book("r1", { planId: "p1" });
    expect(api.post).toHaveBeenLastCalledWith("/connection-requests/r1/book", { planId: "p1" });
    void connectionRequestsApi.noCoverage("r1");
    expect(api.post).toHaveBeenLastCalledWith("/connection-requests/r1/no-coverage", {});
    void connectionRequestsApi.cancel("r1", "Moved away");
    expect(api.post).toHaveBeenLastCalledWith("/connection-requests/r1/cancel", { reason: "Moved away" });
    void connectionRequestsApi.sendPrompt("r1", "k1");
    expect(api.post).toHaveBeenLastCalledWith("/connection-requests/r1/send-prompt", { idempotencyKey: "k1" });
    void connectionRequestsApi.create({ fullName: "Kevin", phone: "0712345678", area: "Ruiru" }, "k2");
    expect(api.post).toHaveBeenLastCalledWith("/connection-requests", { fullName: "Kevin", phone: "0712345678", area: "Ruiru", idempotencyKey: "k2" });
  });
});

describe("request rules", () => {
  it("offers a payment prompt only when money is wanted now", () => {
    const due = { ...REQ, amountDue: 2500 };
    expect(paymentIsDue({ ...due, status: "installed" })).toBe(true);
    expect(paymentIsDue({ ...due, status: "booked", payWhen: "before_visit" })).toBe(true);
    expect(paymentIsDue({ ...due, status: "booked", payWhen: "after_install" })).toBe(false);
    expect(paymentIsDue({ ...due, status: "installed", paidAt: "2026-12-30T09:00:00Z" })).toBe(false);
    expect(paymentIsDue({ ...due, status: "installed", amountDue: 0 })).toBe(false);
  });

  it("stops editing once there is a customer", () => {
    expect(canEditRequest(REQ)).toBe(true);
    expect(canEditRequest({ ...REQ, status: "contacted", customerId: "c9" })).toBe(false);
    expect(canEditRequest({ ...REQ, status: "booked" })).toBe(false);
  });

  it("sends only what changed, and null to clear a field", () => {
    const same = { fullName: REQ.fullName, phone: REQ.phone, altPhone: null, email: null, area: REQ.area, address: null, planId: "p1", preferredDate: null, notes: null };
    expect(requestChanges(REQ, same)).toEqual({});
    expect(requestChanges(REQ, { ...same, area: "Ruiru", planId: null })).toEqual({ area: "Ruiru", planId: null });
  });

  it("lists what happened in order", () => {
    const steps = requestTimeline({ ...REQ, contactedAt: "2026-12-30T07:00:00.000Z", paidAt: "2026-12-30T08:00:00.000Z", installedAt: "2026-12-30T10:00:00.000Z" });
    expect(steps.map((s) => s.label)).toEqual(["Asked to be connected, invited by Mary Wanjiru", "Called", "Paid", "Installed"]);
  });

  it("writes waits, phones and Nairobi days the way staff read them", () => {
    const now = Date.parse("2026-12-30T21:30:00Z");
    expect(waitedFor("2026-12-30T21:29:50Z", now)).toBe("1 min");
    expect(waitedFor("2026-12-30T18:00:00Z", now)).toBe("3 h");
    expect(waitedFor("2026-12-28T18:00:00Z", now)).toBe("2 days");
    expect(showPhone("254712345678")).toBe("0712 345 678");
    expect(nairobiDate(0, now)).toBe("2026-12-31");
    expect([isKenyanMobile("0712 345 678"), isKenyanMobile("+254 110 345 678"), isKenyanMobile("020 123 456")]).toEqual([true, true, false]);
  });
});
