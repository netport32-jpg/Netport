import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { platformApi } from "@/lib/platform-api";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";

function actionBadge(action: string): { tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary"; label: string } {
  if (action.includes("suspend") || action.includes("delete") || action.includes("void")) {
    return { tone: "danger", label: action.replace(/[._]/g, " ") };
  }
  if (action.includes("warn") || action.includes("auto_suspend")) {
    return { tone: "warning", label: action.replace(/[._]/g, " ") };
  }
  if (action.includes("create") || action.includes("reactivate") || action.includes("mark_paid") || action.includes("invite")) {
    return { tone: "success", label: action.replace(/[._]/g, " ") };
  }
  if (action.includes("upgrade") || action.includes("plan")) {
    return { tone: "primary", label: action.replace(/[._]/g, " ") };
  }
  return { tone: "neutral", label: action.replace(/[._]/g, " ") };
}

export default function PlatformAuditPage() {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "audit"],
    queryFn: () => platformApi.listAudit(200),
  });

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Platform audit</h1>
        <p className="text-sm text-muted-foreground">Every privileged action on the SaaS control plane.</p>
      </header>

      <div className="overflow-hidden rounded-xl border border-border/60 bg-card">
        {isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : isError ? (
          <p className="p-4 text-sm text-destructive">{errorMessage(error)}</p>
        ) : data?.length === 0 ? (
          <EmptyState
            variant="page"
            icon={Activity}
            title="No platform actions yet"
            description="Provision a tenant, issue an invoice, or invite an owner to start the audit trail."
          />
        ) : (
          <ul className="divide-y divide-border/60">
            {data?.map((e) => {
              const badge = actionBadge(e.action);
              return (
                <li key={e.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-3">
                    <StatusBadge status={e.action} tone={badge.tone} label={badge.label} />
                    <div className="min-w-0">
                      <p className="text-sm">{e.detail}</p>
                      <p className="text-xs text-muted-foreground">
                        {e.tenantName ? `${e.tenantName} · ` : ""}{e.actorName}
                      </p>
                    </div>
                  </div>
                  <div className="whitespace-nowrap text-right text-xs text-muted-foreground">
                    <div>{relativeTime(e.createdAt)}</div>
                    <div>{formatDate(e.createdAt, { dateStyle: "medium", timeStyle: "short" })}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
