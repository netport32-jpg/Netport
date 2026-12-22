import type { DeviceLogin, PortalConfig, RouterParams, SessionView } from "./types";

const API = (import.meta.env.VITE_API_URL ?? import.meta.env.VITE_API_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** An API answer with a reason the visitor can act on (4xx). Network trouble is `OfflineError`. */
export class PortalApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export class OfflineError extends Error {}

async function call<T>(method: "GET" | "POST", path: string, body?: object): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      signal: ctl.signal,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    throw new OfflineError("offline");
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) throw new PortalApiError(res.status, data?.error ?? "ERROR", res.status < 500 && data?.message ? data.message : "");
  return data as T;
}

const chap = (r: RouterParams) => (r.chapId && r.chapChallenge ? { chapId: r.chapId, chapChallenge: r.chapChallenge } : {});
const id = (s: string) => encodeURIComponent(s);

export const portalApi = {
  config: (r: RouterParams) => call<PortalConfig>("GET", `/portal/${id(r.nasId)}/config${r.mac ? `?mac=${id(r.mac)}` : ""}`),
  purchase: (r: RouterParams, b: { phone: string; planId: string; idempotencyKey: string; voucherCode?: string; marketingConsent?: boolean; verifiedToken?: string }) =>
    call<{ token: string; paymentStatus: string }>("POST", `/portal/${id(r.nasId)}/purchase`, { ...b, mac: r.mac ?? "", ip: r.ip ?? "" }),
  status: (r: RouterParams, token: string) => call<SessionView>("POST", "/portal/session/status", { token, ...chap(r) }),
  removeDevice: (r: RouterParams, token: string, deviceId: string) => call<SessionView>("POST", "/portal/session/remove-device", { token, deviceId, ...chap(r) }),
  claim: (r: RouterParams, phone: string) => call<{ sent: true }>("POST", `/portal/${id(r.nasId)}/claim`, { phone }),
  verify: (r: RouterParams, phone: string, code: string) =>
    call<SessionView & { token: string }>("POST", `/portal/${id(r.nasId)}/claim/verify`, { phone, code, mac: r.mac ?? "", ip: r.ip ?? "", ...chap(r) }),
  voucher: (r: RouterParams, code: string, pin: string) =>
    call<{ login: DeviceLogin; planName: string; expiresAt: string | null }>("POST", `/portal/${id(r.nasId)}/voucher`, {
      code,
      ...(pin ? { pin } : {}),
      mac: r.mac ?? "",
      ip: r.ip ?? "",
      ...chap(r),
    }),
  connect: (r: RouterParams) => call<{ login: DeviceLogin }>("POST", `/portal/${id(r.nasId)}/connect`, { mac: r.mac, ...chap(r) }),
};
