import { useQuery } from "@tanstack/react-query";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";

/** Read only: old repeated payments that reports used to count as income. */
export function DuplicatesReport() {
  const report = useQuery({ queryKey: ["admin", "payment-duplicates"], queryFn: () => adminApi.paymentDuplicates({ limit: 100 }) });
  if (report.isLoading) return <Skeleton className="h-24 w-full" />;
  if (!report.data) return <p className="text-sm text-danger">{errorMessage(report.error)}</p>;
  const d = report.data;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-xs">
      <div>
        <h2 className="text-sm font-semibold">Repeated payments in old reports</h2>
        <p className="text-sm text-muted-foreground">
          {d.meta.total === 0 ? (
            "None found. Your past income figures did not count any payment twice."
          ) : (
            <>
              {d.meta.total} repeated {d.meta.total === 1 ? "record" : "records"} made past income look <Money amount={d.overstated} /> higher than it
              was. Customer balances were right, and reports no longer count them.
            </>
          )}
        </p>
      </div>
      {d.months.length > 0 && (
        <ul className="divide-y divide-border text-sm">
          {d.months.map((m) => (
            <li key={m.month} className="flex justify-between py-1.5">
              <span>{m.month}</span>
              <span className="text-muted-foreground">{m.count} · <Money amount={m.overstated} /></span>
            </li>
          ))}
        </ul>
      )}
      {d.data.length > 0 && (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto text-xs">
          {d.data.map((p) => (
            <li key={p.paymentId} className="flex flex-wrap justify-between gap-2 py-1.5">
              <span>{formatDate(p.paidAt)} · {p.customerName ?? "No customer"}</span>
              <span className="font-mono">{p.code ?? "No code"}</span>
              <Money amount={p.amount} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
