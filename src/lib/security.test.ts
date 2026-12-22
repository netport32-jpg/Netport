import { afterEach, describe, expect, it, vi } from "vitest";
import { request, setStepUpHandler } from "./api";
import { describeDevice } from "./security";
import { landingFor, useAuth } from "@/stores/auth";
import { safeRedirect } from "@/components/auth/guards";
import type { Session } from "./types";

const staff = (over: Partial<Session> = {}): Session => ({
  accessToken: "t",
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  role: "staff",
  user: { id: "u", ispId: "i", fullName: "A B", email: "a@b.c", phone: "", accountNumber: "", status: "active", createdAt: "" },
  tenant: { id: "i", slug: "isp", name: "ISP", status: "active" },
  permissions: ["customers.view"],
  staffRoles: [{ id: "r", name: "CS", slug: "customer_service" }],
  ...over,
});

describe("landingFor (MASTER_PLAN §7.2)", () => {
  it("sends each role to its home and honours a personal choice", () => {
    expect(landingFor(staff())).toBe("/admin/queue");
    expect(landingFor(staff({ staffRoles: [{ id: "r", name: "Owner", slug: "super_admin" }] }))).toBe("/admin");
    expect(landingFor(staff({ permissions: ["payments.view"], staffRoles: [{ id: "r", name: "Acc", slug: "accounting" }] }))).toBe("/admin/finance");
    expect(landingFor(staff({ security: { mfaEnrolled: true, mfaRequired: false, mfaSetupBy: null, homeRoute: "/admin/network" } }))).toBe("/admin/network");
  });

  it("ignores stored routes outside the console and falls back without the permission", () => {
    expect(landingFor(staff({ security: { mfaEnrolled: true, mfaRequired: false, mfaSetupBy: null, homeRoute: "https://evil.example" } }))).toBe("/admin/queue");
    expect(landingFor(staff({ permissions: [] }))).toBe("/admin");
    expect(landingFor(staff({ role: "subscriber" }))).toBe("/app");
  });

  it("safeRedirect keeps deep links in the principal's area only", () => {
    expect(safeRedirect("staff", "/admin/customers/1", "/admin/queue")).toBe("/admin/customers/1");
    expect(safeRedirect("staff", "/app", "/admin/queue")).toBe("/admin/queue");
    expect(safeRedirect("staff", "//evil.example/admin", "/admin")).toBe("/admin");
  });
});

describe("describeDevice", () => {
  it("names common browsers", () => {
    expect(describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36")).toBe("Chrome on Windows");
    expect(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(describeDevice(null)).toBe("Unknown device");
  });
});

describe("step-up retry", () => {
  afterEach(() => {
    setStepUpHandler(null);
    vi.unstubAllGlobals();
    useAuth.getState().clear();
  });
  const stepUpRequired = () => new Response(JSON.stringify({ statusCode: 403, error: "STEP_UP_REQUIRED", message: "Confirm" }), { status: 403 });

  it("asks once, then retries the original request", async () => {
    useAuth.getState().login(staff());
    const fetchMock = vi.fn().mockResolvedValueOnce(stepUpRequired()).mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const handler = vi.fn().mockResolvedValue(true);
    setStepUpHandler(handler);
    await expect(request("/x", { method: "POST", body: { a: 1 } })).resolves.toEqual({ ok: 1 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects with the original error when the user cancels", async () => {
    useAuth.getState().login(staff());
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(stepUpRequired())));
    setStepUpHandler(vi.fn().mockResolvedValue(false));
    await expect(request("/x", { method: "POST", body: {} })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
  });
});
