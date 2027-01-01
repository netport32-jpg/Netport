import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { errorMessage } from "@/lib/api";
import { qrSvg, type TotpSetup } from "@/lib/security";

/** Scan-or-type secret, then prove it with a first code. */
export function TotpSetupPanel({ start, confirm }: { start: () => Promise<TotpSetup>; confirm: (factorId: string, code: string) => Promise<void> }) {
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    start()
      .then(async (s) => {
        if (!live) return;
        setSetup(s);
        setSvg(await qrSvg(s.uri));
      })
      .catch((e) => live && setError(errorMessage(e, "Couldn't start setup")));
    return () => {
      live = false;
    };
    // `start` issues a new secret: run once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (value = code) => {
    if (!setup || !/^\d{6}$/.test(value)) return;
    setBusy(true);
    setError(null);
    try {
      await confirm(setup.factorId, value);
    } catch (e) {
      setError(errorMessage(e, "That code didn't match. Check the time on your phone and try the next code."));
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  if (!setup) {
    return error ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  }

  const grouped = setup.secret.match(/.{1,4}/g)?.join(" ") ?? setup.secret;
  return (
    <div className="space-y-5">
      <ol className="space-y-4 text-sm">
        <li>
          <p className="font-medium">1. Scan this with Google Authenticator, Microsoft Authenticator, 1Password or similar</p>
          <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:items-start">
            {/* SVG is generated locally from the otpauth URI: no user HTML. */}
            {/* security-check: a QR code drawn in this browser from the setup key */}
            {svg && <div className="h-40 w-40 shrink-0 rounded-md border bg-white p-1" dangerouslySetInnerHTML={{ __html: svg }} />}
            <div className="space-y-1 text-muted-foreground">
              <p>Can't scan? Enter this key in the app:</p>
              <code className="block select-all break-all rounded bg-muted px-2 py-1 font-mono text-foreground">{grouped}</code>
            </div>
          </div>
        </li>
        <li>
          <Label htmlFor="setup-code" className="font-medium">
            2. Enter the 6-digit code it shows
          </Label>
          <div className="mt-2">
            <InputOTP id="setup-code" maxLength={6} value={code} onChange={setCode} onComplete={(v: string) => void submit(v)} inputMode="numeric" disabled={busy}>
              <InputOTPGroup>
                {Array.from({ length: 6 }, (_, i) => (
                  <InputOTPSlot key={i} index={i} className="h-11 w-10" />
                ))}
              </InputOTPGroup>
            </InputOTP>
          </div>
        </li>
      </ol>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="button" className="w-full" disabled={busy || code.length !== 6} onClick={() => void submit()}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Turn on
      </Button>
    </div>
  );
}
