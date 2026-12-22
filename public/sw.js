/* Customer app service worker: phone notifications and the app icon badge. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "New notification", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "New notification";
  const unread = Number(data.unread) || 0;
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, {
        body: data.body || "",
        icon: data.icon || "/app-icon-192.png",
        badge: "/app-icon-192.png",
        tag: data.tag,
        data: { href: data.href || "/app/notifications" },
      });
      if (unread > 0 && self.navigator.setAppBadge) await self.navigator.setAppBadge(unread).catch(() => {});
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of open) c.postMessage({ type: "notification", unread });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const href = (event.notification.data && event.notification.data.href) || "/app/notifications";
  const target = new URL(href, self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of open) {
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          await c.focus();
          if ("navigate" in c) await c.navigate(target.href).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
