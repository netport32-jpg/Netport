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
import { useAuth } from "@/stores/auth";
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
    });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK_ERROR", "Can't reach the server. Check your connection and try again.");
  }
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await send(path, opts, useAuth.getState().session?.accessToken ?? null);
  if (res.status === 401 && !opts.noRefresh && useAuth.getState().session) {
    const refreshed = await refreshSession();
    if (refreshed) res = await send(path, opts, refreshed.accessToken);
  }
  if (!res.ok) {
    let err = await toApiError(res);
    if (res.status === 403 && err.code === "STEP_UP_REQUIRED" && !opts.noStepUp && (await askStepUp())) {
      res = await send(path, opts, useAuth.getState().session?.accessToken ?? null);
      if (res.ok) return parse<T>(res, opts);
      err = await toApiError(res);
    }
    if (res.status === 401 && !opts.noRefresh) useAuth.getState().clear();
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
  let res = await send(path, opts, useAuth.getState().session?.accessToken ?? null);
  if (res.status === 401 && useAuth.getState().session) {
    const refreshed = await refreshSession();
    if (refreshed) res = await send(path, opts, refreshed.accessToken);
  }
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

let refreshing: Promise<Session | null> | null = null;

/** Single-flight refresh using the httpOnly cookie. Resolves null (and clears the session) if it fails. */
export function refreshSession(): Promise<Session | null> {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const res = await send("/auth/refresh", { method: "POST", body: {} }, null);
        if (!res.ok) {
          useAuth.getState().clear();
          return null;
        }
        const s = (await res.json()) as Session;
        useAuth.getState().login(s);
        return s;
      } catch {
        return null;
      } finally {
        setTimeout(() => (refreshing = null), 0);
      }
    })();
  }
  return refreshing;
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
  const s = await refreshSession();
  if (!s) useAuth.getState().clear();
}

/** Proactively refresh shortly before the access token expires. */
let timer: ReturnType<typeof setTimeout> | null = null;
useAuth.subscribe((state) => {
  if (timer) clearTimeout(timer);
  timer = null;
  const exp = state.session?.expiresAt ? new Date(state.session.expiresAt).getTime() : 0;
  if (!exp) return;
  const wait = Math.max(5_000, exp - Date.now() - 60_000);
  timer = setTimeout(() => void refreshSession(), wait);
});

export async function logout(): Promise<void> {
  try {
    await request("/auth/logout", { method: "POST", body: {}, noRefresh: true });
  } catch {
    /* the local session is cleared regardless */
  }
  useAuth.getState().clear();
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
export const subscriberLogin = (identifier: string, password: string) =>
  authPost<Session>("/auth/subscriber/login", { identifier, password });
export const subscriberForgotPassword = (identifier: string) =>
  authPost<{ success: true; message: string }>("/auth/subscriber/forgot-password", { identifier });
export const subscriberResetPassword = (token: string, password: string) =>
  authPost<{ success: true }>("/auth/subscriber/reset-password", { token, password });
export const subscriberSetPassword = (token: string, password: string) =>
  authPost<Session>("/auth/subscriber/set-password", { token, password });

/** Reseller (Wi-Fi voucher seller) sign-in: phone + password; tenant from X-Tenant-Slug / Host. */
export const resellerLogin = (phone: string, password: string) => authPost<Session>("/auth/reseller/login", { phone, password });

/** Subscriber OTP (only when tenant auth.otpLogin is on). */
export const requestOtp = (identifier: string) => authPost<OtpRequestResult>("/auth/otp/request", { identifier });
export const verifyOtp = (identifier: string, code: string) => authPost<Session>("/auth/otp/verify", { identifier, code });

/** Public captcha config for staff/platform login widgets. */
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
export const getMyPlanChangeQuote = (planId: string) =>
  api.get<PlanChangeQuote>(`/me/plan-change/quote?planId=${encodeURIComponent(planId)}`);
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
  /** Top-up without an invoice; becomes account credit. */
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
