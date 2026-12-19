import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage, newIdempotencyKey } from "@/lib/api";
import type { SaleResult } from "@/lib/resale-api";

export interface SellOption {
  planId: string;
  label: string;
}

const KE_PHONE = /^(?:\+?254|0)?(7\d{8}|1\d{8})$/;

/**
 * "Sell one now": the buyer's phone gets a voucher by SMS; the seller also sees the code (to
 * read out if the SMS is slow). One idempotency key per sale, so a double tap or retry never
 * sells twice.
 */
export function SellDialog({
  open,
  options,
  defaultPlanId,
  sell,
  onClose,
  onSold,
}: {
  open: boolean;
  options: SellOption[];
  defaultPlanId?: string;
  sell: (b: { planId: string; phone: string; idempotencyKey: string }) => Promise<SaleResult>;
  onClose: () => void;
  onSold?: (r: SaleResult) => void;
}) {
  const [planId, setPlanId] = useState(defaultPlanId ?? "");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SaleResult | null>(null);
  const key = useRef<string>(newIdempotencyKey());

  useEffect(() => {
    if (open) {
      setPlanId(defaultPlanId ?? options[0]?.planId ?? "");
      setPhone("");
      setError(null);
      setDone(null);
      key.current = newIdempotencyKey();
    }
  }, [open, defaultPlanId, options]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const digits = phone.replace(/[\s-]/g, "");
    if (!KE_PHONE.test(digits)) return setError("Enter the buyer's Safaricom or Airtel number, e.g. 0712 345 678.");
    if (!planId) return setError("Pick a package.");
    setBusy(true);
    setError(null);
    try {
      const r = await sell({ planId, phone: digits, idempotencyKey: key.current });
      setDone(r);
      onSold?.(r);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Sell a voucher</DialogTitle>
          <DialogDescription>The code goes to the buyer by SMS.</DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="space-y-3 text-center" role="status">
            <CheckCircle2 className="mx-auto h-10 w-10 text-primary" aria-hidden />
            <p className="text-sm text-muted-foreground">{done.planName} sent by SMS. If it hasn't arrived, read out:</p>
            <p className="font-mono text-2xl font-bold tracking-wider">{done.display}</p>
            {done.pin && <p className="font-mono text-lg">PIN {done.pin}</p>}
            {done.balance !== null && <p className="text-sm text-muted-foreground">Wallet balance: KES {done.balance.toLocaleString("en-KE")}</p>}
            <DialogFooter className="gap-2 sm:justify-center">
              <Button variant="outline" onClick={() => void navigator.clipboard?.writeText(done.display)}><Copy className="mr-1 h-4 w-4" /> Copy code</Button>
              <Button
                onClick={() => {
                  setDone(null);
                  setPhone("");
                  key.current = newIdempotencyKey();
                }}
              >
                Sell another
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={submit} noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="sell-plan">Package</Label>
              <Select value={planId} onValueChange={setPlanId}>
                <SelectTrigger id="sell-plan"><SelectValue placeholder="Pick a package" /></SelectTrigger>
                <SelectContent>{options.map((o) => <SelectItem key={o.planId} value={o.planId}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sell-phone">Buyer's phone</Label>
              <Input id="sell-phone" inputMode="tel" autoComplete="off" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={!!error} aria-describedby={error ? "sell-err" : undefined} autoFocus />
            </div>
            {error && <p id="sell-err" className="text-sm text-destructive" role="alert">{error}</p>}
            <DialogFooter>
              <Button type="submit" disabled={busy || !options.length}>{busy ? "Sending…" : "Send voucher"}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
