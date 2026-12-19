import { useState } from "react";
import { Building2, ChevronRight, KeyRound, ShieldCheck, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage, isApiError } from "@/lib/api";
import { passkeyAttestation, passkeyErrorMessage, passkeysSupported, signInSteps } from "@/lib/security";
import { isSignInStep, type Session, type SignInResult, type SignInStep } from "@/lib/types";
import { ProofForm } from "@/components/security/ProofForm";
import { RecoveryCodesPanel } from "@/components/security/RecoveryCodesPanel";
import { TotpSetupPanel } from "@/components/security/TotpSetupPanel";
import { AuthHeading, FormError } from "@/pages/auth/shared";

type View = SignInStep | { step: "codes"; session: Session; codes: string[] };

/**
 * Everything after a correct password: workspace choice, second factor, or first-time
 * two-step setup (MASTER_PLAN §7.3). Calls `onSession` once a real session exists.
 */
export function SignInSteps({
  initial,
  onSession,
  onRestart,
}: {
  initial: SignInStep;
  onSession: (s: Session) => void;
  /** Back to the password form, with the reason when the sign-in ran out. */
  onRestart: (reason?: string) => void;
}) {
  const [view, setView] = useState<View>(initial);
  const [enrollWith, setEnrollWith] = useState<"totp" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const advance = (r: SignInResult) => {
    setError(null);
    if (isSignInStep(r)) return setView(r);
    if (r.recoveryCodes?.length) return setView({ step: "codes", session: r, codes: r.recoveryCodes });
    onSession(r);
  };
  /** Expired or exhausted challenges can only be fixed by signing in again. */
  const guard = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      const err = e as { code?: string; status?: number };
      if (err.code === "CHALLENGE_EXPIRED" || err.status === 429) return onRestart(errorMessage(e));
      throw e;
    }
  };

  const restart = (
    <button type="button" className="text-sm text-muted-foreground hover:text-foreground hover:underline" onClick={() => onRestart()}>
      Sign in as someone else
    </button>
  );

  if (view.step === "workspace") {
    return (
      <section className="space-y-6">
        <AuthHeading title="Choose a workspace" subtitle="Your email is used in more than one ISP. Which one are you signing in to?" />
        <ul className="divide-y rounded-lg border">
          {view.workspaces.map((w) => (
            <li key={w.slug}>
              <button
                type="button"
                disabled={busy}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted disabled:opacity-60"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await guard(async () => advance(await signInSteps.chooseWorkspace(view.challenge, w.slug)));
                  } catch (e) {
                    setError(errorMessage(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Building2 className="h-5 w-5 text-muted-foreground" />
                <span className="flex-1">
                  <span className="block font-medium">{w.name}</span>
                  <span className="block text-xs text-muted-foreground">{w.slug}</span>
                </span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
        <FormError message={error} />
        {restart}
      </section>
    );
  }

  if (view.step === "mfa") {
    const first = view.passkey;
    let used = false;
    return (
      <section className="space-y-6">
        <AuthHeading title="Two-step sign-in" subtitle="Confirm it's you with your second step." />
        <ProofForm
          methods={view.methods}
          passkey={async () => {
            // The options that came with the password step work once; fetch fresh ones after that.
            if (first && !used) {
              used = true;
              return first;
            }
            return signInSteps.passkeyOptions(view.challenge);
          }}
          onProof={(proof) => guard(async () => advance(await signInSteps.verify(view.challenge, proof)))}
        />
        {restart}
      </section>
    );
  }

  if (view.step === "codes") {
    return (
      <section className="space-y-6">
        <AuthHeading title="Save your recovery codes" subtitle="Two-step sign-in is on." />
        <RecoveryCodesPanel codes={view.codes} onDone={() => onSession(view.session)} doneLabel="Continue to the console" />
      </section>
    );
  }

  // enroll
  if (enrollWith === "totp") {
    return (
      <section className="space-y-6">
        <AuthHeading title="Set up your authenticator app" />
        <TotpSetupPanel
          start={() => signInSteps.enrollTotp(view.challenge)}
          confirm={(factorId, code) => guard(async () => advance(await signInSteps.confirmTotp(view.challenge, factorId, code)))}
        />
        <button type="button" className="text-sm text-muted-foreground hover:underline" onClick={() => setEnrollWith(null)}>
          Back
        </button>
      </section>
    );
  }
  const addPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      await guard(async () => {
        const reg = await signInSteps.enrollPasskeyOptions(view.challenge);
        const response = await passkeyAttestation(reg.options);
        advance(await signInSteps.enrollPasskey(view.challenge, reg.challengeId, response));
      });
    } catch (e) {
      setError(isApiError(e) ? errorMessage(e) : passkeyErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-6">
      <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary">
        <ShieldCheck className="h-6 w-6" />
      </div>
      <AuthHeading
        title="Turn on two-step sign-in"
        subtitle="Your account can move money or change settings, so a password alone isn't enough. This takes about a minute."
      />
      <div className="space-y-3">
        {passkeysSupported() && (
          <Button type="button" variant="outline" className="h-auto w-full justify-start gap-3 py-3" disabled={busy} onClick={addPasskey}>
            <KeyRound className="h-5 w-5" />
            <span className="text-left">
              <span className="block font-medium">Use a passkey</span>
              <span className="block text-xs font-normal text-muted-foreground">Fingerprint, face or screen lock on this device. Fastest.</span>
            </span>
          </Button>
        )}
        <Button type="button" variant="outline" className="h-auto w-full justify-start gap-3 py-3" disabled={busy} onClick={() => setEnrollWith("totp")}>
          <Smartphone className="h-5 w-5" />
          <span className="text-left">
            <span className="block font-medium">Use an authenticator app</span>
            <span className="block text-xs font-normal text-muted-foreground">Google Authenticator, Microsoft Authenticator, 1Password…</span>
          </span>
        </Button>
      </div>
      <FormError message={error} />
      {restart}
    </section>
  );
}
