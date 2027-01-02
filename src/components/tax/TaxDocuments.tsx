import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { saveBlob } from "@/lib/s9-api";
import type { TaxDoc, TaxFilter, TaxOverview, TaxSellerApi } from "@/lib/tax-api";
import { openPaper } from "./TaxPaperList";
import { cleanPin, CODE_NAMES, kes2, KRA_PIN, PIN_HINT, STATUS } from "./tax-words";

const SELECT = "block h-10 rounded-md border border-input bg-background px-3 text-sm";
const nairobi = (d = new Date()) => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);

/** Every tax invoice and credit note: where it is, what KRA said, and what to do. */
export function TaxDocuments({ client, overview, canManage }: { client: TaxSellerApi; overview: TaxOverview; canManage: boolean }) {
  const [show, setShow] = useState<TaxFilter>("all");
  const [environment, setEnvironment] = useState<"live" | "test">("live");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [client.base, "documents", { show, environment, search, page }],
    queryFn: () => client.documents({ page, show, environment, search: search || undefined }),
    placeholderData: keepPreviousData,
    // Invoices move by themselves while the page is open.
    refetchInterval: overview.counts.waiting ? 30_000 : false,
  });
  const c = overview.counts;
  const filters: { id: TaxFilter; label: string; n?: number }[] = [
    { id: "all", label: "All" },
    { id: "to_fix", label: "To fix", n: c.toFix },
    { id: "waiting", label: "On the way", n: c.waiting },
    { id: "accepted", label: "Accepted", n: c.accepted },
    ...(c.byHand || overview.mode === "by_hand" ? [{ id: "by_hand" as const, label: "To type in", n: c.byHand }] : []),
  ];
  const go = (f: () => void) => { f(); setPage(1); };
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">Invoices and credit notes</h2>
          <p className="text-sm text-muted-foreground">One for each payment. A refund makes a credit note by itself.</p>
        </div>
        <Export client={client} />
      </div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
        {filters.map((f) => (
          <Button key={f.id} size="sm" variant={show === f.id ? "default" : "outline"} aria-pressed={show === f.id} onClick={() => go(() => setShow(f.id))}>
            {f.label}{environment === "live" && f.n ? ` (${f.n.toLocaleString("en-KE")})` : ""}
          </Button>
        ))}
      </div>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); go(() => setSearch(typed.trim())); }}>
        <Input className="min-w-0 flex-1 basis-52" type="search" aria-label="Search" placeholder="Number, customer or KRA PIN" maxLength={60} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <select className={SELECT} aria-label="Real or test" value={environment} onChange={(e) => go(() => setEnvironment(e.target.value as "live" | "test"))}>
          <option value="live">Real ones</option>
          <option value="test">Test ones</option>
        </select>
        <Button type="submit" variant="outline">Search</Button>
      </form>
      {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? <p className="text-sm text-danger">{errorMessage(q.error)}</p> : !q.data?.data.length ? (
        <EmptyState title="Nothing here" description={show === "all" && !search ? "The first one appears after the next payment." : "Try another choice above."} />
      ) : (
        <ul className="divide-y divide-border">
          {q.data.data.map((d) => (
            <li key={d.id}>
              <button type="button" className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md py-3 text-left hover:bg-muted/50" onClick={() => setOpen(d.id)}>
                <span className="min-w-0 flex-1 basis-56">
                  <span className="block truncate font-medium">{d.buyerName ?? "Customer"}{d.kind === "credit_note" && <span className="text-muted-foreground"> · credit note</span>}</span>
                  <span className="block truncate text-xs text-muted-foreground">{d.number} · {formatDate(d.soldAt)} · {d.description}</span>
                  {d.problem && <span className="block break-words text-xs text-danger">{d.problem}</span>}
                </span>
                <span className="flex items-center gap-3">
                  <StatusBadge status="tax" label={STATUS[d.status].label} tone={STATUS[d.status].tone} />
                  <span className="tabular-nums">{d.kind === "credit_note" ? "-" : ""}{kes2(d.amount)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.data && (q.data.meta.hasMore || page > 1) && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <span className="text-muted-foreground">{q.data.meta.total.toLocaleString("en-KE")} in all</span>
          <Button size="sm" variant="outline" disabled={!q.data.meta.hasMore} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
      {open && <DocumentDialog client={client} id={open} canManage={canManage} onClose={() => setOpen(null)} />}
    </section>
  );
}

function Export({ client }: { client: TaxSellerApi }) {
  const today = nairobi();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const m = useMutation({
    mutationFn: () => client.csv(from, to),
    onSuccess: (csv) => saveBlob(`tax-invoices-${from}-to-${to}.csv`, new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div><Label htmlFor="tax-from" className="text-xs">From</Label><Input id="tax-from" type="date" className="h-9 w-40" max={to} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
      <div><Label htmlFor="tax-to" className="text-xs">To</Label><Input id="tax-to" type="date" className="h-9 w-40" min={from} value={to} onChange={(e) => setTo(e.target.value)} /></div>
      <Button size="sm" variant="outline" className="h-9" disabled={!from || !to || m.isPending} onClick={() => m.mutate()}><Download aria-hidden /> File for your accountant</Button>
    </div>
  );
}

function DocumentDialog({ client, id, canManage, onClose }: { client: TaxSellerApi; id: string; canManage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: [client.base, "document", id], queryFn: () => client.document(id) });
  const d = q.data;
  const done = (text: string) => () => {
    toast.success(text);
    void qc.invalidateQueries({ queryKey: [client.base] });
    onClose();
  };
  const [pin, setPin] = useState<string | null>(null);
  const pinText = pin ?? d?.buyerPin ?? "";
  const pinOk = cleanPin(pinText) === "" || KRA_PIN.test(cleanPin(pinText));
  const retry = useMutation({ mutationFn: () => client.retry(id, pin === null ? undefined : cleanPin(pin) || null), onSuccess: done("It is being sent again"), onError: (e) => toast.error(errorMessage(e)) });
  const [kraNumber, setKraNumber] = useState("");
  const [issuedOn, setIssuedOn] = useState(nairobi());
  const byHand = useMutation({ mutationFn: () => client.byHand(id, { kraNumber: kraNumber.trim(), issuedOn }), onSuccess: done("KRA number saved"), onError: (e) => toast.error(errorMessage(e)) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{d ? `${d.kind === "credit_note" ? "Credit note" : "Invoice"} ${d.number}` : "Invoice"}</DialogTitle>
          <DialogDescription>{d ? STATUS[d.status].hint : "Loading…"}</DialogDescription>
        </DialogHeader>
        {q.isError && <p className="text-sm text-danger">{errorMessage(q.error)}</p>}
        {d && (
          <>
            <div className="flex flex-wrap items-center gap-2"><StatusBadge status="tax" label={STATUS[d.status].label} tone={STATUS[d.status].tone} />{d.environment === "test" && <StatusBadge status="test" label="Test, not real" tone="neutral" />}</div>
            {d.problem && <p className="break-words rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{d.problem}</p>}
            {d.amountDiffers && <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">KRA has another amount than this payment. Ask your accountant before you correct it.</p>}
            <Facts d={d} />
            {canManage && d.status === "refused" && (
              <form className="space-y-3 border-t border-border pt-4" onSubmit={(e) => { e.preventDefault(); retry.mutate(); }}>
                <div className="space-y-1.5">
                  <Label htmlFor="again-pin">Customer's KRA PIN (empty for a home)</Label>
                  <Input id="again-pin" className="font-mono" value={pinText} maxLength={20} aria-invalid={!pinOk} onChange={(e) => setPin(e.target.value)} />
                  {!pinOk && <p className="text-xs font-medium text-danger">{PIN_HINT}</p>}
                </div>
                <Button type="submit" disabled={!pinOk || retry.isPending}>{retry.isPending ? "Sending…" : "Send it again"}</Button>
              </form>
            )}
            {canManage && d.byHand && (d.status === "by_hand" || d.status === "accepted") && (
              <form className="space-y-3 border-t border-border pt-4" onSubmit={(e) => { e.preventDefault(); byHand.mutate(); }}>
                <p className="text-sm">{d.status === "accepted" ? "Typed it wrong? Save the right number." : "Make this invoice at KRA with the facts above. Then write here what KRA gave you."}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5"><Label htmlFor="kra-no">KRA invoice number</Label><Input id="kra-no" className="font-mono" value={kraNumber} maxLength={60} onChange={(e) => setKraNumber(e.target.value)} /></div>
                  <div className="space-y-1.5"><Label htmlFor="kra-day">Date at KRA</Label><Input id="kra-day" type="date" max={nairobi()} value={issuedOn} onChange={(e) => setIssuedOn(e.target.value)} /></div>
                </div>
                <Button type="submit" disabled={kraNumber.trim().length < 3 || !issuedOn || byHand.isPending}>{byHand.isPending ? "Saving…" : "Save the KRA number"}</Button>
              </form>
            )}
            {d.status === "accepted" && <DialogFooter><Button variant="outline" onClick={() => openPaper(d)}><Printer aria-hidden /> Print or save as PDF</Button></DialogFooter>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Facts({ d }: { d: TaxDoc }) {
  const rows: [string, string | null][] = [
    ["Date", formatDate(d.soldAt, { dateStyle: "medium", timeStyle: "short" })],
    ["Customer", d.buyerName],
    ["Customer KRA PIN", d.buyerPin],
    ["What for", d.description],
    ["Corrects", d.original ? `${d.original.number}${d.original.kraNumber ? `, KRA ${d.original.kraNumber}` : ""}` : null],
    ["Reason", d.reason],
    ["Tax code", d.taxCode ? CODE_NAMES[d.taxCode] : null],
    ["Discount", d.discount ? kes2(d.discount) : null],
    ["Amount without tax", d.tax === null ? null : kes2(d.amount - d.tax)],
    ["Tax", d.tax === null ? null : kes2(d.tax)],
    ["Amount with tax", kes2(d.amount)],
    ["KRA number", d.kraNumber],
    ["KRA serial", d.kraSerial],
  ];
  return (
    <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-1.5 text-sm">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="break-words font-medium">{v}</dd></div>
      ))}
    </dl>
  );
}
