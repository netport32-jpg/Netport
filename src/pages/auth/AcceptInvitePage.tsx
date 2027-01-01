import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { acceptInvite, describeInvite, errorMessage } from "@/lib/api";
import { landingFor, useAuth } from "@/stores/auth";
import { isSignInStep, type Session, type SignInStep } from "@/lib/types";
import { SignInSteps } from "@/components/auth/SignInSteps";
import { GoogleButton } from "@/components/auth/GoogleButton";
import { googleApi } from "@/lib/google";
import { AuthHeading, Field, FormError, SubmitButton, STAFF_MIN, STAFF_PASSWORD_HINT, passwordProblem } from "./shared";

/** Staff / platform-owner invitation: set a password and sign straight in. */
export default function AcceptInvitePage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const login = useAuth((s) => s.login);
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState<SignInStep | null>(null);
  const finish = (session: Session) => {
    login(session);
    navigate(landingFor(session), { replace: true });
  };

  const invite = useQuery({ queryKey: ["invite", token], queryFn: () => describeInvite(token), enabled: token.length >= 20, retry: false });

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pw = passwordProblem(password, STAFF_MIN);
    if (pw) return setError(pw);
    if (password !== confirm) return setError("Passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      const result = await acceptInvite(token, password, fullName.trim() || undefined);
      if (isSignInStep(result)) setNext(result);
      else finish(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // The account now exists: an expired step means signing in normally.
  if (next) return <SignInSteps initial={next} onSession={finish} onRestart={() => navigate("/auth/staff", { replace: true })} />;

  // Short tokens never reach the API (the query is disabled), so they must end here, not spin forever.
  if (token.length < 20 || invite.isError) {
    return (
      <section className="space-y-4">
        <AuthHeading title="Invitation not valid" subtitle={invite.error ? errorMessage(invite.error) : "This link is incomplete. Open it again from the email, or ask for a new invitation."} />
        <p className="text-sm text-muted-foreground">Ask the person who invited you to send a new invitation.</p>
        <Link to="/auth/staff" className="text-sm font-medium text-primary hover:underline">
          Go to sign in
        </Link>
      </section>
    );
  }
  if (invite.isLoading || !invite.data) return <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />;

  return (
    <section className="space-y-8">
      <AuthHeading
        title={`Join ${invite.data.workspaceName}`}
        subtitle={
          <>
            Set a password for <span className="font-medium text-foreground">{invite.data.email}</span>.
          </>
        }
      />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field id="fullName" label="Your name (optional)" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={STAFF_PASSWORD_HINT}
        />
        <Field id="confirm" label="Confirm password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <FormError message={error} />
        <SubmitButton busy={busy}>Accept invitation</SubmitButton>
      </form>
      {invite.data.principalType === "staff" && <GoogleButton start={() => googleApi.acceptInvite(token)} onError={setError} />}
    </section>
  );
}
