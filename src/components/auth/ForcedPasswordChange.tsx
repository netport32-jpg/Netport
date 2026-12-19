import { useState } from "react";
import { KeyRound } from "lucide-react";
import { changePassword, errorMessage, logout, refreshSession } from "@/lib/api";
import { AuthHeading, Field, FormError, SubmitButton, passwordProblem } from "@/pages/auth/shared";

/**
 * Shown instead of the subscriber app after signing in with a temporary password from the ISP
 * (MASTER_PLAN §23). The API refuses everything else until this is done.
 */
export function ForcedPasswordChange() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(next);
    if (problem) return setError(problem);
    if (next !== confirm) return setError("Passwords don't match.");
    if (next === current) return setError("Choose a password different from the temporary one.");
    setBusy(true);
    setError(null);
    try {
      await changePassword(current, next);
      // The new session payload no longer carries mustChangePassword.
      await refreshSession();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 py-10">
      <section className="w-full max-w-sm space-y-8">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary">
          <KeyRound className="h-5 w-5" />
        </div>
        <AuthHeading title="Choose your own password" subtitle="You signed in with a temporary password. Pick a new one to continue." />
        <form onSubmit={submit} className="space-y-5" noValidate>
          <Field id="current" label="Temporary password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          <Field id="new" label="New password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          <Field id="confirm" label="Confirm new password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <FormError message={error} />
          <SubmitButton busy={busy} busyLabel="Saving…">
            Save and continue
          </SubmitButton>
        </form>
        <button type="button" className="text-sm text-muted-foreground hover:underline" onClick={() => void logout()}>
          Sign out
        </button>
      </section>
    </main>
  );
}
