import "./portal.css";
import { OfflineError, PortalApiError, portalApi } from "./api";
import { normalizePhone, t } from "./i18n";
import { markStaging } from "../lib/staging";
import { renderPortal } from "./render";
import { confirmLoginHost, loginHref, readRouterParams } from "./router";
import type { Lang, PortalPackage, PortalState, RouterParams, Screen, SessionView } from "./types";

/**
 * Captive portal controller (MASTER_PLAN §5.1, §5.6). Vanilla TS, no framework: it loads on a
 * phone that is not online yet, through a walled garden, often on a weak signal.
 * - One STK prompt per purchase: the idempotency key and session token survive a reload.
 * - Offline-tolerant: retries with backoff and resumes when the connection returns.
 */

const root = document.getElementById("portal")!;
const router = readRouterParams(location);
const store = sessionStorage;
const pendingKey = router ? `np-portal:${router.nasId}:${router.mac ?? "-"}` : "np-portal";

interface Pending {
  token: string;
  pkgId: string;
  phone: string;
}

let state: PortalState = {
  lang: (localStorage.getItem("np-portal-lang") as Lang) || "en",
  config: null,
  screen: { name: "loading" },
  promo: "",
  routerError: router?.error ?? null,
};
let sessionToken: string | null = null;
let pollTimer: number | undefined;
let loadTimer: number | undefined;
/** Kept until the purchase settles, so a double tap or a reload never sends a second prompt. */
let purchaseKey: string | null = null;

function render() {
  // security-check: render.ts escapes every value
  root.innerHTML = renderPortal(state);
  root.querySelector<HTMLElement>("[autofocus], form .np-input")?.focus({ preventScroll: true });
}
function set(patch: Partial<PortalState>) {
  state = { ...state, ...patch };
  render();
}
const go = (screen: Screen) => set({ screen, routerError: screen.name === "home" ? state.routerError : null });
const s = () => t(state.lang);

const readPending = (): Pending | null => {
  try {
    return JSON.parse(store.getItem(pendingKey) ?? "null") as Pending | null;
  } catch {
    return null;
  }
};
const savePending = (p: Pending | null) => (p ? store.setItem(pendingKey, JSON.stringify(p)) : store.removeItem(pendingKey));

function messageOf(err: unknown): string {
  if (err instanceof OfflineError) return s().offline;
  if (err instanceof PortalApiError) {
    if (err.code === "OTP_INVALID") return s().codeInvalid;
    return err.message || s().unknownError;
  }
  return s().unknownError;
}

function login(view: { login: SessionView["login"] }) {
  if (!router || !view.login) return;
  const href = loginHref(router, view.login);
  if (!href) return go({ name: "paid_no_device" });
  savePending(null);
  go({ name: "connecting" });
  location.href = href;
}

/** Reacts to a session view (after payment, an SMS code, or removing a device). */
function settle(view: SessionView, ctx: { pkg?: PortalPackage; phone?: string }) {
  if (view.status === "failed" || view.status === "expired") {
    savePending(null);
    purchaseKey = null;
    return ctx.pkg ? go({ name: "failed", pkg: ctx.pkg, phone: ctx.phone ?? "", reason: view.status }) : go({ name: "home" });
  }
  if (view.status === "awaiting_payment") return false;
  if (view.binding === "limit" && view.devices) return go({ name: "devices", devices: view.devices });
  if (view.login) return login(view);
  savePending(null);
  return go({ name: "paid_no_device" });
}

function poll(pkg: PortalPackage, phone: string, startedAt = Date.now(), now = false) {
  window.clearTimeout(pollTimer);
  const elapsed = Date.now() - startedAt;
  // Fast at first (most people approve within 20 s), then gentler; M-Pesa gives up after ~2 min.
  const delay = now ? 0 : elapsed < 30_000 ? 2_000 : elapsed < 180_000 ? 4_000 : 10_000;
  pollTimer = window.setTimeout(async () => {
    if (!router || !sessionToken) return;
    try {
      const view = await portalApi.status(router, sessionToken);
      if (settle(view, { pkg, phone }) !== false) return;
    } catch (err) {
      if (err instanceof PortalApiError && err.status === 404) {
        savePending(null);
        return go({ name: "home" });
      }
      // Offline or a server hiccup: keep waiting; the payment may still complete.
    }
    if (elapsed > 45_000 && state.screen.name === "waiting" && !state.screen.slow) go({ name: "waiting", pkg, phone, slow: true });
    if (elapsed < 20 * 60_000) poll(pkg, phone, startedAt);
  }, delay);
}

