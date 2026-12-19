import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { TriangleAlert } from "lucide-react";
import { useAuth } from "@/stores/auth";
import { incidentsApi } from "@/lib/incidents-api";

/**
 * "We know, we're on it" (MASTER_PLAN §8.2): shown on every page while a confirmed outage affects
 * this customer, so they don't need to call or open a ticket. Plain words only, never internals.
 */
export function OutageBanner() {
  const session = useAuth((s) => s.session);
  const { data } = useQuery({
    queryKey: ["me", "incidents"],
    queryFn: incidentsApi.mine,
    enabled: session?.role === "subscriber",
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const notice = data?.[0];
  if (!notice) return null;
  return (
    <div role="status" aria-live="polite" className="mb-4 flex gap-3 rounded-xl border border-warning bg-warning-soft p-4">
      <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 text-sm">
        <p className="font-semibold">{notice.status === "mitigating" ? "We're fixing a problem in your area" : "Known problem in your area"}</p>
        <p className="mt-0.5">{notice.message}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Ref {notice.ref}. No need to open a ticket — <Link to="/app/notifications" className="underline">we'll tell you</Link> when it's fixed.
        </p>
      </div>
    </div>
  );
}
