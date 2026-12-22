import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellRing, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { enablePush, pushKey, pushSupported, registerServiceWorker, resyncPush, setAppBadge } from "@/lib/push";
import { cn } from "@/lib/utils";

/** Unread notifications, shared by the bell, the app icon badge and the push banner. */
export function useUnreadNotifications() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["notifications", "unread"],
    queryFn: async () => (await api.get<{ unread: number }>("/me/notifications", { limit: 1 })).unread ?? 0,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
  });
  useEffect(() => setAppBadge(q.data ?? 0), [q.data]);
  // A push while the app is open: refresh the inbox and the count.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === "notification") void qc.invalidateQueries({ queryKey: ["notifications"] });
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [qc]);
  return q.data ?? 0;
}

export function NotificationBell({ className }: { className?: string }) {
  const navigate = useNavigate();
  const unread = useUnreadNotifications();
  const label = unread ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <Button variant="ghost" size="icon" className={cn("relative h-11 w-11", className)} onClick={() => navigate("/app/notifications")} aria-label={label}>
      <Bell className="h-5 w-5" />
      {unread > 0 && (
        <span className="absolute right-1.5 top-1.5 grid min-w-[18px] place-items-center rounded-full bg-danger px-1 text-[11px] font-bold leading-[18px] text-white ring-2 ring-background" aria-hidden>
          {unread > 9 ? "9+" : unread}
        </span>
      )}
    </Button>
  );
}

const DISMISS_KEY = "np-push-dismissed-at";

/** Offers phone notifications once; asking needs a tap, so it is a banner, not an automatic prompt. */
export function PushPrompt() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void registerServiceWorker();
    void resyncPush();
    if (!pushSupported() || Notification.permission !== "default") return;
    const dismissed = Number(localStorage.getItem(DISMISS_KEY) || 0);
    if (Date.now() - dismissed < 14 * 86_400_000) return;
    void pushKey().then((k) => setShow(!!k));
  }, []);
  if (!show) return null;
  const turnOn = async () => {
    setBusy(true);
    const r = await enablePush().catch(() => "unavailable" as const);
    setBusy(false);
    if (r === "on") setShow(false);
    else setMsg(r === "denied" ? "Notifications are blocked. You can allow them in your browser or phone settings." : "This device can't receive notifications.");
  };
  return (
    <div className="mb-4 flex items-start gap-3 rounded-xl border border-primary/30 bg-primary-soft p-3" role="region" aria-label="Phone notifications">
      <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold">Get alerts on your phone</p>
        <p className="text-muted-foreground">{msg ?? "Payments, outages, renewals and replies from support, even when the app is closed."}</p>
        {!msg && (
          <Button size="sm" className="mt-2" disabled={busy} onClick={() => void turnOn()}>
            {busy ? "Turning on…" : "Turn on"}
          </Button>
        )}
      </div>
      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Not now" onClick={() => (localStorage.setItem(DISMISS_KEY, String(Date.now())), setShow(false))}>
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}