async function pay(pkg: PortalPackage, rawPhone: string, offers = false, verifiedToken?: string) {
  if (!router) return;
  const phone = normalizePhone(rawPhone);
  if (!phone) return go({ name: "buy", pkg, phone: rawPhone, error: s().phoneInvalid });
  go({ name: "buy", pkg, phone: rawPhone, busy: true });
  purchaseKey ??= randomKey();
  try {
    const res = await portalApi.purchase(router, {
      phone,
      planId: pkg.id,
      idempotencyKey: purchaseKey,
      ...(state.promo ? { voucherCode: state.promo } : {}),
      // Opt-in only when ticked: never pre-checked, never assumed (§7.4).
      ...(offers ? { marketingConsent: true } : {}),
      ...(verifiedToken ? { verifiedToken } : {}),
    });
    sessionToken = res.token;
    savePending({ token: res.token, pkgId: pkg.id, phone: rawPhone });
    // Paid with credit (or free): there is no PIN to enter.
    const done = res.paymentStatus === "success";
    go(done ? { name: "connecting" } : { name: "waiting", pkg, phone: rawPhone });
    poll(pkg, rawPhone, undefined, done);
  } catch (err) {
    // A definite refusal frees the key for a corrected retry; a network failure keeps it, so the
    // retry is the same purchase (the server answers with the prompt it already sent).
    if (err instanceof PortalApiError) purchaseKey = null;
    // Credit on this number would pay: no M-Pesa prompt proves whose phone it is, so an SMS code does.
    if (err instanceof PortalApiError && err.code === "PHONE_NOT_CONFIRMED" && !verifiedToken) {
      return portalApi
        .claim(router, phone)
        .then(() => go({ name: "claim_code", phone: rawPhone, resume: { pkg, offers } }))
        .catch((e) => go({ name: "buy", pkg, phone: rawPhone, error: messageOf(e) }));
    }
    go({ name: "buy", pkg, phone: rawPhone, error: messageOf(err) });
  }
}

async function load(attempt = 0) {
  if (!router) return set({ screen: { name: "error", message: s().unknownError } });
  try {
    const config = await portalApi.config(router);
    confirmLoginHost(router, config.loginHost);
    const stored = localStorage.getItem("np-portal-lang") as Lang | null;
    set({ config, lang: stored ?? config.theme.defaultLanguage, screen: { name: "home" } });
    const pending = readPending();
    const pkg = pending && config.packages.find((p) => p.id === pending.pkgId);
    if (pending && pkg) {
      // Reloaded mid-payment: resume waiting on the same prompt.
      sessionToken = pending.token;
      go({ name: "waiting", pkg, phone: pending.phone });
      poll(pkg, pending.phone);
    } else if (config.device?.status === "active" && router.mac && !router.error) {
      void connect();
    }
  } catch (err) {
    if (err instanceof PortalApiError && err.status < 500) return set({ screen: { name: "error", message: messageOf(err) } });
    // Someone typing a voucher keeps the form; retries resume when they go back.
    if (state.screen.name === "voucher") return;
    set({ screen: { name: "offline" } });
    loadTimer = window.setTimeout(() => void load(attempt + 1), Math.min(30_000, 2_000 * 2 ** attempt));
  }
}

async function connect() {
  if (!router) return;
  try {
    login(await portalApi.connect(router));
  } catch (err) {
    set({ screen: { name: "home" }, routerError: messageOf(err) });
  }
}

/** 32 hex chars from the platform CSPRNG (randomUUID is missing on older Android WebViews). */
function randomKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

const findPkg = (id: string | undefined) => state.config?.packages.find((p) => p.id === id);

