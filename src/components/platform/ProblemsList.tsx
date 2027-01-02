import { useQuery } from "@tanstack/react-query";
import { AlertOctagon, AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { platformApi, type IspProblem } from "@/lib/platform-api";

const AREA: Record<IspProblem["area"], string> = { payments: "Payments", sms: "SMS", email: "Email", routers: "Routers", jobs: "Background work", sign_in: "Sign-in", tax: "Tax invoices" };

export const useProblems = (tenantId: string) =>
  useQuery({ queryKey: ["plat", "problems", tenantId], queryFn: () => platformApi.tenantProblems(tenantId), enabled: !!tenantId, refetchInterval: 60_000 });

/** What is wrong at one ISP right now, worst first. A line goes by itself when the fault ends. */
export function ProblemsList({ tenantId }: { tenantId: string }) {
  const q = useProblems(tenantId);
  if (q.isLoading) return <Skeleton className="h-40 rounded-xl" />;
  if (q.isError || !q.data) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-danger">{errorMessage(q.error)}</p>
        <Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button>
      </div>
    );
  }
  const { problems, checkedAt, notChecked } = q.data;
  return (
    <section className="space-y-3" aria-label="Problems">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <p>Checked {formatDate(checkedAt, { timeStyle: "short" })}. A line goes by itself when the fault ends.</p>
        <Button size="sm" variant="outline" disabled={q.isFetching} onClick={() => q.refetch()}>{q.isFetching ? "Checking…" : "Check again"}</Button>
      </div>
      {notChecked.length > 0 && <p className="text-sm text-warning">Could not check {notChecked.join(" and ")} just now.</p>}
      {problems.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-border p-4 text-sm"><CheckCircle2 className="h-5 w-5 text-success" aria-hidden /> Nothing is failing now.</p>
      ) : (
        <ul className="space-y-3">
          {problems.map((p) => {
            const urgent = p.level === "urgent";
            const Icon = urgent ? AlertOctagon : AlertTriangle;
            return (
              <li key={p.key} className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-start gap-3">
                  <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${urgent ? "text-danger" : "text-warning"}`} aria-hidden />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="break-words font-semibold">{p.title}</h3>
                      <StatusBadge status="lead" label={urgent ? "Urgent" : "Look soon"} tone={urgent ? "danger" : "warning"} />
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {[
                        AREA[p.area],
                        p.since && `since ${formatDate(p.since, { dateStyle: "medium", timeStyle: "short" })}`,
                        p.times && p.times > 1 && `${p.times.toLocaleString("en-KE")} times`,
                        p.everyone ? "not only this ISP" : p.customers === null ? "customers affected: not known" : `${p.customers.toLocaleString("en-KE")} ${p.customers === 1 ? "customer" : "customers"} affected`,
                      ].filter(Boolean).join(" · ")}
                    </p>
                    <p className="break-words text-sm"><span className="font-medium">Next step:</span> {p.next}</p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
