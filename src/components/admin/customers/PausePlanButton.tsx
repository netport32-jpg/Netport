import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PauseCircle, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { Subscription } from "@/lib/types";

/**
 * Pause a customer's plan for them (up to 90 days), or resume it. Unlike Suspend, the days left
 * are kept and added back, so it's for holidays and agreed breaks, not unpaid accounts.
 */
export function PausePlanButton({ customerId, subscription }: { customerId: string; subscription: Subscription | null }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState("14");
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
  const pause = useMutation({
    mutationFn: () => api.post<{ pausedUntil: string }>(`/customers/${customerId}/pause`, { days: Number(days) }),
    onSuccess: (r) => {
      toast({ title: "Plan paused", description: `Internet is off until ${formatDate(r.pausedUntil)}; the days left are kept.` });
      setOpen(false);
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't pause", description: errorMessage(e), variant: "destructive" }),
  });
  const resume = useMutation({
    mutationFn: () => api.post<{ expiresAt: string | null }>(`/customers/${customerId}/resume`),
    onSuccess: (r) => {
      toast({ title: "Plan resumed", description: r.expiresAt ? `Now runs to ${formatDate(r.expiresAt)}.` : undefined });
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't resume", description: errorMessage(e), variant: "destructive" }),
  });
  if (!subscription) return null;
  if (subscription.status === "paused") {
    return (
      <Button variant="outline" disabled={resume.isPending} onClick={() => resume.mutate()} title={subscription.pausedUntil ? `Paused until ${formatDate(subscription.pausedUntil)}` : undefined}>
        <PlayCircle className="mr-1 h-4 w-4" /> Resume plan
      </Button>
    );
  }
  if (subscription.status !== "active") return null;
  const n = Number(days);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <PauseCircle className="mr-1 h-4 w-4" /> Pause plan
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pause this plan</DialogTitle>
          <DialogDescription>Internet stops now. The days left are kept and added back when the pause ends or you resume it. Use Suspend for unpaid accounts instead.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="pause-days">Days (1–90)</Label>
          <Input id="pause-days" type="number" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} />
        </div>
        <DialogFooter>
          <Button disabled={pause.isPending || !(n >= 1 && n <= 90)} onClick={() => pause.mutate()}>
            {pause.isPending ? "Pausing…" : `Pause for ${n || 0} days`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
