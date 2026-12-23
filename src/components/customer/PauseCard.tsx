import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PauseCircle, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { api, errorMessage } from "@/lib/api";
import { formatAppDate } from "@/components/customer/helpers";
import type { Subscription } from "@/lib/types";

/**
 * Pause my plan (holiday, travel). Shown only when the ISP turns it on. Internet stops, the days
 * left are kept, and they come back when the customer resumes or the pause ends.
 */
export function PauseCard({ sub, maxDays }: { sub: Subscription; maxDays: number }) {
  const qc = useQueryClient();
  const [days, setDays] = useState(Math.min(7, maxDays));
  const [confirming, setConfirming] = useState(false);
  const done = () => void qc.invalidateQueries({ queryKey: ["subscription"] });
  const pause = useMutation({
    mutationFn: () => api.post<{ pausedUntil: string }>("/me/subscription/pause", { days }),
    onSuccess: (r) => {
      toast({ title: "Plan paused", description: `Your internet is off until ${formatAppDate(r.pausedUntil, true)}. Your days are kept.` });
      setConfirming(false);
      done();
    },
    onError: (e) => toast({ title: "Couldn't pause", description: errorMessage(e), variant: "destructive" }),
  });
  const resume = useMutation({
    mutationFn: () => api.post<{ expiresAt: string | null }>("/me/subscription/resume"),
    onSuccess: (r) => {
      toast({ title: "Welcome back", description: r.expiresAt ? `Your plan now runs to ${formatAppDate(r.expiresAt, true)}. Internet is coming back on.` : "Internet is coming back on." });
      done();
    },
    onError: (e) => toast({ title: "Couldn't resume", description: errorMessage(e), variant: "destructive" }),
  });

  if (sub.status === "paused") {
    return (
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <p className="flex items-center gap-2 font-semibold">
          <PauseCircle className="h-5 w-5 text-muted-foreground" /> Your plan is paused
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {sub.pausedUntil ? `It turns back on by itself on ${formatAppDate(sub.pausedUntil, true)}. ` : ""}The days you had left are kept and added back.
        </p>
        <Button size="lg" className="mt-4 w-full" disabled={resume.isPending} onClick={() => resume.mutate()}>
          <PlayCircle className="mr-2 h-5 w-5" /> {resume.isPending ? "Turning on…" : "Resume now"}
        </Button>
      </section>
    );
  }
  if (sub.status !== "active") return null;
  const options = [3, 7, 14, 30, 60, 90].filter((d) => d <= maxDays);
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <p className="flex items-center gap-2 font-semibold">
        <PauseCircle className="h-5 w-5 text-primary" /> Going away?
      </p>
      <p className="mt-1 text-sm text-muted-foreground">Pause your plan and keep the days you've paid for. Internet stops while paused.</p>
      {!confirming ? (
        <Button size="lg" variant="outline" className="mt-4 w-full" onClick={() => setConfirming(true)}>
          Pause my plan
        </Button>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="How long">
            {options.map((d) => (
              <Button key={d} type="button" size="sm" role="radio" aria-checked={days === d} variant={days === d ? "default" : "outline"} onClick={() => setDays(d)}>
                {d} days
              </Button>
            ))}
          </div>
          <p className="text-sm">
            Internet goes off now and comes back on {formatAppDate(new Date(Date.now() + days * 86_400_000).toISOString(), true)}. You can resume earlier.
          </p>
          <div className="flex gap-2">
            <Button size="lg" className="flex-1" disabled={pause.isPending} onClick={() => pause.mutate()}>
              {pause.isPending ? "Pausing…" : `Pause for ${days} days`}
            </Button>
            <Button size="lg" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
