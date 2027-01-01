import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "@/components/ui/input-otp";
import { errorMessage, isApiError, requestOtp, verifyOtp } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { safeRedirect } from "@/components/auth/guards";
import { toast } from "@/hooks/use-toast";
import { CAPTCHA_FIRST, useCaptcha } from "@/components/auth/useCaptcha";
import { AuthHeading, FormError, SubmitButton } from "./shared";

/** Subscriber sign-in, step 2: enter the 6-digit code. */
export default function VerifyOtpPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as { from?: string; resendAfter?: number } | null) ?? {};
  const { pendingIdentifier, login } = useAuth();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(state.resendAfter ?? 45);

  const resendCheck = useCaptcha("login-code", resendIn <= 0);

  useEffect(() => {
    if (!pendingIdentifier) navigate("/auth/login", { replace: true });
  }, [pendingIdentifier, navigate]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setInterval(() => setResendIn((s) => s - 1), 1000);
    return () => clearInterval(t);
  }, [resendIn]);

  const submit = async (value = code) => {
    if (!pendingIdentifier || busy) return;
    if (!/^\d{6}$/.test(value)) return setError("Enter the 6-digit code");
    setBusy(true);
    setError(null);
    try {
      const session = await verifyOtp(pendingIdentifier, value);
      login(session);
      toast({ title: "Welcome back!", description: `Hi ${session.user.fullName.split(" ")[0]}` });
      navigate(safeRedirect(session.role, state.from), { replace: true });
    } catch (err) {
      setError(errorMessage(err, "Invalid or expired code"));
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  const onResend = async () => {
    if (!pendingIdentifier || resendIn > 0) return;
    if (resendCheck.missing) return setError(CAPTCHA_FIRST);
    try {
      const res = await requestOtp(pendingIdentifier, resendCheck.token);
      toast({
        title: "Request received",
        description: "If that account is registered, a new code is on its way. Check SMS or email.",
      });
      setResendIn(res.resendAfterSeconds || 45);
      resendCheck.after();
    } catch (err) {
      resendCheck.after(err);
      if (isApiError(err) && err.retryAfter) setResendIn(err.retryAfter);
      setError(errorMessage(err));
    }
  };

  return (
    <section aria-labelledby="verify-heading" className="space-y-8">
      <Link to="/auth/login" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Back
      </Link>

      <AuthHeading
        title="Enter verification code"
        subtitle={
          <>
            If <span className="font-medium text-foreground">{pendingIdentifier}</span> is registered with your provider, a 6-digit code was sent to
            the phone or email on file. Check your messages — we never confirm whether the account exists.
          </>
        }
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-6"
        noValidate
      >
        <div className="flex justify-center">
          <InputOTP
            maxLength={6}
            value={code}
            onChange={(v) => {
              setCode(v);
              if (v.length === 6) void submit(v);
            }}
            inputMode="numeric"
            autoFocus
          >
            <InputOTPGroup>
              <InputOTPSlot index={0} />
              <InputOTPSlot index={1} />
              <InputOTPSlot index={2} />
            </InputOTPGroup>
            <InputOTPSeparator />
            <InputOTPGroup>
              <InputOTPSlot index={3} />
              <InputOTPSlot index={4} />
              <InputOTPSlot index={5} />
            </InputOTPGroup>
          </InputOTP>
        </div>
        <FormError message={error} />
        <SubmitButton busy={busy} busyLabel="Verifying…">
          Verify & continue
        </SubmitButton>
      </form>

      {resendCheck.widget}
      <p className="text-center text-sm text-muted-foreground">
        Didn't get it?{" "}
        <button
          type="button"
          onClick={onResend}
          disabled={resendIn > 0}
          className="font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground"
        >
          {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
        </button>
      </p>
    </section>
  );
}
