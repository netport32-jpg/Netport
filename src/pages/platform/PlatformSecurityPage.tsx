import { useQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { platformApi } from "@/lib/platform-api";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";

function toneFor(action: string): "success" | "warning" | "danger" | "info" | "neutral" | "primary" {
  if (action.includes("locked") || action.includes("anomaly")) return "danger";
  if (action.includes("blocked") || action.includes("failed")) return "warning";
  return "neutral";
}

export default function PlatformSecurityPage() {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "security"],
    queryFn: () => platformApi.listSecurityEvents(200),
    refetchInterval: 60_000,
  });

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Security events</h1>
        <p className="text-sm text-muted-foreground">
          Failed logins, lockouts, and webhook anomalies across tenants. See docs/SECURITY_OPS.md.
        </p>
      </header>

      <div className="overflow-hidden rounded-xl border border-border/60 bg-card">
        {isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : isError ? (
          <p className="p-4 text-sm text-destructive">{errorMessage(error)}</p>
        ) : data?.length === 0 ? (
          <EmptyState
            variant="page"
            icon={ShieldAlert}
            title="No security events yet"
            description="Failed staff/platform logins, account lockouts, and unknown M-Pesa webhook tokens appear here."
          />
        ) : (
          <ul className="divide-y divide-border/60">
            {data?.map((e) => (
              <li key={e.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <StatusBadge status={e.action} tone={toneFor(e.action)} label={e.action.replace(/[._]/g, " ")} />
                  <div className="min-w-0">
                    <p className="text-sm">{e.detail}</p>
                    <p className="text-xs text-muted-foreground">
                      {e.tenantName ? `${e.tenantName} · ` : ""}
                      {e.scope}
                      {e.ip ? ` · ${e.ip}` : ""}
                      {e.actorName ? ` · ${e.actorName}` : ""}
                    </p>
                  </div>
                </div>
                <div className="whitespace-nowrap text-right text-xs text-muted-foreground">
                  <div>{relativeTime(e.createdAt)}</div>
                  <div>{formatDate(e.createdAt, { dateStyle: "medium", timeStyle: "short" })}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
