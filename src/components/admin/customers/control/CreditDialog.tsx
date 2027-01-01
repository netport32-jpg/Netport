import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { controlApi } from "@/lib/control-api";

const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;

/** Add credit to a customer, or take it off. Above the daily limit it waits for a second person. */
export function CreditDialog({ customerId, open, onOpenChange }: { customerId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>{open && <CreditForm customerId={customerId} onDone={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function CreditForm({ customerId, onDone }: { customerId: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const value = Number(amount);
  const ready = note.trim().length >= 3 && Number.isInteger(value) && value !== 0;
  // Pressing twice, or again after a lost connection, is the same request; changing the form makes a new one.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const requestKey = useMemo(() => crypto.randomUUID?.(), [amount, note]);
  const limits = useQuery({ queryKey: ["approvals", "credit-limit"], queryFn: controlApi.creditLimit });
  const left = limits.data ? Math.max(0, limits.data.limitKes - (value < 0 ? limits.data.takenTodayKes : limits.data.givenTodayKes)) : null;
  const waits = ready && left !== null && Math.abs(value) > left;

  const save = useMutation({
    mutationFn: () => adminApi.adjustCredit(customerId, value, note.trim(), requestKey),
    onSuccess: (r) => {
      if (r.status === "pending_approval") toast({ title: "Waiting for approval", description: r.message });
      else toast({ title: "Credit changed", description: `The balance is now ${kes(r.balance)}.${r.settledInvoices.length ? ` Paid ${r.settledInvoices.length} open bill${r.settledInvoices.length === 1 ? "" : "s"}.` : ""}` });
      void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
      void qc.invalidateQueries({ queryKey: ["approvals"] });
      onDone();
    },
    onError: (e) => toast({ title: "Couldn't change the credit", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !save.isPending) save.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>Adjust credit</DialogTitle>
        <DialogDescription>Add money to this customer's account, or take it off with a minus. Open bills are paid from it first. Your name and note are kept.</DialogDescription>
      </DialogHeader>
      <div className="my-4 grid gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="credit-amt">Amount (KES)</Label>
          <Input id="credit-amt" type="number" step="1" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="500, or -200 to take off" aria-describedby="credit-limit" />
          <p id="credit-limit" className="text-xs text-muted-foreground" aria-live="polite">
            {waits
              ? `This is more than the ${kes(left!)} you have left today, so it waits until someone else approves it.`
              : left !== null
                ? `You can still ${value < 0 ? "take off" : "add"} ${kes(left)} today on your own. More needs a second person.`
                : "Large amounts need a second person."}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="credit-note">Why</Label>
          <Textarea id="credit-note" rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} required />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready || save.isPending}>
          {save.isPending ? "Saving…" : waits ? "Ask for approval" : "Adjust credit"}
        </Button>
      </DialogFooter>
    </form>
  );
}
