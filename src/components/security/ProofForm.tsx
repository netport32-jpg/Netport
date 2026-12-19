import { useState } from "react";
import { KeyRound, Smartphone, LifeBuoy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { errorMessage, isApiError } from "@/lib/api";
import { passkeyAssertion, passkeyErrorMessage, passkeysSupported, type Proof } from "@/lib/security";
import type { MfaMethod, UUID } from "@/lib/types";

interface Props {
  methods: MfaMethod[];
  /** Passkey options already issued, or a loader for fresh ones (each ceremony is single-use). */
  passkey: (() => Promise<{ challengeId: UUID; options: unknown } | null>) | null;
  onProof: (proof: Proof) => Promise<void>;
  submitLabel?: string;
}

/**
 * Second-factor entry shared by sign-in and step-up: passkey first when the device can do it,
 * authenticator code otherwise, recovery code as the way back in.
 */
export function ProofForm({ methods, passkey, onProof, submitLabel = "Verify" }: Props) {
  const canPasskey = methods.includes("passkey") && !!passkey && passkeysSupported();
  const initial: MfaMethod = canPasskey ? "passkey" : methods.includes("totp") ? "totp" : "recovery";
  const [method, setMethod] = useState<MfaMethod>(initial);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(isApiError(e) ? errorMessage(e, fallback) : passkeyErrorMessage(e));
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  const usePasskey = () =>
    run(async () => {
      const opts = await passkey!();
      if (!opts) throw new Error("No passkey is registered for this site");
      const response = await passkeyAssertion(opts.options);
      await onProof({ method: "passkey", challengeId: opts.challengeId, response });
    }, "That passkey didn't work");

  const submitCode = (value = code) => {
    const clean = value.trim();
    if (method === "totp" && !/^\d{6}$/.test(clean)) return setError("Enter the 6-digit code from your app");
    if (method === "recovery" && clean.length < 8) return setError("Enter one of your recovery codes");
    return run(() => onProof({ method: method === "totp" ? "totp" : "recovery", code: clean }), "That code didn't work");
  };

  const others = (["passkey", "totp", "recovery"] as const).filter((m) => m !== method && (m === "passkey" ? canPasskey : methods.includes(m)));

  return (
    <div className="space-y-5">
      {method === "passkey" && (
        <Button type="button" className="w-full" size="lg" onClick={usePasskey} disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
          Use your passkey
        </Button>
      )}
      {method === "totp" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode();
          }}
          className="space-y-4"
        >
          <Label htmlFor="totp-code">Code from your authenticator app</Label>
          <InputOTP
            id="totp-code"
            maxLength={6}
            value={code}
            onChange={setCode}
            onComplete={(v: string) => void submitCode(v)}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            disabled={busy}
          >
            <InputOTPGroup>
              {Array.from({ length: 6 }, (_, i) => (
                <InputOTPSlot key={i} index={i} className="h-12 w-11 text-lg" />
              ))}
            </InputOTPGroup>
          </InputOTP>
          <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {submitLabel}
          </Button>
        </form>
      )}
      {method === "recovery" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode();
          }}
          className="space-y-3"
        >
          <Label htmlFor="recovery-code">Recovery code</Label>
          <Input
            id="recovery-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="xxxxx-xxxxx"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className="font-mono"
            autoFocus
          />
          <p className="text-xs text-muted-foreground">Each recovery code works once. You'll be told how many are left.</p>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {submitLabel}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {others.length > 0 && (
        <div className="space-y-1 border-t pt-4">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Other ways</p>
          {others.map((m) => (
            <button
              key={m}
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
              onClick={() => {
                setMethod(m);
                setCode("");
                setError(null);
              }}
            >
              {m === "passkey" ? <KeyRound className="h-4 w-4" /> : m === "totp" ? <Smartphone className="h-4 w-4" /> : <LifeBuoy className="h-4 w-4" />}
              {m === "passkey" ? "Use a passkey" : m === "totp" ? "Use your authenticator app" : "Use a recovery code"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
