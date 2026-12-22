import { useCallback, useEffect, useState } from "react";
import { getCaptchaConfig } from "@/lib/api";
import { TurnstileWidget } from "./TurnstileWidget";

const viteSiteKey = (import.meta.env.VITE_CAPTCHA_SITE_KEY as string | undefined)?.trim() || null;

/** Bot check for public forms. Off until the API turns it on (CAPTCHA_PROVIDER). */
export function useCaptcha() {
  const [enabled, setEnabled] = useState(false);
  const [siteKey, setSiteKey] = useState<string | null>(viteSiteKey);
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getCaptchaConfig()
      .then((cfg) => {
        if (cancelled) return;
        setEnabled(cfg.enabled && cfg.provider === "turnstile");
        setSiteKey(cfg.siteKey || viteSiteKey);
      })
      .catch(() => undefined); // the API decides; the form still works while it is away
    return () => {
      cancelled = true;
    };
  }, []);

  const onToken = useCallback((t: string | null) => setToken(t), []);
  const needed = enabled && !!siteKey;
  return {
    token: token ?? undefined,
    missing: needed && !token,
    /** A token works once: clear it after every attempt. */
    reset: () => setToken(null),
    widget: needed && siteKey ? <TurnstileWidget siteKey={siteKey} onToken={onToken} /> : null,
  };
}