root.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  const sc = state.screen;
  switch (action) {
    case "choose": {
      const pkg = findPkg(el.dataset.id);
      if (pkg) go({ name: "buy", pkg, phone: readPending()?.phone ?? "" });
      break;
    }
    case "home":
      window.clearTimeout(pollTimer);
      go({ name: "home" });
      break;
    case "retry-pay":
      if (sc.name === "failed") go({ name: "buy", pkg: sc.pkg, phone: sc.phone });
      break;
    case "claim":
      go({ name: "claim", phone: sc.name === "claim_code" ? sc.phone : "" });
      break;
    case "connect":
      void connect();
      break;
    case "voucher":
      window.clearTimeout(loadTimer);
      go({ name: "voucher", code: "", pin: "" });
      break;
    case "lang": {
      const lang: Lang = state.lang === "en" ? "sw" : "en";
      localStorage.setItem("np-portal-lang", lang);
      set({ lang });
      break;
    }
    case "reload":
      set({ screen: { name: "loading" } });
      void load();
      break;
    case "remove-device":
      if (sc.name === "devices" && router && sessionToken && el.dataset.id) {
        go({ ...sc, busy: true });
        portalApi
          .removeDevice(router, sessionToken, el.dataset.id)
          .then((view) => settle(view, {}))
          .catch((err) => {
            go({ ...sc, busy: false });
            set({ routerError: messageOf(err) });
          });
      }
      break;
  }
});

root.addEventListener("input", (e) => {
  const el = e.target as HTMLInputElement;
  // Not re-rendered while typing (keeps focus and the keyboard open).
  if (el.dataset.bind === "promo") state = { ...state, promo: el.value.trim().toUpperCase() };
});

root.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const data = new FormData(form);
  const sc = state.screen;
  if (!router) return;
  if (form.dataset.form === "pay" && sc.name === "buy" && !sc.busy) void pay(sc.pkg, String(data.get("phone") ?? ""), data.get("offers") === "yes");
  if (form.dataset.form === "voucher" && sc.name === "voucher" && !sc.busy) {
    void redeem(String(data.get("code") ?? ""), String(data.get("pin") ?? "").trim());
  }
  if (form.dataset.form === "claim" && sc.name === "claim") {
    const raw = String(data.get("phone") ?? "");
    const phone = normalizePhone(raw);
    if (!phone) return go({ name: "claim", phone: raw, error: s().phoneInvalid });
    go({ name: "claim", phone: raw, busy: true });
    portalApi
      .claim(router, phone)
      .then(() => go({ name: "claim_code", phone: raw }))
      .catch((err) => go({ name: "claim", phone: raw, error: messageOf(err) }));
  }
  if (form.dataset.form === "verify" && sc.name === "claim_code") {
    const code = String(data.get("code") ?? "").replace(/\D/g, "");
    const phone = normalizePhone(sc.phone);
    if (code.length !== 6 || !phone) return go({ ...sc, error: s().codeInvalid });
    go({ ...sc, busy: true, error: undefined });
    portalApi
      .verify(router, phone, code)
      .then((view) => {
        sessionToken = view.token;
        // Already online again with a running package: nothing left to buy.
        if (sc.resume && !view.login) return pay(sc.resume.pkg, sc.phone, sc.resume.offers, view.token);
        settle(view, {});
      })
      .catch((err) => go({ ...sc, busy: false, error: messageOf(err) }));
  }
});

/**
 * Voucher login. Online: the API checks the code (and PIN), starts it and binds this phone.
 * Offline: straight to the router's login with the code; RADIUS decides (PAP over the hotspot).
 */
async function redeem(rawCode: string, pin: string) {
  if (!router) return;
  const code = rawCode.toUpperCase().replace(/[\s\-_.]/g, "");
  if (!/^[A-Z0-9]{6,16}$/.test(code)) return go({ name: "voucher", code: rawCode, pin, error: s().voucherInvalid });
  if (pin && !/^\d{4,8}$/.test(pin)) return go({ name: "voucher", code: rawCode, pin, error: s().voucherInvalid });
  go({ name: "voucher", code: rawCode, pin, busy: true });
  if (!state.config) return offlineLogin(code, pin);
  try {
    login(await portalApi.voucher(router, code, pin));
  } catch (err) {
    if (err instanceof OfflineError) return offlineLogin(code, pin);
    go({ name: "voucher", code: rawCode, pin, error: messageOf(err) });
  }
}

function offlineLogin(code: string, pin: string) {
  if (!router) return;
  const href = loginHref(router, { username: code, password: pin || code, chap: false });
  if (!href) return go({ name: "voucher", code, pin, error: s().unknownError });
  go({ name: "connecting" });
  location.href = href;
}

window.addEventListener("online", () => {
  if (state.screen.name === "offline") void load();
});

if (markStaging()) {
  render();
  void load();
}
