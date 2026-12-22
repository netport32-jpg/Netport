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

/**
 * The router's own login page: an address on the local network, or a local name (MikroTik's default
 * and ours end in .local). Device credentials go there, so a link that names any other site is ignored.
 */
export function routerUrl(raw: string | null): string | null {
  const url = webUrl(raw);
  if (!url) return null;
  const host = new URL(url).hostname;
  const local =
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host) && IPV4.test(host)
      ? true
      : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(local|lan|home|internal|hotspot|wifi)$/i.test(host) || !host.includes(".");
  return local ? url : null;
}

/** Accepts a login address with a public-looking name once the API says it is this router's. */
export function confirmLoginHost(r: RouterParams, host: string | null | undefined): void {
  if (!r.loginUrl && r.unconfirmedLoginUrl && host && new URL(r.unconfirmedLoginUrl).hostname === host.toLowerCase()) r.loginUrl = r.unconfirmedLoginUrl;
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
    loginUrl: routerUrl(get("login")),
    unconfirmedLoginUrl: webUrl(get("login")),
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
