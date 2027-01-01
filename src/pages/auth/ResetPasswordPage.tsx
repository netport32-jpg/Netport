import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { errorMessage, resetPassword, subscriberResetPassword } from "@/lib/api";
import { AuthHeading, CUSTOMER_MIN, CUSTOMER_PASSWORD_HINT, Field, FormError, STAFF_MIN_TWO_STEP, SubmitButton, passwordProblem } from "./shared";

export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  /** Subscriber reset links use /auth/subscriber/reset-password; staff/platform share /auth/password/reset. */
  const forSubscriber = params.get("audience") === "subscriber" || params.get("type") === "subscriber";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pw = passwordProblem(password, forSubscriber ? CUSTOMER_MIN : STAFF_MIN_TWO_STEP);
    if (pw) return setError(pw);
    if (password !== confirm) return setError("Passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      // Subscriber tokens work on both endpoints; prefer dedicated subscriber route when hinted.
      if (forSubscriber) await subscriberResetPassword(token, password);
      else {
        try {
          await resetPassword(token, password);
        } catch (err) {
          // Magic links from subscriber forgot may land here without audience=; try subscriber path.
          await subscriberResetPassword(token, password).catch(() => {
            throw err;
          });
        }
      }
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <section className="space-y-4">
        <AuthHeading title="Password updated" subtitle="All other sessions were signed out. Sign in with your new password." />
        <Link to="/auth/login" className="text-sm font-medium text-primary hover:underline">
          Subscriber sign in
        </Link>
        <span className="mx-2 text-muted-foreground">·</span>
        <Link to="/auth/staff" className="text-sm font-medium text-primary hover:underline">
          Staff sign in
        </Link>
        <span className="mx-2 text-muted-foreground">·</span>
        <Link to="/auth/platform" className="text-sm font-medium text-primary hover:underline">
          Platform sign in
        </Link>
      </section>
    );
  }

  return (
    <section className="space-y-8">
      <AuthHeading title="Choose a new password" />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field
          id="password"
          label="New password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={forSubscriber ? CUSTOMER_PASSWORD_HINT : "At least 15 characters, or 12 if you use two-step sign-in. Three or four plain words work well."}
        />
        <Field id="confirm" label="Confirm password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <FormError message={!token ? "This reset link is missing its token." : error} />
        <SubmitButton busy={busy}>Update password</SubmitButton>
      </form>
    </section>
  );
}
