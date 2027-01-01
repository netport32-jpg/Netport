import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Truck, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AskVisitTime } from "@/components/customer/AskVisitTime";
import { useAuth } from "@/stores/auth";
import { errorMessage } from "@/lib/api";
import { jobsApi } from "@/lib/operations-api";
import { windowText } from "@/lib/visit-times";

/**
 * "Your technician" (MASTER_PLAN §8.3): a visit that's booked, on the way or on site, and a one-tap
 * confirmation that the work is done (instead of reading out the SMS code).
 */
export function TechnicianVisitCard() {
  const session = useAuth((s) => s.session);
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["me", "jobs"],
    queryFn: jobsApi.mine,
    enabled: session?.role === "subscriber",
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === "en_route" || j.status === "on_site") ? 30_000 : 5 * 60_000),
  });
  const confirm = useMutation({
    mutationFn: (id: string) => jobsApi.confirm(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me", "jobs"] });
      toast.success("Thanks, the technician can finish up");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const job = data?.find((j) => j.status === "on_site" || j.status === "en_route" || j.status === "scheduled") ?? data?.find((j) => j.status === "open" && j.canAskTime);
  if (!job) return null;
  const who = job.technician ?? "Our technician";
  return (
    <div role="status" aria-live="polite" className="mb-4 flex gap-3 rounded-xl border border-primary/30 bg-primary-soft p-4">
      {job.status === "en_route" ? <Truck className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden /> : <Wrench className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />}
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold">
          {job.status === "en_route" ? `${who} is on the way` : job.status === "on_site" ? `${who} is with you` : job.status === "open" ? (job.missedAt ? "Sorry, we missed your visit" : `${job.typeLabel}: no time yet`) : `${job.typeLabel} booked`}
        </p>
        <p className="mt-0.5 text-muted-foreground">
          {job.status === "scheduled" ? (windowText(job.scheduledStart, job.scheduledEnd) ?? "We'll tell you when it's scheduled.") : job.status === "open" ? "We'll tell you when it's scheduled." : job.status === "on_site" ? "When everything works, confirm here." : "You'll get an SMS when they arrive."}
          {" "}Ref {job.ref}.
        </p>
        {job.canConfirm && (
          <Button size="sm" className="mt-2" onClick={() => confirm.mutate(job.id)} disabled={confirm.isPending}>
            <CheckCircle2 className="mr-1 h-4 w-4" /> The work is done
          </Button>
        )}
        {job.confirmedAt && <p className="mt-1 text-xs text-success">You confirmed. Thank you.</p>}
        {(job.status === "scheduled" || job.status === "open") && <AskVisitTime key={job.id} job={job} />}
      </div>
    </div>
  );
}
