import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Download, Stethoscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { platformApi } from "@/lib/platform-api";
import { saveBlob } from "@/lib/workspace-api";
import { useAuth } from "@/stores/auth";

/**
 * One place to see what's going wrong inside an ISP: failed SMS, payments and M-Pesa callbacks,
 * router commands that didn't apply, assistant errors, routers offline. Read-only.
 */
export function TenantDiagnosticsCard({ tenantId, tenantSlug }: { tenantId: string; tenantSlug: string }) {
  const [open, setOpen] = useState(false);
  const isOwner = (useAuth((s) => s.session?.platformRole) ?? "owner") === "owner";
  const q = useQuery({ queryKey: ["plat", "diagnostics", tenantId], queryFn: () => platformApi.tenantDiagnostics(tenantId, 7), enabled: open });
  const [exporting, setExporting] = useState(false);

  const exportAll = async () => {
    setExporting(true);
    try {
      saveBlob(`netport-export-${tenantSlug}-${new Date().toISOString().slice(0, 10)}.zip`, await platformApi.exportTenantZip(tenantId));
    } catch (e) {
      toast({ title: "Export failed", description: errorMessage(e), variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  const d = q.data;
  return (
    <section className="rounded-xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Stethoscope className="h-4 w-4" /> Diagnose this ISP
        </h3>
        <div className="flex gap-2">
          {isOwner && (
            <Button size="sm" variant="outline" onClick={exportAll} disabled={exporting}>
              <Download className="mr-1 h-3.5 w-3.5" /> {exporting ? "Preparing…" : "Export all data"}
            </Button>
          )}
          <Button size="sm" onClick={() => (open ? q.refetch() : setOpen(true))} disabled={q.isFetching}>
            {q.isFetching ? "Checking…" : open ? "Check again" : "Check last 7 days"}
          </Button>
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Failed SMS, payments, M-Pesa callbacks, router commands, assistant errors and routers offline, in one place.</p>
      {open && q.isLoading && <Skeleton className="mt-3 h-24 w-full" />}
      {q.isError && <p className="mt-3 text-sm text-danger">{errorMessage(q.error)}</p>}
      {d && (
        <div className="mt-3 space-y-3 text-sm">
          {d.issues.length === 0 ? (
            <p className="flex items-center gap-2 text-success">
              <CheckCircle2 className="h-4 w-4" /> Nothing failing in the last {d.days} days.
            </p>
          ) : (
            <ul className="space-y-1">
              {d.issues.map((i) => (
                <li key={i} className="flex items-start gap-2 text-warning">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {i}
                </li>
              ))}
            </ul>
          )}
          <Detail title="Failed SMS" rows={d.sms.recentFailures.map((r) => `${formatDate(r.at)} · ${r.provider ?? r.channel} · ${r.to ?? ""} · ${r.error ?? "no reason given"}`)} />
          <Detail title="Failed customer payments" rows={d.payments.recentFailures.map((r) => `${formatDate(r.at)} · ${r.provider} · KES ${r.amount} · ${r.reason ?? ""}`)} />
          <Detail title="M-Pesa callbacks rejected" rows={d.mpesaCallbacks.map((r) => `${r.count} ${r.result} · ${r.lastError ?? ""}`)} />
          <Detail title="Router commands that failed" rows={d.routerCommands.recentFailures.map((r) => `${formatDate(r.at)} · ${r.action} · ${r.error ?? ""}`)} />
          <Detail title="Assistant handed chats to staff" rows={d.assistantHandoffs.map((r) => `${r.count} × ${r.reason}`)} />
          <Detail title="Webhooks to their systems" rows={d.webhooks.filter((w) => w.status !== "delivered").map((w) => `${w.count} ${w.status} · ${w.lastError ?? ""}`)} />
          <Detail
            title="Routers"
            rows={d.routers.map((r) => `${r.name}: ${r.status}${r.lastHeartbeatAt ? `, last heartbeat ${formatDate(r.lastHeartbeatAt)}` : ""}${r.lastError ? ` · ${r.lastError}` : ""}`)}
          />
          <Detail title="Open outages" rows={d.openIncidents.map((r) => `${r.title} (${r.status}) since ${formatDate(r.at)}`)} />
          <Detail title="Imports with errors" rows={d.imports.map((r) => `${r.file}: ${r.errors} errors (${r.status})`)} />
        </div>
      )}
    </section>
  );
}

function Detail({ title, rows }: { title: string; rows: string[] }) {
  if (!rows.length) return null;
  return (
    <details className="rounded-lg border border-border/60 px-3 py-2">
      <summary className="cursor-pointer text-xs font-semibold">
        {title} ({rows.length})
      </summary>
      <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
        {rows.map((r, i) => (
          <li key={i} className="break-words">{r}</li>
        ))}
      </ul>
    </details>
  );
}
