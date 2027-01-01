import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, ShieldCheck } from "lucide-react";
import {
  currentTenantSlug,
  errorMessage,
  isApiError,
  requestOtp,
  subscriberLogin,
} from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { SITE } from "@/config/site";
import { phoneOrAccountSchema } from "@/lib/validators";
import { safeRedirect } from "@/components/auth/guards";
import { CAPTCHA_FIRST, useCaptcha } from "@/components/auth/useCaptcha";
import { AuthHeading, Field, FormError, SubmitButton, TRIES_BEFORE_HELP, WrongTriesHelp } from "./shared";

/** Subscriber sign-in: password-first; OTP only when the tenant enables otpLogin. */
export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const login = useAuth((s) => s.login);
  const ended = useAuth((s) => s.ended);
  const setPendingIdentifier = useAuth((s) => s.setPendingIdentifier);
  const { onTenantSurface, tenantKnown, isLoading: brandingLoading, branding, tenant, auth } = useBranding();
  const resolvedSlug = currentTenantSlug();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"password" | "otp">("password");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(0);
  // A code costs the ISP an SMS, so it asks every time; a password only after a few wrong tries.
  const codeCheck = useCaptcha("login-code", mode === "otp");
  const passwordCheck = useCaptcha("customer-login", wrong >= TRIES_BEFORE_HELP);

  useEffect(() => {
    if (!auth.passwordLogin && auth.otpLogin) setMode("otp");
    else if (auth.passwordLogin) setMode("password");
  }, [auth.passwordLogin, auth.otpLogin]);

  const tenantReady = !!resolvedSlug || tenantKnown;
  const showOtp = auth.otpLogin;
  const showPassword = auth.passwordLogin;
  const idHint = [
    auth.identifiers.phone ? "phone" : null,
    auth.identifiers.email ? "email" : null,
    auth.identifiers.accountNumber ? "account number" : null,
  ]
    .filter(Boolean)
    .join(", ");

  const onPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!tenantReady) {
      return setError("Open the link your ISP sent you — this page does not know which provider you use.");
    }
    const parsed = phoneOrAccountSchema.safeParse({ identifier });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Enter your phone number");
    if (!password) return setError("Enter your password");
    if (passwordCheck.missing) return setError(CAPTCHA_FIRST);
    setBusy(true);
    try {
      const session = await subscriberLogin(parsed.data.identifier, password, passwordCheck.token);
      login(session);
      navigate(safeRedirect("subscriber", (location.state as { from?: string } | null)?.from), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      if (isApiError(err) && err.code === "INVALID_CREDENTIALS") setWrong((n) => n + 1);
      passwordCheck.after(err);
    } finally {
      setBusy(false);
    }
  };

  const onOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!tenantReady) {
      return setError("Open the link your ISP sent you — this page does not know which provider you use.");
    }
    const parsed = phoneOrAccountSchema.safeParse({ identifier });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Enter your phone number");
    if (codeCheck.missing) return setError(CAPTCHA_FIRST);
    setBusy(true);
    try {
      await requestOtp(parsed.data.identifier, codeCheck.token);
      setPendingIdentifier(parsed.data.identifier);
      navigate("/auth/verify", {
        state: { ...(location.state as object | null) },
      });
    } catch (err) {
      setError(errorMessage(err));
      codeCheck.after(err);
    } finally {
      setBusy(false);
    }
  };

  if (brandingLoading && onTenantSurface) {
    return (
      <section className="space-y-4" aria-busy="true">
        <div className="h-8 w-2/3 animate-pulse rounded bg-muted" />
        <div className="h-4 w-full animate-pulse rounded bg-muted" />
      </section>
    );
  }

  if (!tenantReady && !onTenantSurface) {
    return (
      <section aria-labelledby="login-heading" className="space-y-8">
        <AuthHeading
          title="Open the link from your internet provider"
          subtitle="Your provider sent you an address by SMS or WhatsApp. Sign in there to pay, renew or get help."
        />
        <p className="text-sm text-muted-foreground">
          Run an ISP?{" "}
          <Link to={SITE.routes.login} className="font-medium text-primary">
            Log in here
          </Link>
        </p>
      </section>
    );
  }

  if (!tenantReady && onTenantSurface) {
    return (
      <section aria-labelledby="login-heading" className="space-y-8">
        <AuthHeading
          title="Portal not found"
          subtitle="This address is not linked to an active ISP workspace. Ask your provider for the correct link."
        />
      </section>
    );
  }

  const appName = branding?.appName || tenant?.name || "your account";
  const usingOtp = mode === "otp" || (!showPassword && showOtp);

  return (
    <section aria-labelledby="login-heading" className="space-y-8">
      <AuthHeading
        title={`Sign in to ${appName}`}
        subtitle={
          usingOtp
            ? "If you have an account, we'll send a one-time code to the contact on file."
            : "Use the phone, email, or account number your provider has on file."
        }
      />

      {ended === "suspended" && (
        <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm">
          Your account is suspended, so you were signed out. Contact your provider.
        </p>
      )}

      <form onSubmit={usingOtp ? onOtpSubmit : onPasswordSubmit} className="space-y-5" noValidate>
        <Field
          id="identifier"
          label={idHint ? idHint.replace(/^./, (c) => c.toUpperCase()) : "Phone, email or account number"}
          autoComplete="username"
          placeholder="07XX XXX XXX"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
        />
        {!usingOtp && (
          <Field
            id="password"
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
        {usingOtp ? codeCheck.widget : passwordCheck.widget}
        <FormError message={error} />
        {!usingOtp && <WrongTriesHelp tries={wrong} />}
        <SubmitButton busy={busy} busyLabel={usingOtp ? "Sending code…" : "Signing in…"}>
          {usingOtp ? (
            <>
              Send code <ArrowRight className="ml-2 h-4 w-4" />
            </>
          ) : (
            <>
              Sign in <ArrowRight className="ml-2 h-4 w-4" />
            </>
          )}
        </SubmitButton>

        {!usingOtp && (
          <p className="text-center text-sm text-muted-foreground">
            <Link to="/auth/forgot-password?type=subscriber" className="font-medium text-primary hover:underline">
              Forgot password?
            </Link>
          </p>
        )}

        {showPassword && showOtp && (
          <p className="text-center text-sm text-muted-foreground">
            {usingOtp ? (
              <button
                type="button"
                className="font-medium text-primary hover:underline"
                onClick={() => {
                  setMode("password");
                  setError(null);
                }}
              >
                Sign in with password
              </button>
            ) : (
              <button
                type="button"
                className="font-medium text-primary hover:underline"
                onClick={() => {
                  setMode("otp");
                  setError(null);
                }}
              >
                Use a one-time code
              </button>
            )}
          </p>
        )}

        <div className="flex items-center gap-2 rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">
          <ShieldCheck className="h-4 w-4 shrink-0 text-success" />
          <span>
            {usingOtp
              ? "Never share your code. Your provider will never ask for it."
              : "Never share your password. Your provider will never ask for it."}
          </span>
        </div>
      </form>
    </section>
  );
}
