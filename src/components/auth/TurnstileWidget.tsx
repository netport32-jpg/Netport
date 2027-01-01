import { useEffect, useId, useRef } from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          /** Names the form, so a token from one form does not work on another. */
          action: string;
          callback: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
          theme?: "light" | "dark" | "auto";
          size?: "normal" | "flexible" | "compact";
        },
      ) => string;
      remove: (widgetId: string) => void;
      reset: (widgetId: string) => void;
    };
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** On a slow network it may take a while; after this the form stops waiting for it. */
const LOAD_MS = 12_000;

let loading: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      // A failed tag never fires again: the next try needs a new one.
      s.remove();
      loading = null;
      reject(new Error("The robot check did not load"));
    };
    const timer = setTimeout(fail, LOAD_MS);
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => {
      clearTimeout(timer);
      if (window.turnstile) resolve();
      else fail();
    };
    s.onerror = fail;
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * Cloudflare Turnstile. `round` goes up after every attempt: a token works once, so the box is drawn
 * again. `onBroken`: it cannot be shown or keeps failing, so the server decides what happens next.
 */
export function TurnstileWidget({ siteKey, action, round, onToken, onBroken }: { siteKey: string; action: string; round: number; onToken: (token: string | null) => void; onBroken: () => void }) {
  const hostId = useId().replace(/:/g, "");
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let id: string | null = null;
    onToken(null);
    loadTurnstileScript()
      .then(() => {
        if (cancelled || !window.turnstile || !host.current) return;
        id = window.turnstile.render(host.current, {
          sitekey: siteKey,
          action,
          callback: (token) => onToken(token),
          "expired-callback": () => onToken(null),
          "error-callback": () => {
            onToken(null);
            onBroken();
          },
          theme: "auto",
          size: "flexible",
        });
      })
      .catch(() => {
        if (!cancelled) onBroken();
      });
    return () => {
      cancelled = true;
      try {
        if (id) window.turnstile?.remove(id);
      } catch {
        /* already gone */
      }
    };
  }, [siteKey, action, round, onToken, onBroken]);

  return <div id={hostId} ref={host} className="min-h-[65px] w-full" role="group" aria-label="Check that you are not a robot" />;
}
