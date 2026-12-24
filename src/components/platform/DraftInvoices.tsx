import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileClock, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { platformApi } from "@/lib/platform-api";
import type { PlatformInvoice } from "@/lib/platform-types";
import { saasOpsApi } from "@/lib/s10-api";

const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

/** One line that says where the amount came from, and what needs a second look. */
export function basisLine(inv: PlatformInvoice): { text: string; warning?: string } {
  const b = (inv.billingBasis ?? {}) as { model?: string; rateKes?: number; percentBps?: number; activeSubscribers?: number; homeSubscribers?: number; hotspotKes?: number; minimumKes?: number; collectionsKes?: number; billedFrom?: string; overlaps?: string[] };
  const n = (v?: number) => (v ?? 0).toLocaleString("en-KE");
  const text =
    b.model === "active_plus_hotspot"
      ? `${n(b.homeSubscribers)} PPPoE customers × KES ${n(b.rateKes)} + ${(b.percentBps ?? 0) / 100}% of KES ${n(b.hotspotKes)} hotspot${b.minimumKes ? ` (minimum KES ${n(b.minimumKes)})` : ""}`
      : b.model === "per_active_subscriber"
      ? `${n(b.activeSubscribers)} subscribers × KES ${n(b.rateKes)}`
      : b.model === "percent_of_collections"
        ? `${(b.percentBps ?? 0) / 100}% of KES ${n(b.collectionsKes)} collected`
        : b.billedFrom
          ? `Part of the month, flat KES ${n(b.rateKes)}`
          : `Flat KES ${n(b.rateKes)}`;
  return { text, warning: b.overlaps?.length ? `${b.overlaps.join(", ")} already covers part of this month` : undefined };
}

/** Month-end invoices waiting for approval. ISPs can't see a draft. */
export function DraftInvoices({ onVoid }: { onVoid: (inv: PlatformInvoice) => void }) {
  const qc = useQueryClient();
  const drafts = useQuery({ queryKey: ["plat", "invoices", "draft"], queryFn: () => platformApi.listInvoices({ status: "draft" }) });
  const receiving = useQuery({ queryKey: ["plat", "receiving"], queryFn: platformApi.getReceiving });
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<PlatformInvoice | null>(null);

  const approve = useMutation({
    mutationFn: saasOpsApi.approveInvoices,
    onSuccess: (_r, ids) => {
      toast({ title: ids.length === 1 ? "Invoice sent" : `${ids.length} invoices sent`, description: "Each ISP has 7 days to pay from today." });
      void qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: fail("Could not send"),
  });
  const review = useMutation({
    mutationFn: (invoiceReview: boolean) => platformApi.updateReceiving({ invoiceReview }),
    onSuccess: (r) => {
      qc.setQueryData(["plat", "receiving"], r);
      toast({ title: r.invoiceReview ? "Invoices wait for your approval" : "Bills go out by themselves" });
    },
    onError: fail("Could not save"),
  });

  const rows = drafts.data ?? [];
  const picked = rows.filter((r) => !skip.has(r.id));
  const total = picked.reduce((a, r) => a + r.amountKes, 0);
  const toggle = (id: string) =>
    setSkip((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <FileClock className="h-4 w-4 text-primary" /> To approve{rows.length ? ` (${rows.length})` : ""}
        </h2>
        <div className="flex items-center gap-2">
          <Switch id="invoice-review" checked={receiving.data?.invoiceReview ?? true} disabled={!receiving.data || review.isPending} onCheckedChange={(v) => review.mutate(v)} />
          <Label htmlFor="invoice-review" className="text-sm font-normal">
            Wait for my approval before bills go out
          </Label>
        </div>
      </div>

      {drafts.isError ? (
        <p className="text-sm text-danger">{errorMessage(drafts.error)}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing waiting. Each ISP's bill is made on its own date, for the month it just used.</p>
      ) : (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {rows.map((r) => {
              const b = basisLine(r);
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <Checkbox checked={!skip.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Include ${r.tenantName}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{r.tenantName}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.number} · {b.text}
                      {r.notes ? ` · ${r.notes}` : ""}
                    </p>
                    {b.warning && <p className="text-xs text-warning">{b.warning}</p>}
                  </div>
                  <Money amount={r.amountKes} className="text-sm font-semibold" />
                  <Button size="sm" variant="ghost" onClick={() => setEdit(r)} aria-label={`Change ${r.number}`}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onVoid(r)}>
                    Cancel
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button disabled={!picked.length || approve.isPending} onClick={() => approve.mutate(picked.map((r) => r.id))}>
            {approve.isPending ? "Sending…" : `Send ${picked.length} (KES ${total.toLocaleString("en-KE")})`}
          </Button>
        </>
      )}

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>{edit && <AdjustForm key={edit.id} inv={edit} onDone={() => setEdit(null)} />}</DialogContent>
      </Dialog>
    </section>
  );
}

function AdjustForm({ inv, onDone }: { inv: PlatformInvoice; onDone: () => void }) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState(String(inv.amountKes));
  const [notes, setNotes] = useState(inv.notes ?? "");
  const n = Number(amount);
  const ok = /^\d+$/.test(amount) && n > 0;
  const save = useMutation({
    mutationFn: () => saasOpsApi.adjustInvoice(inv.id, { amountKes: n, notes: notes.trim() }),
    onSuccess: () => {
      toast({ title: "Draft changed" });
      void qc.invalidateQueries({ queryKey: ["plat", "invoices"] });
      onDone();
    },
    onError: fail("Could not save"),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {inv.tenantName}, {inv.number}
        </DialogTitle>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="draft-amount">Amount (KES)</Label>
          <Input id="draft-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.trim())} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="draft-notes">Note on the invoice</Label>
          <Textarea id="draft-notes" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button disabled={!ok || save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
      </DialogFooter>
    </>
  );
}
