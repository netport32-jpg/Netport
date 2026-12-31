import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { toast } from "@/hooks/use-toast";
import { adminApi, type AdminPayment } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";

/** Gives a payment credited to the wrong customer to the right one. */
export function MovePaymentDialog({ payment, onClose }: { payment: AdminPayment | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    setQ("");
    setCustomerId("");
    setReason("");
  }, [payment?.id]);

  const found = useQuery({
    queryKey: ["admin", "customers", "move", q],
    queryFn: () => adminApi.listCustomers(q),
    enabled: !!payment && q.trim().length >= 2,
  });
  const move = useMutation({
    mutationFn: () => adminApi.movePayment(payment!.id, { customerId, reason: reason.trim(), fromCustomerId: payment!.customerId ?? undefined }),
    onSuccess: () => {
      toast({ title: "Payment moved", description: "Both customers' accounts show it." });
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      onClose();
    },
    onError: (e) => toast({ title: "Couldn't move the payment", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <Dialog open={!!payment} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move to another customer</DialogTitle>
          <DialogDescription>
            {payment && <Money amount={payment.amountReceived ?? payment.amount} />} is taken from {payment?.customerName ?? "this customer"} and
            added to the customer you choose. The first customer may then owe it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="move-customer">Right customer</Label>
            <Input
              id="move-customer"
              value={q}
              placeholder="Name, phone or account…"
              onChange={(e) => {
                setQ(e.target.value);
                setCustomerId("");
              }}
            />
            {!customerId && q.trim().length >= 2 && (
              <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
                {(found.data ?? []).filter((c) => c.id !== payment?.customerId).slice(0, 8).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-accent/50"
                    onClick={() => {
                      setCustomerId(c.id);
                      setQ(`${c.fullName} · ${c.accountNumber}`);
                    }}
                  >
                    <span>{c.fullName}</span>
                    <span className="font-mono text-xs text-muted-foreground">{c.accountNumber}</span>
                  </button>
                ))}
                {found.data?.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">No matches</p>}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="move-reason">Reason</Label>
            <Input id="move-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Paid to the wrong account number" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!customerId || reason.trim().length < 4 || move.isPending} onClick={() => move.mutate()}>
            {move.isPending ? "Moving…" : "Move payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
