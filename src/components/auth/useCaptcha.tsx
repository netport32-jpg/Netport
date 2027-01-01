import { useCallback, useEffect, useState } from "react";
import { getCaptchaConfig, isApiError } from "@/lib/api";
import { TurnstileWidget } from "./TurnstileWidget";

/** One name for each form; the server expects the same one (backend: auth/captcha.service.ts). */
export type CaptchaForm = "staff-login" | "platform-login" | "signup" | "customer-login" | "login-code" | "new-request";

/**
 * Robot check for public forms. Off until the server turns it on (CAPTCHA_PROVIDER).
 * `when: false`: not shown yet; it also appears once the server asks for it.
 */
export function useCaptcha(form: CaptchaForm, when = true) {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [broken, setBroken] = useState(false);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getCaptchaConfig()
      .then((cfg) => {
        if (!cancelled) setSiteKey(cfg.enabled && cfg.provider === "turnstile" ? cfg.siteKey : null);
      })
      .catch(() => undefined); // the server decides; the form still works while it is away
    return () => {
      cancelled = true;
    };
  }, [asked]);

  const onToken = useCallback((t: string | null) => {
    setToken(t);
    if (t) setBroken(false);
  }, []);
  const onBroken = useCallback(() => setBroken(true), []);
  const shown = !!siteKey && (when || asked);
  return {
    token: token ?? undefined,
    /** Still to be done. Not when it cannot load: then the form is sent, and the server decides. */
    missing: shown && !token && !broken,
    /** Call after every attempt: a token works once. */
    after: (err?: unknown) => {
      setToken(null);
      setRound((n) => n + 1);
      if (isApiError(err) && err.code === "CAPTCHA_REQUIRED") setAsked(true);
    },
    widget: shown ? (
      <div className="space-y-2">
        <TurnstileWidget siteKey={siteKey} action={form} round={round} onToken={onToken} onBroken={onBroken} />
        {broken && <p className="text-xs text-muted-foreground">The check that you are not a robot did not load. Turn off any ad blocker for this page, or try another network.</p>}
      </div>
    ) : null,
  };
}

export const CAPTCHA_FIRST = "Wait for the check below to finish, then try again.";
