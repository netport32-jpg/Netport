/**
 * HTTP client: the single seam between the UI and the NetPort API.
 *
 * Conventions (see docs/API.md):
 * - Access token lives in memory only (Zustand store). The refresh token is an httpOnly
 *   cookie scoped to /auth; `bootstrapSession()` restores a session on page load.
 * - Lists come back as `{ data, meta }`; singles are plain objects. Use `api.list()` or
 *   `api.page()` for list endpoints.
 * - Errors are thrown as `ApiError` with a stable machine `code` (e.g. `MISSING_PERMISSION`).
 * - The tenant for *unauthenticated* calls (subscriber OTP login, branding) is sent as
 *   `X-Tenant-Slug` and/or `X-Tenant-Host` (browser hostname for custom domains).
 *   Once signed in, the server uses the tenant inside the JWT and ignores them.
 */
import { personOf, useAuth } from "@/stores/auth";
import { stopDeviceNotifications } from "@/lib/device-notifications";
import { detectHostContext, syncTenantSlug } from "@/lib/tenant-host";
import type {
  Customer,
  CustomerRouterView,
  NotificationItem,
  Page,
  Payment,
  PaymentInstructions,
  Plan,
  PublicTenant,
  Session,
  SignInResult,
  Subscription,
  PlanChangeQuote,
  Ticket,
} from "./types";

