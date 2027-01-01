/**
 * New connection requests from the public: the join form, the private tracking page and paying from
 * it. Nobody is signed in here. The token in /track/<token> is the only key to a request, so it must
 * not reach logs, analytics or other sites.
 */
import { ApiError, isApiError, request } from "@/lib/api";
import { detectHostContext } from "@/lib/tenant-host";
import type { PaymentInstructions, PaymentStatus } from "@/lib/types";

export interface ConnectInfo {
  /** The ISP takes requests from its website, without an invite. */
  enabled: boolean;
  ispName: string;
  supportPhone: string | null;
  payWhen: "after_install" | "before_visit";
}

export interface ConnectInput {
  code?: string;
  planId?: string | null;
  fullName: string;
  phone: string;
  altPhone?: string;
  email?: string;
  area: string;
  lat?: number;
  lng?: number;
  accuracyM?: number;
  /** YYYY-MM-DD, Nairobi. */
  preferredDate?: string;
  notes?: string;
  idempotencyKey: string;
  captchaToken?: string;
}

export type ConnectResult =
  | { outcome: "created"; ref: string; token: string; phoneMasked: string }
  | { outcome: "already_open"; phoneMasked: string };

export type RequestStatus = "new" | "contacted" | "no_coverage" | "booked" | "installed" | "connected" | "cancelled";

export interface TrackStep {
  key: "received" | "contacted" | "booked" | "on_the_way" | "installed" | "paid" | "connected";
  label: string;
  at: string | null;
  state: "done" | "current" | "todo";
}

export interface TrackPayment {
  due: number;
  canPay: boolean;
  prompt: { available: boolean; phoneMasked: string };
  latest: { id: string; status: PaymentStatus; message: string | null } | null;
  gateways: NonNullable<PaymentInstructions["gateways"]>;
  manual: {
    type: "paybill" | "till";
    paybill: string | null;
    tillNumber: string | null;
    accountReference: string | null;
    displayName: string;
  } | null;
  otherMethods: NonNullable<PaymentInstructions["otherMethods"]>;
  banks: PaymentInstructions["banks"];
}

export interface Tracking {
  ref: string;
  firstName: string;
  phoneMasked: string;
  ispName: string;
  supportPhone: string | null;
  planName: string | null;
  price: number | null;
  status: RequestStatus;
  payWhen: "after_install" | "before_visit";
  steps: TrackStep[];
  visit: { start: string; end: string | null; technicianFirstName: string | null } | null;
  closeReason: string | null;
  payment: TrackPayment | null;
  loginUrl: string | null;
}

const TIMEOUT_MS = 30_000;

