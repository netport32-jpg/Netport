import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Hammer, HeartHandshake, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { formatCurrency, relativeTime } from "@/lib/format";
import { compensationApi, jobsApi, JOB_STATUS_LABEL, JOB_TYPE_LABEL, SEE_JOBS } from "@/lib/operations-api";

const describe = (seconds: number | null, amount: number | null) =>
  amount != null ? formatCurrency(amount) + " credit" : seconds != null ? (seconds % 86_400 === 0 ? `${seconds / 86_400} day(s)` : `${Math.round(seconds / 3600)} hour(s)`) : "";

/** Customer profile: their field jobs (§8.3) and what they were given as compensation (§26). */
export function CustomerFieldWorkPanel({ customerId }: { customerId: string }) {
  const { can, canAny } = useAdminPermissions();
  const seeJobs = canAny(SEE_JOBS) && (can("jobs.view") || can("jobs.manage"));
  const jobs = useQuery({ queryKey: ["admin", "jobs", "customer", customerId], queryFn: () => jobsApi.list({ customerId, status: "all" }), enabled: seeJobs });
  const comp = useQuery({ queryKey: ["admin", "compensation", "customer", customerId], queryFn: () => compensationApi.forCustomer(customerId) });
  const jobRows = jobs.data?.data ?? [];
  const compRows = comp.data ?? [];
  if (!seeJobs && compRows.length === 0) return null;
  if (jobRows.length === 0 && compRows.length === 0 && !can("jobs.manage")) return null;

  return (
    <section className="grid gap-4 rounded-xl border border-border bg-card p-5 shadow-xs md:grid-cols-2">
      {seeJobs && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-lg font-semibold"><Hammer className="h-4 w-4" aria-hidden /> Field jobs</h2>
            {can("jobs.manage") && (
              <Button variant="outline" size="sm" asChild>
                <Link to={`/admin/jobs?new=1&customerId=${customerId}`}><Plus className="mr-1 h-4 w-4" /> New job</Link>
              </Button>
            )}
          </div>
          {jobRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">None yet.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {jobRows.slice(0, 6).map((j) => (
                <li key={j.id} className="flex items-center justify-between gap-2 py-2">
                  <Link to={`/admin/jobs/${j.id}`} className="truncate hover:underline">
                    <span className="font-mono text-xs text-muted-foreground">{j.ref}</span> {JOB_TYPE_LABEL[j.type]}
                  </Link>
                  <StatusBadge status={j.status} label={JOB_STATUS_LABEL[j.status]} tone={j.status === "done" ? "success" : j.status === "cancelled" ? "neutral" : "info"} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="space-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><HeartHandshake className="h-4 w-4" aria-hidden /> Compensation</h2>
        {compRows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing given yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {compRows.slice(0, 6).map((c) => (
              <li key={`${c.ref}`} className="flex items-center justify-between gap-2 py-2">
                <span className="truncate">
                  <span className="font-mono text-xs text-muted-foreground">{c.ref}</span> {c.title}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {describe(c.seconds, c.amount)}
                  {c.appliedAt ? ` · ${relativeTime(c.appliedAt)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
