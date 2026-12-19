import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { controlApi, type ExtendInput, type ExtendReason } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";

const REASONS: { value: ExtendReason; label: string }[] = [
  { value: "outage", label: "Outage on our side" },
  { value: "goodwill", label: "Goodwill" },
  { value: "promo", label: "Promotion" },
  { value: "correction", label: "Correcting a mistake" },
];
const QUICK = [
  { label: "+6 h", amount: 6, unit: "hours" as const },
  { label: "+1 day", amount: 1, unit: "days" as const },
  { label: "+3 days", amount: 3, unit: "days" as const },
  { label: "+7 days", amount: 7, unit: "days" as const },
];
const at = (iso: string) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });

/**
 * Give a customer more time (MASTER_PLAN §23). Within the role's limit it applies at once and
 * reconnects a lapsed customer; above it, it goes to someone else for approval.
 */
export function ExtendButton({ customerId, expiresAt }: { customerId: string; expiresAt: string | null }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"add" | "until">("add");
  const [amount, setAmount] = useState("1");
  const [unit, setUnit] = useState<"hours" | "days">("days");
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState<ExtendReason | "">("");
  const [note, setNote] = useState("");

  const extend = useMutation({
    mutationFn: (input: ExtendInput) => controlApi.extend(customerId, input),
    onSuccess: (r) => {
      if (r.status === "applied") toast.success(`Now runs until ${at(r.expiresAt)}`, { description: r.reconnected ? "They were offline: reconnecting now." : undefined });
      else toast.info("Sent for approval", { description: r.message });
      void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
      void qc.invalidateQueries({ queryKey: ["customer-timeline", customerId] });
      void qc.invalidateQueries({ queryKey: ["approvals"] });
      setOpen(false);
      setNote("");
      setReason("");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const n = Number(amount);
  const validAmount = Number.isInteger(n) && n >= 1 && n <= (unit === "days" ? 366 : 366 * 24);
  const valid = !!reason && (mode === "add" ? validAmount : !!until && new Date(until) > new Date());
  const submit = () => {
    if (!valid || !reason) return;
    const extra = { reason, ...(note.trim() ? { note: note.trim() } : {}) };
    extend.mutate(mode === "add" ? { amount: n, unit, ...extra } : { until: new Date(until).toISOString(), ...extra });
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <CalendarPlus className="mr-1 h-4 w-4" /> Give time
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Give extra time</DialogTitle>
            <DialogDescription>
              {expiresAt ? `Currently runs until ${at(expiresAt)}.` : "No running package: time starts now."} Extensions bigger than your role allows go to a manager.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <ToggleGroup type="single" value={mode} onValueChange={(v) => v && setMode(v as typeof mode)} className="justify-start" aria-label="How to extend">
              <ToggleGroupItem value="add">Add time</ToggleGroupItem>
              <ToggleGroupItem value="until">Run until a date</ToggleGroupItem>
            </ToggleGroup>
            {mode === "add" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {QUICK.map((q) => (
                    <Button
                      key={q.label}
                      type="button"
                      size="sm"
                      variant={n === q.amount && unit === q.unit ? "secondary" : "outline"}
                      onClick={() => {
                        setAmount(String(q.amount));
                        setUnit(q.unit);
                      }}
                    >
                      {q.label}
                    </Button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Input type="number" inputMode="numeric" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" className="w-24" />
                  <Select value={unit} onValueChange={(v) => setUnit(v as typeof unit)}>
                    <SelectTrigger className="w-28" aria-label="Unit">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="hours">hours</SelectItem>
                      <SelectItem value="days">days</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="extend-until">Run until</Label>
                <Input id="extend-until" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="extend-reason">Reason</Label>
              <Select value={reason} onValueChange={(v) => setReason(v as ExtendReason)}>
                <SelectTrigger id="extend-reason">
                  <SelectValue placeholder="Choose a reason" />
                </SelectTrigger>
                <SelectContent>
                  {REASONS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="extend-note">Note (optional)</Label>
              <Textarea id="extend-note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Fibre cut in Kahawa, ticket #1042" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!valid || extend.isPending}>
                {extend.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Give time
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