export const API_BASE = (import.meta.env.VITE_API_URL ?? import.meta.env.VITE_API_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId?: string;
  readonly retryAfter?: number;
  constructor(status: number, code: string, message: string, extra: { details?: unknown; requestId?: string; retryAfter?: number } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = extra.details;
    this.requestId = extra.requestId;
    this.retryAfter = extra.retryAfter;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** Human-readable message for toasts. */
export function errorMessage(e: unknown, fallback = "Something went wrong. Please try again."): string {
  if (e instanceof ApiError) {
    // Validation failures: the field messages say what to fix; the summary does not.
    if (e.code === "VALIDATION_FAILED" && Array.isArray(e.details)) {
      const msgs = [...new Set((e.details as { message?: unknown }[]).map((d) => d?.message).filter((m): m is string => typeof m === "string" && !!m))];
      if (msgs.length) return msgs.slice(0, 3).join("; ");
    }
    return e.message || fallback;
  }
  if (e instanceof Error && e.message) return e.message;
  return fallback;
}

// ---------------------------------------------------------------- tenant resolution

/**
 * Tenant slug for public/unauthenticated calls.
 * Prefer host context (subdomain / remembered custom-domain slug / localhost ?tenant).
 * Subscribers never type a slug on a branded surface — see LoginPage.
 */
export function currentTenantSlug(): string | null {
  const s = useAuth.getState().session;
  if (s?.tenant?.slug) return s.tenant.slug;
  if (typeof window === "undefined") return null;

  const ctx = detectHostContext();
  const sync = syncTenantSlug(ctx);
  if (sync) {
    if (ctx.kind === "dev" || ctx.kind === "tenant_subdomain") {
      sessionStorage.setItem("np_tenant", sync);
    }
    return sync;
  }

  // Custom domain: slug may already have been resolved and cached this tab.
  if (ctx.kind === "custom_domain") {
    const remembered = sessionStorage.getItem("np_tenant");
    if (remembered) return remembered;
  }

  return null;
}

/** Browser hostname for `X-Tenant-Host` (custom domain → tenant on the API). */
export function currentTenantHost(): string | null {
  if (typeof window === "undefined") return null;
  const host = window.location.hostname.toLowerCase();
  if (!host || host === "localhost" || host === "127.0.0.1") return null;
  return host;
}

export function rememberTenantSlug(slug: string | null) {
  if (slug) sessionStorage.setItem("np_tenant", slug);
  else sessionStorage.removeItem("np_tenant");
}

// ---------------------------------------------------------------- core request

type Query = Record<string, string | number | boolean | null | undefined>;

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  /** When set, sends multipart body and omits JSON Content-Type. */
  formData?: FormData;
  query?: Query;
  headers?: Record<string, string>;
  /** Skip the automatic refresh-and-retry on 401 (used by auth endpoints). */
  noRefresh?: boolean;
  /** Return the raw text body (CSV exports). */
  text?: boolean;
  /** Return the body as a Blob (private images behind auth). */
  blob?: boolean;
  signal?: AbortSignal;
  /** Finish sending even if the page is closed. */
  keepalive?: boolean;
  /** Don't open the step-up prompt on STEP_UP_REQUIRED (the step-up calls themselves). */
  noStepUp?: boolean;
}

/**
 * Sensitive actions answer 403 STEP_UP_REQUIRED when the second factor is older than five
 * minutes. A mounted prompt registers here; the request is retried once if the user confirms.
 */
type StepUpHandler = () => Promise<boolean>;
let stepUpHandler: StepUpHandler | null = null;
let stepUpInFlight: Promise<boolean> | null = null;
export function setStepUpHandler(fn: StepUpHandler | null) {
  stepUpHandler = fn;
}
function askStepUp(): Promise<boolean> {
  if (!stepUpHandler) return Promise.resolve(false);
  // Requests that fail while the prompt is open share it; later ones ask afresh.
  stepUpInFlight ??= stepUpHandler().finally(() => {
    stepUpInFlight = null;
  });
  return stepUpInFlight;
}

function buildUrl(path: string, query?: Query) {
  const url = new URL(`${API_BASE}${path.startsWith("/") ? path : `/${path}`}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  return url.toString();
}

async function toApiError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as
    | { statusCode?: number; error?: string; message?: string | string[]; details?: unknown; requestId?: string }
    | null;
  const retryAfter = Number(res.headers.get("Retry-After")) || undefined;
  const message = Array.isArray(body?.message) ? body!.message.join(", ") : body?.message ?? res.statusText;
  return new ApiError(res.status, body?.error ?? `HTTP_${res.status}`, message, {
    details: body?.details,
    requestId: body?.requestId ?? res.headers.get("X-Request-Id") ?? undefined,
    retryAfter,
  });
}

async function send(path: string, opts: RequestOptions, token: string | null): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json", ...(opts.headers ?? {}) };
  if (opts.formData === undefined && opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const slug = currentTenantSlug();
  if (slug) headers["X-Tenant-Slug"] = slug;
  const tenantHost = currentTenantHost();
  if (tenantHost) headers["X-Tenant-Host"] = tenantHost;
  try {
    return await fetch(buildUrl(path, opts.query), {
      method: opts.method ?? "GET",
      headers,
      body: opts.formData ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      credentials: "include",
      signal: opts.signal,
      keepalive: opts.keepalive,
    });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK_ERROR", "Can't reach the server. Check your connection and try again.");
  }
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  // A sign-out still on its way would clear the cookie of the sign-in that follows it.
  if (opts.noRefresh && opts.method === "POST" && signOutUnfinished()) await finishSignOut();
  let res = await sendSignedIn(path, opts);
  if (!res.ok) {
    let err = await toApiError(res);
    if (res.status === 403 && err.code === "STEP_UP_REQUIRED" && !opts.noStepUp && (await askStepUp())) {
      res = await send(path, opts, useAuth.getState().session?.accessToken ?? null);
      if (res.ok) return parse<T>(res, opts);
      err = await toApiError(res);
    }
    if (err.code === "ACCOUNT_DISABLED" && !opts.noRefresh) useAuth.getState().clear();
    // Suspended for not paying while the app was open: the new session shows the page to pay.
    if (err.code === "PAY_ONLY" && currentSession() && !currentSession()!.payOnly) void renew();
    throw err;
  }
  return parse<T>(res, opts);
}

async function parse<T>(res: Response, opts: RequestOptions): Promise<T> {
  if (res.status === 204) return undefined as T;
  if (opts.text) return (await res.text()) as T;
  if (opts.blob) return (await res.blob()) as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: Query, init?: Omit<RequestOptions, "method" | "query">) => request<T>(path, { ...init, query }),
  post: <T>(path: string, body?: unknown, init?: Omit<RequestOptions, "method" | "body">) =>
    request<T>(path, { ...init, method: "POST", body: body ?? {} }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: "PATCH", body: body ?? {} }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: "PUT", body: body ?? {} }),
  del: <T = { success: true }>(path: string) => request<T>(path, { method: "DELETE" }),
  /** Multipart upload (do not set Content-Type — browser sets boundary). */
  upload: <T>(path: string, formData: FormData) => request<T>(path, { method: "POST", formData }),
  /** GET a paged list and return the whole envelope. */
  page: <T>(path: string, query?: Query) => request<Page<T>>(path, { query }),
  /** GET a list endpoint and return just the rows (first page, up to `limit`). */
  list: async <T>(path: string, query?: Query) => (await request<Page<T>>(path, { query: { limit: 100, ...query } })).data,
  text: (path: string, query?: Query) => request<string>(path, { query, text: true }),
  blob: (path: string) => request<Blob>(path, { blob: true }),
};

/**
 * Opens a long-lived GET (server-sent events) with the same sign-in as other calls, refreshing
 * the session once if it expired. Returns the response; the caller reads `body`.
 */
export async function openStream(path: string, signal: AbortSignal): Promise<Response> {
  const opts: RequestOptions = { signal, headers: { Accept: "text/event-stream" } };
  const res = await sendSignedIn(path, opts);
  if (!res.ok) throw await toApiError(res);
  return res;
}

/** Stable per-attempt key for POSTs that must not be applied twice (payments, Wi-Fi changes). */
export const newIdempotencyKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Triggers a browser download for a CSV string. */
export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- session lifecycle

/**
 * How asking for a new access token ended. Only `over` is a sign-out: the server said the session
 * has ended. With no answer, or a fault, the session is kept and asked for again.
 */
type Renewal = { session: Session } | { over: true } | { failed: ApiError };

const RENEWAL_TIMEOUT_MS = 30_000;
const SIGN_OUT_TIMEOUT_MS = 10_000;
const RETRY_MS = 30_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const currentSession = () => useAuth.getState().session;

/** Runs `fn` with a signal that ends it after `ms`: a request that never answers must not block the others. */
async function within<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

/** One tab at a time (the installed app counts as one), where the browser supports it. */
const oneTabAtATime = <T>(fn: () => Promise<T>): Promise<T> =>
  typeof navigator !== "undefined" && navigator.locks ? (navigator.locks.request("netport-session", fn) as Promise<T>) : fn();

/** A tab that renewed gives the others the new session, as the token they hold no longer works. */
const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("netport-session");
tabs?.addEventListener("message", (e: MessageEvent<Session>) => {
  const mine = currentSession();
  // A support visit exists in its own tab only.
  if (mine && !mine.support) useAuth.getState().login(e.data);
});

/** Goes up at every sign-out, so an answer to something asked before it is ignored. */
let signOuts = 0;
let renewing: Promise<Renewal> | null = null;

/** Single-flight renewal using the httpOnly cookie. */
function renew(): Promise<Renewal> {
  const held = currentSession()?.accessToken;
  renewing ??= oneTabAtATime(() => askForSession(held, signOuts)).finally(() => {
    renewing = null;
  });
  return renewing;
}

async function askForSession(held: string | undefined, asOf: number): Promise<Renewal> {
  for (let attempt = 1; ; attempt++) {
    // Another tab may have renewed while this one waited for its turn.
    const now = currentSession();
    if (now && now.accessToken !== held) return { session: now };
    if (signOuts !== asOf || signOutUnfinished()) return { over: true };
    let err: ApiError;
    try {
      const answer = await within(RENEWAL_TIMEOUT_MS, async (signal) => {
        const res = await send("/auth/refresh", { method: "POST", body: {}, signal }, null);
        return res.ok ? ((await res.json()) as Session) : toApiError(res);
      });
      if (signOuts !== asOf) return { over: true };
      if (!(answer instanceof ApiError)) {
        useAuth.getState().login(answer);
        tabs?.postMessage(answer);
        return { session: answer };
      }
      err = answer;
    } catch (e) {
      // Timed out, cut off, or answered by something that is not the API (a Wi-Fi login page).
      return { failed: isApiError(e) ? e : new ApiError(0, "NETWORK_ERROR", "Can't reach the server. Check your connection and try again.") };
    }
    // Another tab renewed at the same moment: the browser has the newer cookie by now.
    if (err.code === "REFRESH_RACE") {
      if (attempt >= 4) return { failed: err };
      await sleep(250 * attempt);
      continue;
    }
    if (err.status !== 401) return { failed: err };
    useAuth.getState().clear(err.code === "SESSION_IDLE" ? "idle" : err.code === "SESSION_TOO_LONG" ? "max" : err.code === "ACCOUNT_SUSPENDED" ? "suspended" : undefined);
    return { over: true };
  }
}

/** A new session from the cookie. Null when there is none, or when the server can't be asked now (the session is kept). */
export async function refreshSession(): Promise<Session | null> {
  const r = await renew();
  return "session" in r ? r.session : null;
}

/** Answers that refuse the access token. Other 401s are about what was sent (a wrong code or password). */
const TOKEN_REFUSED = new Set(["UNAUTHORIZED", "TOKEN_EXPIRED", "INVALID_TOKEN", "SESSION_REVOKED", "ACCOUNT_DISABLED", "SUPPORT_ACCESS_ENDED", "HTTP_401"]);

/** Sends as the signed-in person; if the access token is refused, renews it and sends once more. */
async function sendSignedIn(path: string, opts: RequestOptions): Promise<Response> {
  const before = currentSession();
  const res = await send(path, opts, before?.accessToken ?? null);
  if (res.status !== 401 || opts.noRefresh || !before) return res;
  if (!TOKEN_REFUSED.has((await toApiError(res.clone())).code)) return res;
  let next = currentSession();
  if (next?.accessToken === before.accessToken) {
    const r = await renew();
    if ("failed" in r) throw r.failed;
    next = "session" in r ? r.session : null;
  }
  // Someone else may have signed in on this browser: never repeat a request as another person.
  if (!next || personOf(next) !== personOf(before)) return res;
  return send(path, opts, next.accessToken);
}

/** Called once on app start: restores the session from the refresh cookie, if any. */
export async function bootstrapSession(): Promise<void> {
  const st = useAuth.getState();
  if (st.status !== "unknown") return;
  st.setStatus("loading");
  // One-time purge of mock-era localStorage (tokens, seeded tables). Session lives in memory + httpOnly cookie.
  if (!localStorage.getItem("np_cleared_v1")) {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("np_") || k.startsWith("np-")) localStorage.removeItem(k);
    }
    localStorage.setItem("np_cleared_v1", "1");
  }
  // Signed out before, but the server has not heard: finish that, and don't use the old session.
  if (signOutUnfinished()) {
    st.clear();
    void finishSignOut();
    return;
  }
  await restoreSession();
}

let restoreTimer: ReturnType<typeof setTimeout> | undefined;
let restoreWait = 2_000;

/** Asks for the session until the server answers either way. */
export async function restoreSession(): Promise<void> {
  clearTimeout(restoreTimer);
  const r = await renew();
  if (!("failed" in r)) {
    // Another tab signed out while this one was asking.
    if ("over" in r && !currentSession()) useAuth.getState().clear();
    return;
  }
  const { status, setStatus } = useAuth.getState();
  if (status !== "loading" && status !== "unreachable") return;
  setStatus("unreachable");
  clearTimeout(restoreTimer);
  restoreTimer = setTimeout(() => useAuth.getState().status === "unreachable" && void restoreSession(), restoreWait);
  restoreWait = Math.min(restoreWait * 2, RETRY_MS);
}

/** How long a new token lasts. Both times are the server's, so a wrong clock on this device doesn't matter. */
function lifetimeOf(s: Session): number {
  try {
    const { iat, exp } = JSON.parse(atob(s.accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { iat: number; exp: number };
    if (exp > iat) return (exp - iat) * 1000;
  } catch {
    /* not a token we can read */
  }
  return new Date(s.expiresAt).getTime() - Date.now();
}

/** Proactively refresh shortly before the access token expires. */
let timer: ReturnType<typeof setTimeout> | undefined;
function renewIn(ms: number) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const r = await renew();
    if ("failed" in r && currentSession()) renewIn(RETRY_MS);
  }, Math.min(Math.max(5_000, ms), MAX_TIMER_MS));
}
useAuth.subscribe((state, prev) => {
  if (state.session === prev.session) return;
  clearTimeout(timer);
  if (!state.session) return;
  // A sign-in replaces the cookie, so there is nothing left to finish.
  if (signOutUnfinished()) setSignOutUnfinished(false);
  renewIn(lifetimeOf(state.session) - 60_000);
});

// ---------------------------------------------------------------- signing out

/** Kept on the device while a sign-out has not reached the server. Writing it also tells the other tabs. */
const SIGN_OUT_KEY = "netport-signed-out";
/** Stands in when the browser cannot store it (blocked or full). */
let unfinishedHere = false;

function signOutUnfinished(): boolean {
  try {
    return unfinishedHere || localStorage.getItem(SIGN_OUT_KEY) !== null;
  } catch {
    return unfinishedHere;
  }
}
function setSignOutUnfinished(on: boolean) {
  unfinishedHere = false;
  try {
    if (on) localStorage.setItem(SIGN_OUT_KEY, String(Date.now()));
    else localStorage.removeItem(SIGN_OUT_KEY);
  } catch {
    unfinishedHere = on;
  }
  if (!on) useAuth.setState({ signOutPending: false });
}

function forgetSession() {
  signOuts++;
  useAuth.getState().clear();
}

/**
 * Signs out on this device at once, in every tab, and then on the server. Without a connection the
 * server is told as soon as it can be reached, also after the app was closed; until then this
 * device doesn't use the session (`signOutPending` tells the person).
 */
export async function logout(): Promise<void> {
  const customer = currentSession()?.role === "subscriber";
  setSignOutUnfinished(true);
  forgetSession();
  if (customer) void stopDeviceNotifications();
  void finishSignOut();
}

let finishing: Promise<void> | null = null;
let finishTimer: ReturnType<typeof setTimeout> | undefined;

function finishSignOut(): Promise<void> {
  finishing ??= oneTabAtATime(async () => {
    clearTimeout(finishTimer);
    // Another tab finished it while this one waited; asking again could end a sign-in made since.
    if (!signOutUnfinished()) return useAuth.setState({ signOutPending: false });
    try {
      const res = await within(SIGN_OUT_TIMEOUT_MS, (signal) => send("/auth/logout", { method: "POST", body: {}, keepalive: true, signal }, null));
      if (!res.ok) throw await toApiError(res);
      setSignOutUnfinished(false);
    } catch {
      useAuth.setState({ signOutPending: true });
      finishTimer = setTimeout(() => signOutUnfinished() && void finishSignOut(), RETRY_MS);
    }
  }).finally(() => {
    finishing = null;
  });
  return finishing;
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    if (signOutUnfinished()) void finishSignOut();
    else if (useAuth.getState().status === "unreachable") void restoreSession();
  });
  window.addEventListener("storage", (e) => {
    if (e.key !== SIGN_OUT_KEY) return;
    if (e.newValue) forgetSession();
    else useAuth.setState({ signOutPending: false });
  });
}

// ---------------------------------------------------------------- auth endpoints

export interface OtpRequestResult {
  sent: boolean;
  channel: "sms" | "email";
  /** Always null — never treat as an existence / delivery signal. */
  destinationHint: null;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

export interface CaptchaConfig {
  enabled: boolean;
  siteKey: string | null;
  provider: "none" | "turnstile";
}

const authPost = <T>(path: string, body: unknown) => request<T>(path, { method: "POST", body, noRefresh: true });

/** Subscriber password login (tenant from X-Tenant-Slug / Host). */
export const subscriberLogin = (identifier: string, password: string, captchaToken?: string) =>
  authPost<Session>("/auth/subscriber/login", { identifier, password, ...(captchaToken ? { captchaToken } : {}) });
export const subscriberForgotPassword = (identifier: string) =>
  authPost<{ success: true; message: string }>("/auth/subscriber/forgot-password", { identifier });
export const subscriberResetPassword = (token: string, password: string) =>
  authPost<{ success: true }>("/auth/subscriber/reset-password", { token, password });
export const subscriberSetPassword = (token: string, password: string) =>
  authPost<Session>("/auth/subscriber/set-password", { token, password });

/** Reseller (Wi-Fi voucher seller) sign-in: phone + password; tenant from X-Tenant-Slug / Host. */
export const resellerLogin = (phone: string, password: string) => authPost<Session>("/auth/reseller/login", { phone, password });

/** Subscriber OTP (only when tenant auth.otpLogin is on). */
export const requestOtp = (identifier: string, captchaToken?: string) =>
  authPost<OtpRequestResult>("/auth/otp/request", { identifier, ...(captchaToken ? { captchaToken } : {}) });
export const verifyOtp = (identifier: string, code: string) => authPost<Session>("/auth/otp/verify", { identifier, code });

/** Whether this address shows the robot check. */
export const getCaptchaConfig = () => request<CaptchaConfig>("/auth/captcha", { noRefresh: true });

/** ISP staff (tenant via `tenantSlug` or X-Tenant-Slug). */
export const staffLogin = (email: string, password: string, tenantSlug?: string, captchaToken?: string) =>
  authPost<SignInResult>("/auth/staff/login", {
    email,
    password,
    ...(tenantSlug ? { tenantSlug } : {}),
    ...(captchaToken ? { captchaToken } : {}),
  });
export const platformLogin = (email: string, password: string, captchaToken?: string) =>
  authPost<SignInResult>("/auth/platform/login", { email, password, ...(captchaToken ? { captchaToken } : {}) });

export const describeInvite = (token: string) =>
  request<{ email: string; principalType: "staff" | "platform_owner"; workspaceName: string; expiresAt: string }>(
    `/auth/invites/${encodeURIComponent(token)}`,
    { noRefresh: true },
  );
export const acceptInvite = (token: string, password: string, fullName?: string) =>
  authPost<SignInResult>("/auth/invites/accept", { token, password, ...(fullName ? { fullName } : {}) });
export const forgotPassword = (email: string, principal: "staff" | "platform_owner", tenantSlug?: string) =>
  authPost<{ success: true; message: string }>("/auth/password/forgot", { email, principal, ...(tenantSlug ? { tenantSlug } : {}) });
export const resetPassword = (token: string, password: string) => authPost<{ success: true }>("/auth/password/reset", { token, password });
export const changePassword = (currentPassword: string, newPassword: string) =>
  api.post<{ success: true }>("/auth/password/change", { currentPassword, newPassword });
export const verifyEmail = (token: string) => authPost<{ verified: true; tenantSlug: string | null }>("/auth/email/verify", { token });
export const resendVerification = (email: string, tenantSlug?: string) =>
  authPost<{ success: true }>("/auth/email/resend", { email, ...(tenantSlug ? { tenantSlug } : {}) });

export interface SignupInput {
  companyName: string;
  slug: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone: string;
  password: string;
  country?: string;
  captchaToken?: string;
  acceptTerms: true;
}
export const signupIsp = (input: SignupInput) =>
  authPost<{ tenantId: string; slug: string; status: "trial"; portalUrl: string; verificationRequired: true }>("/onboarding/signup", input);
export const checkSlug = (slug: string) =>
  request<{ slug: string; available: boolean; reason?: string }>("/onboarding/slug-availability", { query: { slug }, noRefresh: true });

// ---------------------------------------------------------------- public tenant

export const getPublicTenant = () => request<PublicTenant>("/public/tenant-branding", { noRefresh: true });
export const listPublicPlans = async () => (await request<Page<Plan>>("/public/plans", { noRefresh: true })).data;

// ---------------------------------------------------------------- subscriber (/me)

export const getMe = () => api.get<Customer>("/me");
export const updateMe = (patch: Partial<Pick<Customer, "fullName" | "email" | "marketingConsent">>) => api.patch<Customer>("/me", patch);
/** `subscription` is null until the subscriber has chosen a plan. */
export const getMySubscription = async () => (await api.get<{ subscription: Subscription | null }>("/me/subscription")).subscription;
export const setAutoRenew = (autoRenew: boolean) => api.patch<{ subscription: Subscription | null }>("/me/subscription", { autoRenew });
export const getMyPlanChangeQuote = (planId: string, voucherCode?: string) =>
  api.get<PlanChangeQuote>(`/me/plan-change/quote?planId=${encodeURIComponent(planId)}${voucherCode ? `&voucherCode=${encodeURIComponent(voucherCode)}` : ""}`);
export const cancelMyPlanChange = () =>
  api.post<{ refunded: number; subscription: Subscription | null }>("/me/plan-change/cancel");
export const listPlans = () => api.list<Plan>("/plans");
export const getPaymentInstructions = () => api.get<PaymentInstructions>("/me/payment-instructions");
export const listMyPayments = () => api.list<Payment>("/me/payments");
export const listMyInvoices = () => api.list<import("./types").Invoice>("/me/invoices");
export const getMyCredit = () => api.get<{ balance: number; entries: { id: string; kind: string; amount: number; note: string | null; createdAt: string }[] }>("/me/credit");

export interface InitiatePaymentInput {
  idempotencyKey: string;
  planId?: string;
  invoiceId?: string;
  /** Alone: a top-up. With a package: pay this much now instead of all that is left. */
  amount?: number;
  phone?: string;
  voucherCode?: string;
  /** Staff only. */
  customerId?: string;
}
/** Starts an M-Pesa STK push. Poll `getPaymentStatus` until status leaves pending/processing. */
export const initiatePayment = (input: InitiatePaymentInput) => api.post<Payment>("/payments/initiate", input);
export const getPaymentStatus = (id: string) => api.get<Payment>(`/payments/${id}`);
/** Dev only (MPESA_DRIVER=mock): simulate Safaricom's callback for a processing STK payment. */
export const devSimulatePayment = (id: string, outcome: "success" | "cancelled" = "success", amount?: number) =>
  api.post<Payment>(`/payments/${id}/dev-simulate`, { outcome, ...(amount ? { amount } : {}) });
/** "I paid but it hasn't reflected": submit an M-Pesa code or bank reference for staff approval. */
/** Online checkout (card, PayPal...): returns the provider page to send the customer to. */
export const startCheckout = (input: { provider: string; idempotencyKey: string; planId?: string; invoiceId?: string; amount?: number; voucherCode?: string; returnOrigin: string }) =>
  api.post<Payment & { checkoutUrl?: string }>("/payments/checkout", input);
export const verifyCheckout = (paymentId: string) => api.post<{ status: Payment["status"]; amount: number | null }>(`/public/checkout/${paymentId}/verify`);

export const claimPayment = (input: { provider: "mpesa" | "bank" | "other"; methodId?: string; reference: string; amount: number; paidAt?: string; invoiceId?: string; note?: string }) =>
  api.post<Payment>("/me/payments/claim", input);

export const listNotifications = async () => (await api.page<NotificationItem>("/me/notifications", { limit: 50 })).data;
export const markNotificationRead = (id: string) => api.post<{ success: true }>(`/me/notifications/${id}/read`);
export const markAllNotificationsRead = () => api.post<{ success: true; count: number }>("/me/notifications/read-all");

/** Prefer `createMyTicket` / `listMyTickets` from portal-api (category + template required). */
export const listTickets = () => api.list<Ticket>("/me/tickets");

export const getMyRouter = () => api.get<CustomerRouterView>("/me/router");
