import { useSyncExternalStore } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// Chrome fires this once, often before the page that wants it has loaded. Imported by main.tsx so it is never missed.
let saved: BeforeInstallPromptEvent | null = null;
let done = false;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    saved = e as BeforeInstallPromptEvent;
    tell();
  });
  window.addEventListener("appinstalled", () => {
    saved = null;
    done = true;
    tell();
  });
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

/** `install` is null when this browser can't show its own install prompt (iPhone, in-app browsers, already installed). */
export function useInstallPrompt() {
  const event = useSyncExternalStore(subscribe, () => saved);
  const installed = useSyncExternalStore(subscribe, () => done);
  const install = event
    ? async () => {
        await event.prompt();
        saved = null;
        tell();
      }
    : null;
  return { install, installed };
}

export type Phone = "ios" | "android" | "other";

export function phoneKind(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints): Phone {
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && touchPoints > 1)) return "ios";
  return /android/i.test(ua) ? "android" : "other";
}

export const runningAsApp = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
