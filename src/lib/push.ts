import { api } from "@/lib/api";

/** Phone notifications for the customer app (Web Push). iPhones need the app added to the Home Screen. */
export const pushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

function keyBytes(base64: string): Uint8Array {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

let keyPromise: Promise<string | null> | null = null;
export const pushKey = () => (keyPromise ??= api.get<{ publicKey: string | null }>("/me/notifications/push-key").then((r) => r.publicKey).catch(() => null));

/** Asks permission (must follow a tap), subscribes and tells the server. */
export async function enablePush(): Promise<"on" | "denied" | "unavailable"> {
  if (!pushSupported()) return "unavailable";
  const key = await pushKey();
  if (!key) return "unavailable";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const reg = (await registerServiceWorker()) ?? (await navigator.serviceWorker.ready);
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  await api.post("/me/notifications/push", sub.toJSON());
  return "on";
}

/** Already allowed: make sure the server still has this device (e.g. after signing in again). */
export async function resyncPush(): Promise<void> {
  if (!pushSupported() || Notification.permission !== "granted") return;
  const reg = await registerServiceWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) await api.post("/me/notifications/push", sub.toJSON()).catch(() => undefined);
}

export function setAppBadge(count: number) {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (count > 0) void nav.setAppBadge?.(count).catch(() => undefined);
  else void nav.clearAppBadge?.().catch(() => undefined);
}
