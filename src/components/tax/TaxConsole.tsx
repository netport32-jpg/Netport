import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { TaxMode, TaxOverview, TaxSellerApi } from "@/lib/tax-api";
import { TaxDocuments } from "./TaxDocuments";
import { TaxSetup, useTaxSave } from "./TaxSetup";
import { DIFFERENCES, kes2 } from "./tax-words";

const today = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const HOLD: Record<NonNullable<TaxOverview["holdUp"]>, [isp: string, netport: string]> = {
  paused: ["NetPort has paused sending for everyone. Your invoices are kept and go out after the pause.", "Sending is paused for everyone. Invoices are kept and go out after the pause."],
  first_check: ["NetPort checks your very first real invoice before it goes to KRA. This happens once.", "Your first real invoice waits for your own check, at the top of this page."],
  provider: ["The tax invoice provider does not answer now. We try again by ourselves. Nothing is lost.", "The tax invoice provider does not answer now. We try again by ourselves. Nothing is lost."],
};

/** Tax invoices of one seller: an ISP in its console, or NetPort on the platform page. */
export function TaxConsole({ client, canManage, netport }: { client: TaxSellerApi; canManage: boolean; netport?: boolean }) {
  const q = useQuery({ queryKey: [client.base, "overview"], queryFn: client.overview });
  if (q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  if (!q.data) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-danger">{errorMessage(q.error)}</p>
        <Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button>
      </div>
    );
  }
  const o = q.data;
  const started = o.mode !== "off" || o.everReal || o.counts.accepted + o.counts.byHand > 0;
  return (
    <div className="space-y-5">
      {o.holdUp && <p role="status" className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">{HOLD[o.holdUp][netport ? 1 : 0]}</p>}
      <Switcher client={client} overview={o} canManage={canManage} />
      {started && <TaxDocuments client={client} overview={o} canManage={canManage} />}
      {started && <Days client={client} />}
      <TaxSetup client={client} overview={o} canManage={canManage} netport={netport} />
      {!started && o.connection.environment && <TaxDocuments client={client} overview={o} canManage={canManage} />}
      <HowItWorks />
    </div>
  );
}

const MODE: Record<TaxMode, { label: string; text: string }> = {
  off: { label: "Off", text: "No tax invoices are made." },
  automatic: { label: "Automatic", text: "Every payment gets its KRA invoice by itself, within minutes." },
  by_hand: { label: "By hand", text: "We list what to type in at KRA. You write the KRA number back here." },
};