/** One call that always ends: on a weak network a request can otherwise hang for minutes. */
async function call<T>(path: string, body?: unknown): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await request<T>(path, { method: body === undefined ? "GET" : "POST", body, noRefresh: true, signal: ctrl.signal });
  } catch (e) {
    if (isApiError(e)) throw e;
    throw new ApiError(0, "NETWORK_ERROR", "The server took too long to answer. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}

const trackPath = (token: string, action = "") => `/public/connect/${encodeURIComponent(token)}${action}`;

export const connectApi = {
  info: () => call<ConnectInfo>("/public/connect"),
  send: (input: ConnectInput) => call<ConnectResult>("/public/connect", input),
  track: (token: string) => call<Tracking>(trackPath(token)),
  pay: (token: string, input: { idempotencyKey: string; phone?: string }) =>
    call<{ id: string; status: PaymentStatus; message: string | null }>(trackPath(token, "/pay"), input),
  checkout: (token: string, input: { idempotencyKey: string; provider: string; returnOrigin: string }) =>
    call<{ id: string; checkoutUrl: string }>(trackPath(token, "/checkout"), input),
  sendLoginLink: (token: string) => call<{ sent: true }>(trackPath(token, "/login-link"), {}),
};

/** No answer, or a server fault: the request may still have gone through, so a retry must reuse its key. */
export const answerUnknown = (e: unknown) => !isApiError(e) || e.status === 0 || e.status >= 500 || e.code === "HTTP_408";

// ---------------------------------------------------------------- form

/** "0712 345 678", "+254 712...", "712..." -> "0712345678"; null when it is not a Kenyan mobile number. */
export function cleanPhone(raw: string): string | null {
  const m = raw.replace(/[\s().-]/g, "").match(/^(?:\+?254|0)?([17]\d{8})$/);
  return m ? `0${m[1]}` : null;
}

/** Today in Nairobi plus `days`, as YYYY-MM-DD. Kenya has no clock changes. */
export const nairobiDay = (days = 0, now = Date.now()) => new Date(now + (days * 24 + 3) * 3_600_000).toISOString().slice(0, 10);

export const MAX_DAYS_AHEAD = 60;
export const HELP_ME_CHOOSE = "help";

export interface ConnectForm {
  /** A package id, HELP_ME_CHOOSE, or "" while nothing is picked. */
  plan: string;
  fullName: string;
  phone: string;
  area: string;
  altPhone: string;
  email: string;
  preferredDate: string;
  notes: string;
}
export type ConnectField = keyof ConnectForm;
export type ConnectErrors = Partial<Record<ConnectField, string>>;

/** In the order they appear on the page, so the first wrong one can be focused. */
export const FIELD_ORDER: ConnectField[] = ["plan", "fullName", "phone", "area", "altPhone", "email", "preferredDate", "notes"];

const PHONE_ERROR = "Enter a Kenyan mobile number, like 0712 345 678.";

export function checkForm(f: ConnectForm, now = Date.now()): ConnectErrors {
  const e: ConnectErrors = {};
  if (!f.plan) e.plan = "Pick a package, or choose “Help me choose”.";
  if (f.fullName.trim().length < 2) e.fullName = "Enter your name.";
  if (!cleanPhone(f.phone)) e.phone = PHONE_ERROR;
  if (f.area.trim().length < 2) e.area = "Enter your estate, building or nearest landmark.";
  if (f.altPhone.trim()) {
    const alt = cleanPhone(f.altPhone);
    if (!alt) e.altPhone = PHONE_ERROR;
    else if (alt === cleanPhone(f.phone)) e.altPhone = "This is the same as your first number. Use a different one or leave it empty.";
  }
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = "Check your email. It should look like name@example.com.";
  if (f.preferredDate && (f.preferredDate < nairobiDay(0, now) || f.preferredDate > nairobiDay(MAX_DAYS_AHEAD, now)))
    e.preferredDate = `Pick a day from today up to ${MAX_DAYS_AHEAD} days ahead.`;
  return e;
}

/** The server's own field messages, for checks this page doesn't make. */
export function serverFieldErrors(err: unknown): ConnectErrors {
  if (!isApiError(err) || !Array.isArray(err.details)) return {};
  const out: ConnectErrors = {};
  for (const d of err.details as { path?: unknown; message?: unknown }[]) {
    const name = String(Array.isArray(d?.path) ? d.path[0] : d?.path ?? "");
    const field = (name === "planId" ? "plan" : name) as ConnectField;
    if (FIELD_ORDER.includes(field) && typeof d?.message === "string") out[field] ??= d.message;
  }
  return out;
}

// ---------------------------------------------------------------- payment

export const isOpenPayment = (s: PaymentStatus | undefined) => s === "pending" || s === "processing";

export const kes = (amount: number) => `KES ${amount.toLocaleString("en-KE")}`;

/** What already came in, when only part of the price was paid. */
export const paidSoFar = (t: Pick<Tracking, "price" | "payment">) =>
  t.price && t.payment && t.payment.due > 0 && t.payment.due < t.price ? t.price - t.payment.due : 0;

/** Money came in but the page still asks for the full price: the server is about to count it. */
export const isSettling = (t: Pick<Tracking, "price" | "payment">) =>
  t.payment?.latest?.status === "success" && t.price !== null && t.payment.due >= t.price;

/** How often the tracking page asks again; false when nothing more will change. */
export function pollEvery(t: Tracking | undefined): number | false {
  if (!t) return 25_000;
  if (t.status === "connected" || t.status === "cancelled") return false;
  const latest = t.payment?.latest;
  if (isSettling(t)) return 5_000;
  if (!isOpenPayment(latest?.status)) return 25_000;
  // A card page can stay open for two hours; a prompt is over in minutes.
  return checkoutBack(latest!.id) ? 10_000 : 3_000;
}

// ---------------------------------------------------------------- links

/** `?tenant=` where the ISP has no address of its own, so a link still opens the right ISP later. */
export function tenantQuery(): string {
  const ctx = detectHostContext();
  return ctx.kind === "dev" && ctx.slug ? `?tenant=${encodeURIComponent(ctx.slug)}` : "";
}

export const trackHref = (token: string) => `/track/${encodeURIComponent(token)}${tenantQuery()}`;

/** A page of this site from the server, never another site. */
export const ownPath = (url: string | null | undefined) => (url && /^\/(?![/\\])/.test(url) ? url : null);

/**
 * A card or wallet page sends people back to /pay/return with only the payment id. This device
 * remembers which tracking page that payment belongs to, for as long as a checkout can stay open.
 */
const BACK_KEY = "netport-pay-back";
const BACK_MS = 2 * 3_600_000;

export function rememberCheckout(paymentId: string, to: string) {
  try {
    localStorage.setItem(BACK_KEY, JSON.stringify({ id: paymentId, to, until: Date.now() + BACK_MS }));
  } catch {
    /* storage blocked: the SMS link still works */
  }
}

/** The tracking page a checkout was started from, if it was started on this device. */
export function checkoutBack(paymentId: string): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(BACK_KEY) ?? "null") as { id: string; to: string; until: number } | null;
    if (v && v.until <= Date.now()) localStorage.removeItem(BACK_KEY);
    else if (v?.id === paymentId) return ownPath(v.to);
  } catch {
    /* storage blocked or not ours */
  }
  return null;
}
