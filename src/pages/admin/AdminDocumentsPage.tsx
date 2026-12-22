import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePlus2, Loader2, Plus, Printer, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { useBranding } from "@/hooks/use-branding";
import { errorMessage } from "@/lib/api";
import { controlApi } from "@/lib/control-api";
import { formatDate } from "@/lib/format";
import {
  documentTotals,
  financeApi,
  kes,
  type BillTo,
  type DocKind,
  type DocStatus,
  type SalesDocument,
  type SalesLine,
} from "@/lib/finance-api";

const STATUS_LABEL: Record<DocStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  paid: "Paid",
  void: "Void",
  accepted: "Accepted",
  declined: "Declined",
  converted: "Invoiced",
};
const STATUS_TONE: Partial<Record<DocStatus, string>> = {
  paid: "bg-success-soft text-success",
  accepted: "bg-success-soft text-success",
  sent: "bg-signal-soft text-foreground",
  void: "bg-muted text-muted-foreground line-through",
  declined: "bg-danger-soft text-danger",
};
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** Finance → Invoices & quotes: documents the ISP writes itself (installation, equipment, corporate links). */
export default function AdminDocumentsPage() {
  const { can } = useAdminPermissions();
  const canEdit = can("invoices.manage");
  const qc = useQueryClient();
  const [kind, setKind] = useState<DocKind>("invoice");
  const [status, setStatus] = useState<DocStatus | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<SalesDocument | "new" | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["finance", "documents", { kind, status, search, page }],
    queryFn: () => financeApi.documents({ kind, status: status || undefined, search: search.trim() || undefined, page }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["finance", "documents"] });
  const act = useMutation({
    mutationFn: async (a: { id: string; to: "sent" | "paid" | "void" | "accepted" | "declined" | "convert" | "delete" }): Promise<unknown> =>
      a.to === "convert" ? financeApi.convert(a.id) : a.to === "delete" ? financeApi.deleteDocument(a.id) : financeApi.setStatus(a.id, a.to),
    onSuccess: (_, a) => {
      toast.success(a.to === "convert" ? "Invoice created from the quote" : a.to === "delete" ? "Draft deleted" : `Marked ${a.to}`);
      void refresh();
      if (a.to === "convert") setKind("invoice");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const noun = kind === "invoice" ? "invoice" : "quote";
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Invoices & quotes</h1>
          <p className="text-sm text-muted-foreground">
            Write invoices and quotes for installations, equipment or corporate links. Package renewals invoice themselves.
          </p>
        </div>
        {canEdit && (
          <Button onClick={() => setEditing("new")}>
            <FilePlus2 className="mr-1 h-4 w-4" /> New {noun}
          </Button>
        )}
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="inline-flex rounded-lg border border-border p-0.5">
          {(["invoice", "quote"] as const).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={kind === k}
              onClick={() => (setKind(k), setStatus(""), setPage(1))}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${kind === k ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
            >
              {k === "invoice" ? "Invoices" : "Quotes"}
            </button>
          ))}
        </div>
        <select
          aria-label="Status"
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          value={status}
          onChange={(e) => (setStatus(e.target.value as DocStatus | ""), setPage(1))}
        >
          <option value="">All statuses</option>
          {(kind === "invoice" ? (["draft", "sent", "paid", "void"] as const) : (["draft", "sent", "accepted", "declined", "converted", "void"] as const)).map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </select>
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} placeholder="Number or client name" className="pl-9" />
        </div>
      </div>

      {list.data && kind === "invoice" && (
        <dl className="grid gap-3 sm:grid-cols-3">
          <Stat label="Waiting to be paid" value={kes(list.data.summary.outstanding)} />
          <Stat label="Paid (all time)" value={kes(list.data.summary.paid)} />
          <Stat label="Drafts" value={String(list.data.summary.drafts)} />
        </dl>
      )}

      {list.error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(list.error)}</p>}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-surface-sunken text-xs">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Number</th>
              <th className="px-3 py-2 text-left font-medium">For</th>
              <th className="px-3 py-2 text-left font-medium">Date</th>
              <th className="px-3 py-2 text-left font-medium">{kind === "invoice" ? "Due" : "Valid until"}</th>
              <th className="px-3 py-2 text-right font-medium">Total</th>
              <th className="px-3 py-2 text-left font-medium">Status</th>
              <th className="px-3 py-2"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {list.isLoading ? (
              <tr><td colSpan={7} className="p-3"><Skeleton className="h-10 w-full" /></td></tr>
            ) : !list.data?.data.length ? (
              <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground">No {noun}s yet.</td></tr>
            ) : (
              list.data.data.map((d) => (
                <tr key={d.id} className="border-t border-border hover:bg-accent/40">
                  <td className="px-3 py-2 font-mono text-xs">{d.number}</td>
                  <td className="px-3 py-2">{d.billTo.name}</td>
                  <td className="px-3 py-2 tabular-nums">{formatDate(d.issueDate)}</td>
                  <td className="px-3 py-2 tabular-nums">{d.dueDate ? formatDate(d.dueDate) : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{kes(d.total)}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_TONE[d.status] ?? "bg-muted"}`}>{STATUS_LABEL[d.status]}</span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setViewing(d.id)}><Printer className="mr-1 h-3 w-3" />View</Button>
                      {canEdit && (d.status === "draft" || d.status === "sent") && <Button size="sm" variant="ghost" onClick={() => setEditing(d)}>Edit</Button>}
                      {canEdit && d.status === "draft" && <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: d.id, to: "sent" })}>Mark sent</Button>}
                      {canEdit && kind === "invoice" && (d.status === "draft" || d.status === "sent") && (
                        <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: d.id, to: "paid" })}>Mark paid</Button>
                      )}
                      {canEdit && kind === "quote" && d.status === "sent" && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: d.id, to: "accepted" })}>Accepted</Button>
                          <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: d.id, to: "declined" })}>Declined</Button>
                        </>
                      )}
                      {canEdit && kind === "quote" && ["draft", "sent", "accepted"].includes(d.status) && (
                        <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: d.id, to: "convert" })}>Make invoice</Button>
                      )}
                      {canEdit && d.status === "draft" && (
                        <Button size="sm" variant="ghost" className="text-danger" aria-label="Delete draft" onClick={() => act.mutate({ id: d.id, to: "delete" })}><Trash2 className="h-3 w-3" /></Button>
                      )}
                      {canEdit && ["sent", "accepted"].includes(d.status) && (
                        <Button size="sm" variant="ghost" className="text-danger" onClick={() => confirm(`Void ${d.number}? The number stays used.`) && act.mutate({ id: d.id, to: "void" })}>Void</Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {list.data && list.data.meta.total > list.data.meta.limit && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</Button>
          <Button size="sm" variant="outline" disabled={!list.data.meta.hasMore} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}

      {editing && <DocumentEditor kind={kind} doc={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), refresh())} />}
      {viewing && <DocumentView id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

const blankLine = (): SalesLine => ({ description: "", quantity: 1, unitPrice: 0, taxable: true });

function DocumentEditor({ kind, doc, onClose, onSaved }: { kind: DocKind; doc: SalesDocument | null; onClose: () => void; onSaved: () => void }) {
  const tax = useQuery({ queryKey: ["finance", "tax"], queryFn: financeApi.tax });
  const k = doc?.kind ?? kind;
  const [billTo, setBillTo] = useState<BillTo>(doc?.billTo ?? { name: "", email: "", phone: "", address: "", kraPin: "" });
  const [customerId, setCustomerId] = useState<string | null>(doc?.customerId ?? null);
  const [issueDate, setIssueDate] = useState(doc?.issueDate ?? today());
  const [dueDate, setDueDate] = useState(doc?.dueDate ?? plusDays(k === "invoice" ? 14 : 30));
  const [lines, setLines] = useState<SalesLine[]>(doc?.lines.map(({ description, quantity, unitPrice, taxable }) => ({ description, quantity, unitPrice, taxable })) ?? [blankLine()]);
  const [notes, setNotes] = useState(doc?.notes ?? "");
  const [inclusive, setInclusive] = useState<boolean | null>(doc ? doc.pricesIncludeTax : null);
  const [find, setFind] = useState("");
  const hits = useQuery({ queryKey: ["search", find], queryFn: () => controlApi.search(find), enabled: find.trim().length >= 3 });

  const vatOn = doc ? doc.taxRateBp > 0 : !!tax.data?.vatEnabled;
  const rate = doc ? doc.taxRateBp : tax.data?.vatEnabled ? tax.data.vatRateBp : 0;
  const incl = inclusive ?? tax.data?.pricesIncludeVat ?? true;
  const totals = useMemo(() => documentTotals(lines, rate, incl), [lines, rate, incl]);
  const valid = billTo.name.trim() && lines.length && lines.every((l) => l.description.trim() && l.quantity > 0 && l.unitPrice >= 0);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        customerId,
        billTo: { ...billTo, name: billTo.name.trim() },
        issueDate,
        dueDate: dueDate || null,
        lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity), unitPrice: Math.round(Number(l.unitPrice)) })),
        pricesIncludeTax: incl,
        notes: notes.trim() || null,
      };
      return doc ? financeApi.updateDocument(doc.id, body) : financeApi.createDocument({ kind: k, ...body });
    },
    onSuccess: () => (toast.success(doc ? "Saved" : `${k === "invoice" ? "Invoice" : "Quote"} created`), onSaved()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setLine = (i: number, patch: Partial<SalesLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{doc ? `Edit ${doc.number}` : `New ${k}`}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => (e.preventDefault(), valid && save.mutate())}>
          <section className="grid gap-2">
            <Label>For</Label>
            {!doc && (
              <div className="relative">
                <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an existing customer (optional)" />
                {find.trim().length >= 3 && (hits.data?.length ?? 0) > 0 && (
                  <ul className="absolute z-10 mt-1 w-full rounded-md border border-border bg-popover shadow">
                    {hits.data!.filter((h) => h.type === "customer" && h.customerId).slice(0, 6).map((h) => (
                      <li key={h.customerId}>
                        <button
                          type="button"
                          className="w-full px-3 py-2 text-left text-sm hover:bg-accent"
                          onClick={() => (setCustomerId(h.customerId), setBillTo((b) => ({ ...b, name: h.title })), setFind(""))}
                        >
                          {h.title} <span className="text-xs text-muted-foreground">{h.subtitle}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label="Name" placeholder="Name or company *" value={billTo.name} onChange={(e) => setBillTo({ ...billTo, name: e.target.value })} required />
              <Input aria-label="KRA PIN" placeholder="Their KRA PIN (optional)" value={billTo.kraPin ?? ""} onChange={(e) => setBillTo({ ...billTo, kraPin: e.target.value.toUpperCase() })} />
              <Input aria-label="Email" placeholder="Email" type="email" value={billTo.email ?? ""} onChange={(e) => setBillTo({ ...billTo, email: e.target.value })} />
              <Input aria-label="Phone" placeholder="Phone" value={billTo.phone ?? ""} onChange={(e) => setBillTo({ ...billTo, phone: e.target.value })} />
              <Input aria-label="Address" className="sm:col-span-2" placeholder="Address" value={billTo.address ?? ""} onChange={(e) => setBillTo({ ...billTo, address: e.target.value })} />
            </div>
            {customerId && (
              <p className="text-xs text-muted-foreground">
                Linked to a customer account. <button type="button" className="underline" onClick={() => setCustomerId(null)}>Unlink</button>
              </p>
            )}
          </section>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="d-issue">Date</Label>
              <Input id="d-issue" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required />
            </div>
            <div>
              <Label htmlFor="d-due">{k === "invoice" ? "Pay by" : "Valid until"}</Label>
              <Input id="d-due" type="date" value={dueDate ?? ""} min={issueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>
          </div>

          <section className="space-y-2">
            <Label>Items</Label>
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 items-center gap-2">
                <Input aria-label="Description" className="col-span-12 sm:col-span-6" placeholder="e.g. Fibre installation" value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} />
                <Input aria-label="Quantity" className="col-span-3 sm:col-span-1" type="number" min={0.01} step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) })} />
                <Input aria-label="Unit price (KES)" className="col-span-4 sm:col-span-2" type="number" min={0} step={1} value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: Number(e.target.value) })} />
                <span className="col-span-3 text-right text-sm tabular-nums sm:col-span-2">{kes((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0))}</span>
                <div className="col-span-2 flex items-center justify-end gap-1 sm:col-span-1">
                  {vatOn && (
                    <input type="checkbox" title="VAT applies" aria-label="VAT applies" checked={l.taxable} onChange={(e) => setLine(i, { taxable: e.target.checked })} />
                  )}
                  <button type="button" aria-label="Remove item" className="rounded p-1 hover:bg-muted disabled:opacity-30" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, blankLine()])} disabled={lines.length >= 100}>
              <Plus className="mr-1 h-4 w-4" /> Add item
            </Button>
          </section>

          <section className="flex flex-wrap items-start justify-between gap-4 rounded-lg bg-muted/40 p-3 text-sm">
            <div className="space-y-1">
              {vatOn ? (
                <>
                  <p>VAT {(rate / 100).toFixed(rate % 100 ? 2 : 0)}%{vatOn && " (tick or untick each item)"}</p>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={incl} onChange={(e) => setInclusive(e.target.checked)} /> Prices include VAT
                  </label>
                </>
              ) : (
                <p className="text-muted-foreground">No VAT: turn it on under Finance → VAT if you are VAT-registered.</p>
              )}
            </div>
            <dl className="min-w-[200px] space-y-1 tabular-nums">
              <div className="flex justify-between gap-6"><dt>Subtotal</dt><dd>{kes(totals.subtotal)}</dd></div>
              {vatOn && <div className="flex justify-between gap-6"><dt>VAT</dt><dd>{kes(totals.taxAmount)}</dd></div>}
              <div className="flex justify-between gap-6 font-semibold"><dt>Total</dt><dd>{kes(totals.total)}</dd></div>
            </dl>
          </section>

          <div>
            <Label htmlFor="d-notes">Notes on the {k}</Label>
            <Textarea id="d-notes" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Payment details, scope of work, terms" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || save.isPending}>
              {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {doc ? "Save" : `Create ${k}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Printable invoice / quote. "Print" opens the browser's print dialog, where "Save as PDF" makes the file. */
function DocumentView({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, isLoading } = useQuery({ queryKey: ["finance", "document", id], queryFn: () => financeApi.document(id) });
  const brand = useBranding();
  const b = brand.branding;
  const isp = brand.tenant?.name ?? b?.appName ?? "";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[94vh] max-w-3xl overflow-y-auto print:max-h-none print:overflow-visible print:border-0 print:shadow-none">
        {isLoading || !data ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          <article id="printable-doc" className="space-y-6 bg-white p-2 text-sm text-black">
            <header className="flex items-start justify-between gap-4">
              <div>
                {b?.logoUrl && <img src={b.logoUrl} alt="" className="mb-2 h-12 w-auto" />}
                <p className="text-lg font-semibold">{isp}</p>
                {data.seller?.kraPin && <p>KRA PIN: {data.seller.kraPin}</p>}
              </div>
              <div className="text-right">
                <p className="text-2xl font-bold uppercase tracking-wide">{data.kind === "invoice" ? (data.taxRateBp > 0 ? "Tax invoice" : "Invoice") : "Quotation"}</p>
                <p className="font-mono">{data.number}</p>
                <p>Date: {formatDate(data.issueDate)}</p>
                {data.dueDate && <p>{data.kind === "invoice" ? "Pay by" : "Valid until"}: {formatDate(data.dueDate)}</p>}
                {data.status === "paid" && <p className="mt-1 font-semibold text-green-700">PAID</p>}
                {data.status === "void" && <p className="mt-1 font-semibold text-red-700">VOID</p>}
              </div>
            </header>
            <section>
              <p className="text-xs uppercase text-gray-500">{data.kind === "invoice" ? "Bill to" : "Prepared for"}</p>
              <p className="font-semibold">{data.billTo.name}</p>
              {data.billTo.address && <p>{data.billTo.address}</p>}
              {[data.billTo.phone, data.billTo.email].filter(Boolean).join(" · ") && <p>{[data.billTo.phone, data.billTo.email].filter(Boolean).join(" · ")}</p>}
              {data.billTo.kraPin && <p>KRA PIN: {data.billTo.kraPin}</p>}
            </section>
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-gray-400 text-left">
                  <th className="py-1">Item</th>
                  <th className="py-1 text-right">Qty</th>
                  <th className="py-1 text-right">Unit price</th>
                  <th className="py-1 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.map((l, i) => (
                  <tr key={i} className="border-b border-gray-200">
                    <td className="py-1">{l.description}{data.taxRateBp > 0 && !l.taxable && <span className="text-xs text-gray-500"> (VAT exempt)</span>}</td>
                    <td className="py-1 text-right tabular-nums">{l.quantity}</td>
                    <td className="py-1 text-right tabular-nums">{kes(l.unitPrice)}</td>
                    <td className="py-1 text-right tabular-nums">{kes(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="ml-auto w-64 space-y-1 tabular-nums">
              <div className="flex justify-between"><dt>Subtotal{data.taxRateBp > 0 ? " (excl. VAT)" : ""}</dt><dd>{kes(data.subtotal)}</dd></div>
              {data.taxRateBp > 0 && <div className="flex justify-between"><dt>VAT {data.taxRateBp / 100}%</dt><dd>{kes(data.taxAmount)}</dd></div>}
              <div className="flex justify-between border-t border-gray-400 pt-1 text-base font-bold"><dt>Total</dt><dd>{kes(data.total)}</dd></div>
            </dl>
            {data.notes && <p className="whitespace-pre-wrap">{data.notes}</p>}
            {data.seller?.footer && <footer className="whitespace-pre-wrap border-t border-gray-300 pt-2 text-xs text-gray-600">{data.seller.footer}</footer>}
          </article>
        )}
        <DialogFooter className="print:hidden">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => window.print()} disabled={!data}><Printer className="mr-1 h-4 w-4" /> Print or save as PDF</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
