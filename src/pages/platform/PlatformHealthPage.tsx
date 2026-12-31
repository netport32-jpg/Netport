import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { HeartPulse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { HealthBadge, HealthReasons } from "@/components/platform/TenantOps";
import { RouterOsVersionsCard } from "@/components/platform/RouterOsVersionsCard";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { saasOpsApi } from "@/lib/s10-api";

/** Every ISP, the ones that need a call first. */
export default function PlatformHealthPage() {
  const q = useQuery({ queryKey: ["plat", "health"], queryFn: saasOpsApi.health });
  const rows = q.data ?? [];
  const red = rows.filter((r) => r.level === "red").length;
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">ISP health</h1>
        <p className="text-sm text-muted-foreground">
          {rows.length ? (red ? `${red} of ${rows.length} need a call. ` : "No ISP needs a call. ") : ""}
          Checked every hour.
        </p>
      </header>
      {q.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Could not load ISP health" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState icon={HeartPulse} title="Nothing to show yet" description="Scores appear within an hour of an ISP signing up." />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border/60 bg-card">
          {rows.map((r) => (
            <li key={r.tenantId} className="grid gap-2 px-4 py-3 sm:grid-cols-[14rem_1fr_auto] sm:items-start">
              <div>
                <Link to={`/platform/tenants/${r.tenantId}`} className="font-medium hover:underline">
                  {r.name}
                </Link>
                <p className="text-xs capitalize text-muted-foreground">
                  {r.planTier} · {r.status.replace("_", " ")}
                </p>
              </div>
              {r.reasons.length ? <HealthReasons reasons={r.reasons} /> : <p className="text-sm text-muted-foreground">Nothing needs attention</p>}
              <div className="sm:text-right">
                <HealthBadge level={r.level} />
                <p className="mt-1 text-xs text-muted-foreground">since {relativeTime(r.levelSince)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <RouterOsVersionsCard />
    </div>
  );
}
