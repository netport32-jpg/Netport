import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, HelpCircle, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAppDate } from "@/components/customer/helpers";
import { toast } from "@/hooks/use-toast";
import { api, errorMessage } from "@/lib/api";
import { connectionCheckApi } from "@/lib/connection-check";
import { timeText } from "@/lib/visit-times";

/** Why the internet is off, in one answer with one thing to do. Says so when we don't know. */
export function ConnectionCheckCard() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["connection-check"],
    queryFn: connectionCheckApi.mine,
    refetchInterval: (x) => (x.state.data?.step === "wait" ? 30_000 : 2 * 60_000),
  });
  const resume = useMutation({
    mutationFn: () => api.post<{ expiresAt: string | null }>("/me/subscription/resume"),
    onSuccess: () => {
      toast({ title: "Welcome back", description: "Internet is coming back on." });
      void qc.invalidateQueries({ queryKey: ["subscription"] });
      void qc.invalidateQueries({ queryKey: ["connection-check"] });
    },
    onError: (e) => toast({ title: "Couldn't resume", description: errorMessage(e), variant: "destructive" }),
  });
  const a = q.data;
  const again = (
    <Button size="lg" variant="outline" onClick={() => q.refetch()} disabled={q.isFetching}>{q.isFetching ? "Checking…" : "Check again"}</Button>
  );
  if (q.isLoading) return <Skeleton className="h-28 w-full rounded-xl" />;
  const online = a?.cause === "online";
  const Icon = online ? CheckCircle2 : !a || a.cause === "unknown" ? HelpCircle : WifiOff;
  return (
    <section aria-labelledby="connection-check" className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <p className="eyebrow text-muted-foreground">Your internet</p>
      <div className="mt-2 flex gap-3">
        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${online ? "text-success" : "text-muted-foreground"}`} aria-hidden />
        <div className="min-w-0 flex-1" role="status">
          <h2 id="connection-check" className="font-semibold">{a?.title ?? "Couldn't check your internet"}</h2>
          <p className="mt-0.5 break-words text-sm text-muted-foreground">{a?.text ?? errorMessage(q.error, "Check your connection and try again.")}</p>
          {a?.until && <p className="mt-1 text-sm font-medium">{formatAppDate(a.until, true)}</p>}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {a?.step === "pay" && <Button asChild size="lg"><Link to="/app/subscription">Pay now</Link></Button>}
        {a?.step === "resume" && <Button size="lg" onClick={() => resume.mutate()} disabled={resume.isPending}>{resume.isPending ? "Turning on…" : "Resume now"}</Button>}
        {a?.step === "support" && (
          // Carried in memory, not in the address: what was found is about this customer.
          <Button asChild size="lg"><Link to="/app/support" state={{ finding: a.finding }}>Contact support</Link></Button>
        )}
        {(!a || a.step === "wait" || a.step === "restart") && again}
        {a && <span className="text-xs text-muted-foreground">Checked at {timeText(a.checkedAt)}</span>}
      </div>
    </section>
  );
}
