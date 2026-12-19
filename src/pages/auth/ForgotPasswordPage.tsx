import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { currentTenantSlug, errorMessage, forgotPassword, subscriberForgotPassword } from "@/lib/api";
import { AuthHeading, Field, FormError, SubmitButton } from "./shared";

export default function ForgotPasswordPage() {
  const [params] = useSearchParams();
  const type = params.get("type");
  const isPlatform = type === "platform";
  const isSubscriber = type === "subscriber";
  const [workspace, setWorkspace] = useState(currentTenantSlug() ?? "");
  const [email, setEmail] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (isSubscriber) {
        const res = await subscriberForgotPassword(identifier.trim());
        setSent(res.message);
      } else {
        const res = await forgotPassword(
          email.trim(),
          isPlatform ? "platform_owner" : "staff",
          isPlatform ? undefined : workspace.trim().toLowerCase() || undefined,
        );
        setSent(res.message);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const backTo = isPlatform ? "/auth/platform" : isSubscriber ? "/auth/login" : "/auth/staff";

  return (
    <section className="space-y-8">
      <AuthHeading
        title="Reset your password"
        subtitle={
          isSubscriber
            ? "We'll send a reset link to the email on file (or SMS if your provider allows it)."
            : "We'll email you a link to choose a new one."
        }
      />
      {sent ? (
        <p className="rounded-lg bg-muted/60 p-4 text-sm">{sent}</p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {isSubscriber ? (
            <Field
              id="identifier"
              label="Phone, email or account number"
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
            />
          ) : (
            <>
              {!isPlatform && (
                <Field id="workspace" label="Workspace ID" value={workspace} autoCapitalize="none" onChange={(e) => setWorkspace(e.target.value)} />
              )}
              <Field id="email" label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </>
          )}
          <FormError message={error} />
          <SubmitButton busy={busy}>Send reset link</SubmitButton>
        </form>
      )}
      <Link to={backTo} className="text-sm font-medium text-primary hover:underline">
        Back to sign in
      </Link>
    </section>
  );
}
