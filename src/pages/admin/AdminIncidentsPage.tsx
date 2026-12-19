import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Plus, Settings2, Siren, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ui/empty-state";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { IncidentDetailPanel } from "@/components/admin/incidents/IncidentDetailPanel";
import { DeclareIncidentDialog } from "@/components/admin/incidents/DeclareIncidentDialog";
import { IncidentSettingsDialog } from "@/components/admin/incidents/IncidentSettingsDialog";
import { IncidentStatusBadge, SeverityBadge } from "@/components/admin/incidents/badges";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { incidentsApi, SIGNAL_LABEL } from "@/lib/incidents-api";
import { cn } from "@/lib/utils";

type Filter = "open" | "resolved" | "all";

/**
 * Outages (MASTER_PLAN §8.2). The correlator opens incidents from router heartbeats, uplinks and
 * session drops; staff confirm, keep customers posted, and resolve. Support agents can watch.
 */
export default function AdminIncidentsPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { can } = useAdminPermissions();
  const [filter, setFilter] = useState<Filter>("open");
  const [declaring, setDeclaring] = useState(false);
  const [settings, setSettings] = useState(false);
  const list = useQuery({
    queryKey: ["admin", "incidents", filter],
    queryFn: () => incidentsApi.list(filter),
    // Live view: new detections show up without a reload.
    refetchInterval: 30_000,
  });
  const rows = list.data?.data ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Outages</h1>
          <p className="text-sm text-muted-foreground">Found automatically when routers stop reporting, uplinks fail or many customers drop at once.</p>
        </div>
        <div className="flex gap-2">
          {can("settings.manage") && (
            <Button variant="outline" onClick={() => setSettings(true)}>
              <Settings2 className="mr-1 h-4 w-4" /> Settings & on-call
            </Button>
          )}
          {can("network.incidents") && (
            <Button onClick={() => setDeclaring(true)}>
              <Plus className="mr-1 h-4 w-4" /> Declare an outage
            </Button>
          )}
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(280px,380px)_1fr]">
        <section className={cn("space-y-3", id && "hidden lg:block")} aria-label="Incidents">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
            <TabsList>
              <TabsTrigger value="open">Open</TabsTrigger>
              <TabsTrigger value="resolved">Resolved</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
          {list.isLoading ? (
            <Skeleton className="h-40 rounded-xl" />
          ) : list.isError ? (
            <p className="text-sm text-danger">{errorMessage(list.error)}</p>
          ) : rows.length === 0 ? (
            <EmptyState
              icon={filter === "open" ? CheckCircle2 : Siren}
              title={filter === "open" ? "No outages right now" : "Nothing here yet"}
              description={filter === "open" ? "Routers are checked every minute. You'll be paged if one goes quiet." : undefined}
            />
          ) : (
            <ul className="space-y-2">
              {rows.map((i) => (
                <li key={i.id}>
                  <Link
                    to={`/admin/incidents/${i.id}`}
                    className={cn(
                      "block rounded-xl border bg-card p-4 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      i.id === id ? "border-primary ring-1 ring-primary" : "border-border",
                    )}
                    aria-current={i.id === id ? "page" : undefined}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">{i.ref}</span>
                      <IncidentStatusBadge status={i.status} />
                      {i.customerImpact && <SeverityBadge severity={i.severity} />}
                    </div>
                    <p className="mt-1 font-semibold leading-snug">{i.title}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                      <span>{SIGNAL_LABEL[i.signal]}</span>
                      <span>{i.status === "resolved" && i.resolvedAt ? `resolved ${relativeTime(i.resolvedAt)}` : `since ${relativeTime(i.startedAt)}`}</span>
                      {i.customerImpact ? (
                        <span className="inline-flex items-center gap-1">
                          <Users className="h-3 w-3" aria-hidden /> {i.affectedCount} affected
                        </span>
                      ) : (
                        <span>No customers cut off</span>
                      )}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Incident detail" className={cn(!id && "hidden lg:block")}>
          {id ? (
            <IncidentDetailPanel id={id} onBack={() => navigate("/admin/incidents")} />
          ) : (
            <div className="grid h-full min-h-48 place-items-center rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              Pick an outage to see who is affected, keep them posted and resolve it.
            </div>
          )}
        </section>
      </div>

      <DeclareIncidentDialog open={declaring} onOpenChange={setDeclaring} onDeclared={(i) => navigate(`/admin/incidents/${i.id}`)} />
      <IncidentSettingsDialog open={settings} onOpenChange={setSettings} />
    </div>
  );
}
