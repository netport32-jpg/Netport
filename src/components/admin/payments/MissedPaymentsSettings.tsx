import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SearchCheck } from "lucide-react";
import { SectionHeader } from "@/components/admin/settings/SectionHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { missedPaymentsApi, type MissedPaymentCheck } from "@/lib/statements-api";

const KEY = ["admin", "missed-payments"];
const when = (d: string) => formatDate(d, { dateStyle: "medium", timeStyle: "short" });

/** Settings, next to the Paybill and Till accounts: ask M-Pesa for payments NetPort never heard about. */
export function MissedPaymentsSettings() {
  const q = useQuery({ queryKey: KEY, queryFn: missedPaymentsApi.list });
  if (q.isLoading) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (!q.error && !q.data?.length) return null;
  return (
    <article id="missed-payments" className="scroll-mt-24 space-y-4 rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader icon={SearchCheck} guide="missed" title="Find missed payments" subtitle="NetPort asks M-Pesa every 15 minutes for payments it was not told about, and adds them." />
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">This needs Safaricom's approval.</span> Write to apisupport@safaricom.co.ke and ask for "Pull Transactions" for your Paybill or Till, then switch it on here. Until then, import your statement on the Payments page.
      </p>
      {q.error ? (
        <div className="space-y-2">
          <p className="text-sm text-danger">{errorMessage(q.error)}</p>
          <Button variant="outline" size="sm" onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : (
        <ul className="space-y-3">{q.data!.map((a) => <Account key={a.accountId} a={a} />)}</ul>
      )}
    </article>
  );
}

function Account({ a }: { a: MissedPaymentCheck }) {
  const qc = useQueryClient();
  const [opening, setOpening] = useState(false);
  const [number, setNumber] = useState(a.nominatedNumber ?? "");
  const done = (r: MissedPaymentCheck) => qc.setQueryData<MissedPaymentCheck[]>(KEY, (l) => l?.map((x) => (x.accountId === r.accountId ? r : x)));
  const set = useMutation({
    mutationFn: (enabled: boolean) => missedPaymentsApi.set(a.accountId, enabled ? { enabled, nominatedNumber: number.trim() } : { enabled }),
    onSuccess: (r) => {
      done(r);
      setOpening(false);
      toast({ title: r.enabled ? "Switched on" : "Switched off" });
    },
    onError: (e) => toast({ title: "Not switched on", description: errorMessage(e), variant: "destructive" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const check = useMutation({
    mutationFn: () => missedPaymentsApi.check(a.accountId),
    onSuccess: (r) => {
      done(r);
      const found = r.recoveredCount - a.recoveredCount;
      if (r.lastError) toast({ title: "M-Pesa could not be asked", description: r.lastError, variant: "destructive" });
      else toast({ title: found > 0 ? `${found} missed payment${found === 1 ? "" : "s"} found` : "No missed payments" });
      void qc.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
    onError: (e) => toast({ title: "Not checked", description: errorMessage(e), variant: "destructive" }),
  });
  const label = `Find missed payments for ${a.accountName}`;

  return (
    <li className="space-y-3 rounded-lg border border-border bg-surface-sunken p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-semibold">{a.accountName}</p>
          <p className="text-xs text-muted-foreground">{a.number}</p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status="check" tone={!a.enabled ? "neutral" : a.lastError ? "warning" : "success"} label={!a.enabled ? "Off" : a.lastError ? "Not working" : "On"} />
          <Switch aria-label={label} checked={a.enabled || opening} disabled={set.isPending} onCheckedChange={(v) => (v ? setOpening(true) : a.enabled ? set.mutate(false) : setOpening(false))} />
        </div>
      </div>
      {opening && !a.enabled && (
        <div className="space-y-1.5">
          <Label htmlFor={`nominated-${a.accountId}`}>Phone number Safaricom has for this Paybill or Till</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input id={`nominated-${a.accountId}`} inputMode="tel" placeholder="07…" value={number} onChange={(e) => setNumber(e.target.value)} />
            <Button disabled={!number.trim() || set.isPending} onClick={() => set.mutate(true)}>{set.isPending ? "Asking M-Pesa…" : "Switch on"}</Button>
          </div>
          <p className="text-xs text-muted-foreground">It is the number in your organisation details on the M-Pesa portal.</p>
        </div>
      )}
      {a.lastError && <p className="text-sm text-warning">{a.lastError}</p>}
      {a.gapFrom && a.gapTo && (
        <p className="text-sm text-warning">M-Pesa only looks back 48 hours. Import a statement that covers {when(a.gapFrom)} to {when(a.gapTo)}.</p>
      )}
      {a.enabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p>
            {a.lastCheckedAt ? `Last asked ${when(a.lastCheckedAt)}` : "Not asked yet"}
            {a.recoveredCount > 0 ? ` · ${a.recoveredCount} found so far` : ""}
          </p>
          <Button size="sm" variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? "Asking…" : "Check now"}</Button>
        </div>
      )}
    </li>
  );
}
