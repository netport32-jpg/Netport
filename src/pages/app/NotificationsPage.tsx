import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Bell, Calendar, Receipt, Wifi, Zap } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import {
  errorMessage, listNotifications, markAllNotificationsRead, markNotificationRead,
} from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { NotificationItem } from "@/lib/types";

const iconFor = (t: NotificationItem["type"]) => {
  switch (t) {
    case "expiry": return Calendar;
    case "payment": return Receipt;
    case "outage": return Wifi;
    case "promo": return Zap;
    default: return Bell;
  }
};

export default function NotificationsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["notifications"],
    queryFn: listNotifications,
  });

  const unread = (data ?? []).filter((n) => !n.readAt).length;

  const onClick = async (n: NotificationItem) => {
    try {
      if (!n.readAt) await markNotificationRead(n.id);
      qc.invalidateQueries({ queryKey: ["notifications"] });
      if (n.href) navigate(n.href);
    } catch (err) {
      toast({ title: "Couldn't open", description: errorMessage(err), variant: "destructive" });
    }
  };

  const markAll = async () => {
    try {
      const r = await markAllNotificationsRead();
      qc.invalidateQueries({ queryKey: ["notifications"] });
      toast({ title: r.count ? `Marked ${r.count} as read` : "All caught up" });
    } catch (err) {
      toast({ title: "Couldn't update", description: errorMessage(err), variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Notifications</h1>
          <p className="text-base text-muted-foreground">Payments, expiry reminders, and outages.</p>
        </div>
        {unread > 0 && (
          <Button variant="outline" size="lg" onClick={markAll}>
            Mark all read
          </Button>
        )}
      </header>

      <section className="rounded-xl border border-border bg-card shadow-xs">
        {isLoading ? (
          <div className="space-y-2 p-4">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}
          </div>
        ) : error ? (
          <div className="p-4">
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span>{errorMessage(error, "Couldn't load notifications.")}</span>
                <Button size="lg" variant="outline" onClick={() => refetch()} disabled={isFetching}>
                  {isFetching ? "Retrying…" : "Retry"}
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ) : !data?.length ? (
          <EmptyState
            icon={Bell}
            title="You're all caught up"
            description="Expiry reminders, payment receipts, and outage notices will appear here."
            className="m-4 border-0"
          />
        ) : (
          <ul className="divide-y divide-border">
            {data.map((n) => {
              const Icon = iconFor(n.type);
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => onClick(n)}
                    className={cn(
                      "flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-accent/40",
                      !n.readAt && "bg-primary-soft/40",
                    )}
                  >
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-sunken">
                      <Icon className="h-4 w-4 text-foreground" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className={cn("text-sm", !n.readAt ? "font-bold" : "font-semibold")}>{n.title}</p>
                        <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(n.createdAt)}</span>
                      </div>
                      <p className="mt-0.5 text-sm text-muted-foreground">{n.body}</p>
                    </div>
                    {!n.readAt && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
