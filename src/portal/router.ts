import type { DeviceLogin, RouterParams } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAC = /^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/i;
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const HEX = /^[0-9a-f]{2,128}$/i;

/** Only plain http(s) URLs without credentials (the router's login page, the page the visitor wanted). */
function webUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Reads what the router's login.html passed: `/hotspot/<nasId>?mac=…&ip=…&login=…&orig=…&err=…&cid=…&cch=…`. */
export function readRouterParams(loc: Pick<Location, "pathname" | "search">): RouterParams | null {
  const nasId = loc.pathname.split("/").filter(Boolean)[1] ?? "";
  if (!UUID.test(nasId)) return null;
  const q = new URLSearchParams(loc.search);
  const get = (k: string) => q.get(k)?.trim() || null;
  const mac = get("mac");
  const ip = get("ip");
  const cid = get("cid");
  const cch = get("cch");
  return {
    nasId,
    mac: mac && MAC.test(mac) ? mac.toUpperCase().replace(/-/g, ":") : null,
    ip: ip && IPV4.test(ip) ? ip : null,
    loginUrl: webUrl(get("login")),
    origUrl: webUrl(get("orig")),
    error: get("err")?.slice(0, 200) ?? null,
    chapId: cid && HEX.test(cid) ? cid : null,
    chapChallenge: cch && HEX.test(cch) ? cch : null,
  };
}

/**
 * Where to send the browser to log in: the router's own login URL with the device credentials
 * (a GET navigation, so no insecure-form warning; RouterOS accepts username/password/dst).
 */
export function loginHref(r: RouterParams, login: DeviceLogin): string | null {
  if (!r.loginUrl) return null;
  const u = new URL(r.loginUrl);
  u.searchParams.set("username", login.username);
  u.searchParams.set("password", login.password);
  if (r.origUrl) u.searchParams.set("dst", r.origUrl);
  return u.toString();
}
