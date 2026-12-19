import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { errorMessage, subscriberSetPassword } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { AuthHeading, Field, FormError, SubmitButton, passwordProblem } from "./shared";

/** First-time / imported subscribers set a password from an emailed or SMS magic link. */
export default function SetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const login = useAuth((s) => s.login);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pw = passwordProblem(password);
    if (pw) return setError(pw);
    if (password !== confirm) return setError("Passwords don't match.");
    if (!token) return setError("This set-password link is missing its token.");
    setBusy(true);
    setError(null);
    try {
      const session = await subscriberSetPassword(token, password);
      login(session);
      navigate("/app", { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-8">
      <AuthHeading
        title="Set your password"
        subtitle="Choose a password to sign in to your ISP portal. This link works once."
      />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field
          id="password"
          label="New password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint="At least 10 characters, with letters and numbers."
        />
        <Field
          id="confirm"
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <FormError message={error} />
        <SubmitButton busy={busy}>Save password and continue</SubmitButton>
      </form>
      <Link to="/auth/login" className="text-sm font-medium text-primary hover:underline">
        Back to sign in
      </Link>
    </section>
  );
}