function Switcher({ client, overview: o, canManage }: { client: TaxSellerApi; overview: TaxOverview; canManage: boolean }) {
  const saved = useTaxSave(client);
  const [asking, setAsking] = useState<TaxMode | null>(null);
  const [start, setStart] = useState(o.startDate ?? today());
  const m = useMutation({
    mutationFn: (mode: TaxMode) => client.setMode(mode, mode === "off" ? undefined : start),
    onSuccess: (r) => { saved(r); setAsking(null); toast.success(r.mode === "off" ? "Tax invoices are off" : "Tax invoices are on"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const can = (mode: TaxMode) => mode === "off" || o.canStart[mode];
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="flex flex-wrap items-center gap-2 font-semibold">Tax invoices <StatusBadge status="tax-mode" label={MODE[o.mode].label} tone={o.mode === "off" ? "neutral" : "success"} /></h2>
          <p className="mt-1 text-sm text-muted-foreground">{MODE[o.mode].text}{o.mode !== "off" && o.startDate ? ` Since ${formatDate(o.startDate)}.` : ""}</p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            {(["automatic", "by_hand", "off"] as const).filter((x) => x !== o.mode).map((x) => (
              <Button key={x} size="sm" variant={x === "automatic" && o.mode === "off" ? "default" : "outline"} disabled={!can(x)} onClick={() => setAsking(x)}>
                {x === "off" ? "Switch off" : x === "automatic" ? "Switch on" : o.mode === "off" ? "Do it by hand" : "Change to by hand"}
              </Button>
            ))}
          </div>
        )}
      </div>
      {canManage && o.mode === "off" && !o.canStart.automatic && <p className="mt-3 text-sm text-muted-foreground">{o.canStart.by_hand ? "You can start by hand now. Finish the steps below to let it run by itself." : "Finish the steps below to start."}</p>}
      <AlertDialog open={!!asking} onOpenChange={(v) => !v && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking === "off" ? "Switch tax invoices off?" : asking === "automatic" ? "Send real invoices to KRA?" : "Make the invoices by hand?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {asking === "off"
                ? "New payments get no tax invoice. If the law asks you for them, you still have to make them. What KRA accepted stays."
                : asking === "automatic"
                  ? "Each payment from the first day on becomes a real tax invoice. Once KRA accepts one, only a credit note can correct it."
                  : "Each payment from the first day on is listed here, for you to type in at KRA."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {asking !== "off" && (
            <div className="space-y-1.5">
              <Label htmlFor="tax-start">First day</Label>
              <Input id="tax-start" type="date" max={today()} value={start} onChange={(e) => setStart(e.target.value)} />
              <p className="text-xs text-muted-foreground">Payments before this day get no invoice here. Choose a day that your old system did not do yet.</p>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant={asking === "off" ? "destructive" : "default"} disabled={m.isPending || (asking !== "off" && !start)} onClick={() => asking && m.mutate(asking)}>{m.isPending ? "Saving…" : asking === "off" ? "Switch off" : "Start"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Each night the payments are laid beside the invoices. */
function Days({ client }: { client: TaxSellerApi }) {
  const q = useQuery({ queryKey: [client.base, "days"], queryFn: client.days });
  const days = q.data ?? [];
  const wrong = days.filter((d) => d.differences.length);
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <h2 className="font-semibold">Daily check</h2>
      <p className="text-sm text-muted-foreground">Every night we compare your payments with your tax invoices.</p>
      {q.isError ? <p className="mt-3 text-sm text-danger">{errorMessage(q.error)}</p> : !days.length ? (
        <p className="mt-3 text-sm">The first check comes tonight.</p>
      ) : !wrong.length ? (
        <p className="mt-3 text-sm font-medium text-success">All {days.length} days agree.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {wrong.slice(0, 31).map((d) => (
            <li key={d.day} className="py-3 text-sm">
              <p className="font-medium">{formatDate(d.day)} <span className="font-normal text-muted-foreground">paid {kes2(d.paid)}, invoiced {kes2(d.invoiced)}</span></p>
              <ul className="mt-1 space-y-0.5">
                {d.differences.map((x) => <li key={x.key} className="break-words text-warning">{DIFFERENCES[x.key]}: {x.count.toLocaleString("en-KE")}{x.numbers.length ? ` (${x.numbers.slice(0, 5).join(", ")}${x.count > 5 ? "…" : ""})` : ""}</li>)}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const HOW: [string, string][] = [
  ["When is an invoice made?", "After a payment is counted. Free days, credit and failed payments get none."],
  ["What about a refund?", "It makes a credit note for the invoice it belongs to, once the money went back."],
  ["A payment on the wrong account?", "Moving it makes a credit note for the first customer and a new invoice for the right one."],
  ["What does the customer see?", "The invoice in their app, with the KRA number and a code to scan. A business can add its KRA PIN there."],
  ["What if KRA is down?", "Customers still pay and get online. The invoices wait and go out later, each only once."],
  ["Can I correct an accepted invoice?", "No. KRA keeps it for good. Refund or move the payment, and the credit note follows."],
];
function HowItWorks() {
  return (
    <details className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <summary className="cursor-pointer font-semibold">How it works</summary>
      <dl className="mt-3 space-y-3 text-sm">
        {HOW.map(([t, d]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-muted-foreground">{d}</dd></div>)}
      </dl>
    </details>
  );
}
