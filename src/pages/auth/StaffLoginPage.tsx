import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import {
  currentTenantSlug,
  errorMessage,
  getCaptchaConfig,
  isApiError,
  platformLogin,
  rememberTenantSlug,
  resendVerification,
  staffLogin,
} from "@/lib/api";
import { landingFor, useAuth } from "@/stores/auth";
import { isSignInStep, type Session, type SignInStep } from "@/lib/types";
import { SignInSteps } from "@/components/auth/SignInSteps";
import { detectHostContext, isTenantSurface } from "@/lib/tenant-host";
import { safeRedirect } from "@/components/auth/guards";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { AuthHeading, Field, FormError, SubmitButton } from "./shared";

const viteCaptchaSiteKey = (import.meta.env.VITE_CAPTCHA_SITE_KEY as string | undefined)?.trim() || null;

/**
 * Email-first sign-in for ISP staff (`variant="staff"`) and NetPort platform owners
 * (`variant="platform"`): the workspace is found from the email, then the second step runs.
 */
export default function StaffLoginPage({ variant = "staff" }: { variant?: "staff" | "platform" }) {
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const login = useAuth((s) => s.login);
  const isPlatform = variant === "platform";
  const hostCtx = detectHostContext();
  const hostSlug = currentTenantSlug();
  const onTenantHost = isTenantSurface(hostCtx);
  // Deep link from invite email: /auth/staff?tenant={slug} (marketing host) or tenant subdomain.
  const queryTenant = new URLSearchParams(location.search).get("tenant")?.toLowerCase() ?? null;
  const initialSlug =
    hostSlug ??
    (queryTenant && /^[a-z0-9-]{2,40}$/.test(queryTenant) ? queryTenant : null);
  const [next, setNext] = useState<SignInStep | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [captchaEnabled, setCaptchaEnabled] = useState(false);
  const [captchaSiteKey, setCaptchaSiteKey] = useState<string | null>(viteCaptchaSiteKey);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  useEffect(() => {
    if (queryTenant && /^[a-z0-9-]{2,40}$/.test(queryTenant)) rememberTenantSlug(queryTenant);
  }, [queryTenant]);

  useEffect(() => {
    let cancelled = false;
    void getCaptchaConfig()
      .then((cfg) => {
        if (cancelled) return;
        setCaptchaEnabled(cfg.enabled && cfg.provider === "turnstile");
        setCaptchaSiteKey(cfg.siteKey || viteCaptchaSiteKey);
      })
      .catch(() => {
        /* keep vite fallback; captcha optional until API is up */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onCaptchaToken = useCallback((token: string | null) => setCaptchaToken(token), []);

  /** Known only on a tenant host or from an invite deep link; otherwise the email finds it. */
  const slug = initialSlug ?? undefined;
  const needCaptcha = captchaEnabled && !!captchaSiteKey;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setUnverified(false);
    if (!email || !password) return setError("Enter your email and password");
    if (needCaptcha && !captchaToken) return setError("Complete the captcha and try again");
    setBusy(true);
    try {
      const result = isPlatform
        ? await platformLogin(email.trim(), password, captchaToken ?? undefined)
        : await staffLogin(email.trim(), password, slug, captchaToken ?? undefined);
      setPassword("");
      if (isSignInStep(result)) setNext(result);
      else finish(result);
    } catch (err) {
      if (isApiError(err) && err.code === "EMAIL_NOT_VERIFIED") setUnverified(true);
      setError(errorMessage(err, "Invalid email or password"));
      setCaptchaToken(null);
    } finally {
      setBusy(false);
    }
  };

  const finish = (session: Session) => {
    if (session.tenant) rememberTenantSlug(session.tenant.slug);
    login(session);
    navigate(safeRedirect(session.role, from, landingFor(session)), { replace: true });
  };

  if (next) {
    return (
      <SignInSteps
        initial={next}
        onSession={finish}
        onRestart={(reason) => {
          setNext(null);
          setCaptchaToken(null);
          setError(reason ?? null);
        }}
      />
    );
  }

  const onResend = async () => {
    await resendVerification(email.trim(), slug).catch(() => undefined);
    setError("If the account exists, a new verification link has been sent.");
    setUnverified(false);
  };

  return (
    <section className="space-y-8">
      <AuthHeading
        title={isPlatform ? "NetPort platform sign in" : onTenantHost ? "Staff sign in" : "Log in to your ISP account"}
        subtitle={
          isPlatform
            ? "Restricted to NetPort platform owners."
            : onTenantHost
              ? "For people who work here. Customers sign in on the main page."
              : "Use the email you signed up with, or the one your ISP invited."
        }
      />
      <form onSubmit={onSubmit} className="space-y-5" noValidate>
        <Field id="email" label="Email" type="email" autoComplete="username webauthn" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {needCaptcha && captchaSiteKey && <TurnstileWidget siteKey={captchaSiteKey} onToken={onCaptchaToken} />}
        <FormError message={error} />
        {unverified && (
          <button type="button" onClick={onResend} className="text-sm font-medium text-primary hover:underline">
            Resend verification email
          </button>
        )}
        <SubmitButton busy={busy} busyLabel="Logging in…">
          Log in <ArrowRight className="ml-2 h-4 w-4" />
        </SubmitButton>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <Link to={`/auth/forgot-password?type=${isPlatform ? "platform" : "staff"}`} className="hover:text-foreground hover:underline">
          Forgot password?
        </Link>
        {!isPlatform && !onTenantHost && (
          <span>
            New to NetPort?{" "}
            <Link to="/auth/signup" className="font-medium text-primary">
              Start free
            </Link>
          </span>
        )}
      </div>
    </section>
  );
}
