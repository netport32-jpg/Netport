/**
 * On sign-out: this device stops getting the customer's notifications, and the ones on screen go.
 * Works without a connection; the server drops the subscription when it next tries to use it.
 */
export async function stopDeviceNotifications(): Promise<void> {
  if (typeof navigator === "undefined") return;
  void (navigator as Navigator & { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => undefined);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    (await reg?.getNotifications())?.forEach((n) => n.close());
    await (await reg?.pushManager?.getSubscription())?.unsubscribe();
  } catch {
    /* this browser has no notifications to stop */
  }
}
