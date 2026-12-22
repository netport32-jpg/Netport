import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ClipboardCheck, LifeBuoy, WifiOff } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Money } from "@/components/ui/money";
import { GlobalSearch } from "@/components/admin/GlobalSearch";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { controlApi } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";

/** Customer-service home (MASTER_PLAN §7.2): find anyone fast, then the people likely to call. */
export default function AdminQueuePage() {
  const { can } = useAdminPermissions();
  const today = useQuery({ queryKey: ["dashboard", "today"], queryFn: controlApi.today, refetchInterval: 60_000 });
  // "Paid but not online" is a list of customers, so it needs the full list permission, not just search.
  const seesList = can("customers.view");
  const offline = useQuery({ queryKey: ["dashboard", "paid-not-online"], queryFn: controlApi.paidNotOnline, refetchInterval: 60_000, enabled: seesList });
  const support = today.data?.support;

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">Find a customer</h1>
        <GlobalSearch size="large" autoFocus />
      </header>

      <div className="grid gap-4 md:grid-cols-3">
        {support && (
          <Link to="/admin/tickets" className="rounded-xl border bg-card p-4 shadow-xs hover:bg-muted/40">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <LifeBuoy className="h-4 w-4 text-muted-foreground" /> My tickets
            </p>
            <p className="mt-2 text-2xl font-semibold num">{support.mine}</p>
            <p className="text-xs text-muted-foreground">
              {support.open} open in total{support.slaBreached ? ` · ${support.slaBreached} past SLA` : ""}
            </p>
          </Link>
        )}
        {today.data?.approvals && (
          <Link to="/admin/approvals" className="rounded-xl border bg-card p-4 shadow-xs hover:bg-muted/40">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <ClipboardCheck className="h-4 w-4 text-muted-foreground" /> Waiting for approval
            </p>
            <p className="mt-2 text-2xl font-semibold num">{today.data.approvals.waiting}</p>
            <p className="text-xs text-muted-foreground">Time extensions above someone's limit</p>
          </Link>
        )}
      </div>

      {seesList && (
      <section className="rounded-xl border bg-card shadow-xs" aria-labelledby="pno-title">
        <header className="flex items-center justify-between gap-2 border-b px-5 py-3">
          <div>
            <h2 id="pno-title" className="flex items-center gap-2 text-sm font-semibold">
              <WifiOff className="h-4 w-4 text-warning" /> Paid but not online
            </h2>
            <p className="text-xs text-muted-foreground">Paid in the last 24 hours, package running, but their router hasn't connected since. Call them before they call you.</p>
          </div>
        </header>
        {offline.isLoading ? (
          <div className="space-y-2 p-5">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : offline.error ? (
          <p className="p-5 text-sm text-danger">{errorMessage(offline.error)}</p>
        ) : !offline.data?.length ? (
          <p className="p-5 text-sm text-muted-foreground">Everyone who paid is online. 🎉</p>
        ) : (
          <ul className="divide-y">
            {offline.data.map((r) => (
              <li key={r.customerId}>
                <Link to={`/admin/customers/${r.customerId}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-muted/40">
                  <span className="min-w-[10rem] flex-1">
                    <span className="block text-sm font-medium">{r.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {r.accountNumber} · {r.phone}
                    </span>
                  </span>
                  <span className="text-sm">
                    <Money amount={r.amount} /> <span className="text-xs text-muted-foreground">paid {relativeTime(r.paidAt)}</span>
                  </span>
                  <span className="w-40 text-right text-xs text-muted-foreground">{r.lastSeenAt ? `last online ${relativeTime(r.lastSeenAt)}` : "never seen online"}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}
      {!seesList && (
        <p className="text-sm text-muted-foreground">Search by name, phone, account number, MAC or IP address, or M-Pesa code to open a customer.</p>
      )}
    </div>
  );
}
