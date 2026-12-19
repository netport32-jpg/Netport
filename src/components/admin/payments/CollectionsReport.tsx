import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BarChart3 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { paymentRoutingApi, type CollectionsGroup } from "@/lib/payment-routing-api";
import { formatCurrency } from "@/lib/format";

/** Today in Nairobi as YYYY-MM-DD (the API's day boundaries are Nairobi days). */
const nairobiDay = (offsetDays = 0) => new Date(Date.now() + 3 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

const GROUPS: { value: CollectionsGroup; label: string }[] = [
  { value: "router", label: "By router" },
  { value: "site", label: "By site" },
  { value: "account", label: "By account" },
];

/** Money received, split the way co-owned towers and partners settle up. */
export function CollectionsReport() {
  const [groupBy, setGroupBy] = useState<CollectionsGroup>("router");
  const [from, setFrom] = useState(() => nairobiDay(-29));
  const [to, setTo] = useState(() => nairobiDay());
  const valid = !!from && !!to && from <= to;

  const report = useQuery({
    queryKey: ["admin", "collections", groupBy, from, to],
    queryFn: () => paymentRoutingApi.collections({ groupBy, from, to }),
    enabled: valid,
    placeholderData: (prev) => prev,
  });
  const data = report.data;
  const max = Math.max(1, ...(data?.rows.map((r) => r.received) ?? [1]));

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <ToggleGroup type="single" value={groupBy} onValueChange={(v) => v && setGroupBy(v as CollectionsGroup)} variant="outline" size="sm">
          {GROUPS.map((g) => <ToggleGroupItem key={g.value} value={g.value}>{g.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex gap-2">
          <div className="space-y-1">
            <Label htmlFor="col-from" className="text-xs">From</Label>
            <Input id="col-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-9 w-40" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="col-to" className="text-xs">To</Label>
            <Input id="col-to" type="date" value={to} min={from} max={nairobiDay()} onChange={(e) => setTo(e.target.value)} className="h-9 w-40" />
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex items-baseline justify-between border-b border-border bg-surface-sunken px-4 py-3">
          <span className="text-sm text-muted-foreground">Received</span>
          <span className="text-lg font-semibold tabular-nums">{data ? formatCurrency(data.total) : "—"}</span>
        </div>
        {report.isLoading ? (
          <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}</div>
        ) : !data?.rows.length ? (
          <EmptyState icon={BarChart3} title="No payments in this period" description="Successful payments show here, split by where they were collected." className="py-10" />
        ) : (
          <ul className="divide-y divide-border">
            {data.rows.map((r) => (
              <li key={r.key ?? "none"} className="px-4 py-3">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="truncate font-medium">{r.label}</span>
                  <span className="shrink-0 tabular-nums">
                    {formatCurrency(r.received)} <span className="text-xs text-muted-foreground">· {r.count} {r.count === 1 ? "payment" : "payments"} · {Math.round((r.received / Math.max(1, data.total)) * 100)}%</span>
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div className="h-full rounded-full bg-primary" style={{ width: `${(r.received / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
