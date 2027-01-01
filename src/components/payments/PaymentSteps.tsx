import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Circle, Clock, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { paymentSteps, type PaymentStep } from "@/lib/payment-steps-api";
import { cn } from "@/lib/utils";

const TITLE: Record<PaymentStep["key"], string> = { received: "Received", matched: "Matched", credited: "Credited", online: "Internet on" };
const LOOK = {
  done: { icon: CheckCircle2, tone: "text-success", label: "done" },
  waiting: { icon: Clock, tone: "text-muted-foreground", label: "waiting" },
  stuck: { icon: AlertTriangle, tone: "text-warning", label: "needs attention" },
  skipped: { icon: Circle, tone: "text-muted-foreground", label: "not needed" },
} as const;

/** One payment step by step, with the time of each and what happens next. For staff and for the customer. */
export function PaymentSteps({ paymentId, asStaff = false }: { paymentId: string; asStaff?: boolean }) {
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["payment-steps", asStaff, paymentId],
    queryFn: () => paymentSteps(paymentId, asStaff),
    // Somebody may be waiting for the internet to come on.
    refetchInterval: (q) => (q.state.data?.steps.some((s) => s.state === "waiting") ? 10_000 : false),
  });
  if (isLoading) return <Skeleton className="h-40 w-full rounded-lg" aria-label="Loading" />;
  if (error || !data) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p className="text-danger">{errorMessage(error, "Couldn't load this payment.")}</p>
        <Button variant="outline" onClick={() => void refetch()} disabled={isFetching}>
          {isFetching ? "Trying…" : "Try again"}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {data.note && <p className="rounded-lg bg-surface-sunken p-3 text-sm">{data.note}</p>}
      <ol className="space-y-4">
        {data.steps.map((s) => {
          const { icon: Icon, tone, label } = LOOK[s.state];
          return (
            <li key={s.key} className="flex gap-3">
              <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", tone)} aria-hidden />
              <div className="min-w-0 flex-1 text-sm">
                <p className={cn("font-medium", s.state === "skipped" && "text-muted-foreground")}>
                  {TITLE[s.key]} <span className="sr-only">: {label}</span>
                  {s.at && <span className="ml-1 text-xs font-normal text-muted-foreground">{formatDate(s.at, { dateStyle: "medium", timeStyle: "short" })}</span>}
                </p>
                {s.text && <p className="break-words text-muted-foreground">{s.text}</p>}
                {s.next && <p className="mt-1 break-words">{s.next}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A small button that opens the steps of one payment. */
export function PaymentStepsButton({ paymentId, asStaff = false, className }: { paymentId: string; asStaff?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" className={className} onClick={() => setOpen(true)} aria-label="What happened to this payment">
        <ListChecks className="mr-1 h-3.5 w-3.5" aria-hidden /> Steps
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>What happened to this payment</DialogTitle>
            <DialogDescription>From the money arriving to the internet being on.</DialogDescription>
          </DialogHeader>
          {open && <PaymentSteps paymentId={paymentId} asStaff={asStaff} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
