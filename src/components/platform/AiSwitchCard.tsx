import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Power } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { platformAssistantApi } from "@/lib/s9-api";

const KEY = ["platform", "ai-switch"];

/** One button that stops AI at every ISP, also those using their own AI key. */
export function AiSwitchCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: platformAssistantApi.aiSwitch });
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const off = q.data?.off ?? false;
  const word = off ? "Switch AI on again" : "Switch off AI for everyone";
  const save = useMutation({
    mutationFn: () => platformAssistantApi.setAi(off, reason.trim()),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r);
      setAsking(false);
      setReason("");
      toast.success(r.off ? "AI is off at every ISP" : "AI is on again");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section className="rounded-2xl border border-border/60 bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="flex flex-wrap items-center gap-2 font-display text-lg font-bold">
            <Power className="h-5 w-5 text-primary" aria-hidden /> AI for all ISPs
            {q.data && <StatusBadge status="ai" label={off ? "Off" : "On"} tone={off ? "danger" : "success"} />}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {off ? "Every chat goes to the ISP's own team. Nothing else has changed." : "For an emergency. New chats go to each ISP's own team at once. Each ISP's settings and credit stay as they are."}
          </p>
        </div>
        {q.data && !asking && <Button variant={off ? "default" : "destructive"} onClick={() => setAsking(true)}>{word}</Button>}
      </div>
      {q.isLoading && <Skeleton className="mt-3 h-8" />}
      {q.isError && <p className="mt-3 text-sm text-danger">{errorMessage(q.error)}</p>}
      {q.data?.changedAt && <p className="mt-3 break-words text-sm">Switched {off ? "off" : "on"} {formatDate(q.data.changedAt)} by {q.data.changedBy}: {q.data.reason}</p>}
      {asking && (
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="ai-why">Why?</Label>
            <Input id="ai-why" autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant={off ? "default" : "destructive"} disabled={reason.trim().length < 5 || save.isPending}>{save.isPending ? "Saving…" : word}</Button>
            <Button type="button" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
