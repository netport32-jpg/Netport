import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/hooks/use-toast";
import { adminApi, type AdminPayment, type HeldDecision, type HeldPayment } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate, railLabel } from "@/lib/format";
import { PossibleRepeatDialog, repeatQuestion, type RepeatAnswer, type RepeatQuestion } from "./PossibleRepeatDialog";

const when = (d: string) => formatDate(d, { dateStyle: "medium", timeStyle: "short" });

/** Equal payments close together where the first has no code yet: staff say if they are one or two. */
export function HeldPayments({ canDecide }: { canDecide: boolean }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<{ payment: HeldPayment; decision: HeldDecision } | null>(null);
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState<{ id: string; question: RepeatQuestion } | null>(null);
  const held = useQuery({ queryKey: ["admin", "payments", "held"], queryFn: () => adminApi.pageHeldPayments({ limit: 100 }) });

  const decide = useMutation({
    mutationFn: (v: { id: string; decision: HeldDecision; answer?: RepeatAnswer }) => adminApi.decideHeldPayment(v.id, { decision: v.decision, note: note.trim() || undefined, ...v.answer }),
    onSuccess: (p) => {
      toast({ title: p.status === "duplicate" ? "Closed as the same payment" : p.status === "success" ? "Payment credited" : "Choose the customer under Unmatched payments" });
      setAsk(null);
      setTarget(null);
      setNote("");
    },
    onError: (e, v) => {
      const question = repeatQuestion(e, v.answer);
      setAsk(question ? { id: v.id, question } : null);
      if (!question) toast({ title: "Couldn't save your decision", description: errorMessage(e), variant: "destructive" });
    },
    // Another person may have decided first: always show the current list.
    onSettled: () => qc.invalidateQueries({ queryKey: ["admin", "payments"] }),
  });

  if (held.isLoading) return <Skeleton className="h-32 w-full" />;
  if (held.error) return <p className="py-6 text-center text-sm text-danger">{errorMessage(held.error)}</p>;
  const rows = held.data?.data ?? [];
  if (!rows.length) {
    return <EmptyState icon={CopyCheck} title="Nothing to decide" description="Payments that may be the same money as another one wait here." />;
  }

  return (
    <>
      <ul className="space-y-3">
        {rows.map((p) => (
          <li key={p.id} className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-medium">
                {p.customerName ?? "Customer not known"}{" "}
                <span className="font-mono text-xs text-muted-foreground">{p.customerAccountNumber}</span>
              </p>
              <Money amount={p.amountReceived ?? p.amount} className="text-sm font-semibold" />
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <Side title="First payment, already credited" p={p.heldAgainst} />
              <Side title="Second payment, waiting" p={p} />
            </div>
            {canDecide && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setTarget({ payment: p, decision: "separate" })}>{p.customerId ? "Two payments: credit it" : "Two payments"}</Button>
                <Button size="sm" variant="outline" onClick={() => setTarget({ payment: p, decision: "same" })}>Same payment</Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <AlertDialog open={!!target} onOpenChange={(o) => !o && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{target?.decision === "separate" ? "Are they two payments?" : "Is it one payment?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {target?.decision === "separate"
                ? target.payment.customerId
                  ? "The second payment is added to the customer's account. Check that your M-Pesa statement shows two payments."
                  : "We do not know who paid the second one. It moves to Unmatched payments, where you choose the customer."
                : "Nothing more is added to the customer's account. The code goes to the first payment."}{" "}
              This can be decided only once.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="held-note">Note (optional)</Label>
            <Input id="held-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={decide.isPending} onClick={() => decide.mutate({ id: target!.payment.id, decision: target!.decision })}>
              {target?.decision === "separate" ? "Yes, two payments" : "Close as the same payment"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <PossibleRepeatDialog
        ask={ask?.question ?? null}
        pending={decide.isPending}
        onAnswer={(answer) => decide.mutate({ id: ask!.id, decision: "sameAs" in answer ? "same" : "separate", answer })}
        onClose={() => setAsk(null)}
      />
    </>
  );
}

function Side({ title, p }: { title: string; p: Omit<AdminPayment, "customerName" | "customerAccountNumber"> }) {
  return (
    <div className="rounded-lg bg-surface-sunken p-3 text-xs">
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-muted-foreground">{when(p.completedAt ?? p.createdAt)} · {railLabel(p.method)}</p>
      <p className="font-mono">{p.providerRef ?? "No code yet"}</p>
    </div>
  );
}
