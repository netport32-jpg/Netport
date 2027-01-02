import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { EXPENSE_CATEGORIES, PERIODS, downloadCsv, financeApi, isoDay as iso, kes, periodDates as rangeDates, type ExpenseCategory, type ExpenseRow, type PeriodKey as RangeKey } from "@/lib/finance-api";

/** Finance → Expenses & VAT: what the ISP pays NetPort plus its own costs, and the VAT position. */
export default function AdminExpensesPage() {
  const { can } = useAdminPermissions();
  const canEdit = can("expenses.manage");
  const canTax = can("settings.payments");
  const qc = useQueryClient();
  const [rk, setRk] = useState<RangeKey>("this_month");
  const [custom, setCustom] = useState(rangeDates("this_month"));
  const range = rk === "custom" ? custom : rangeDates(rk);
  const [category, setCategory] = useState<ExpenseCategory | "">("");
  const [editing, setEditing] = useState<ExpenseRow | "new" | null>(null);

  const report = useQuery({ queryKey: ["finance", "expenses", range], queryFn: () => financeApi.expenses(range), enabled: range.from <= range.to });
  const vat = useQuery({ queryKey: ["finance", "vat", range], queryFn: () => financeApi.vat(range), enabled: range.from <= range.to });
  const del = useMutation({
    mutationFn: (id: string) => financeApi.deleteExpense(id),
    onSuccess: () => (toast.success("Expense removed"), qc.invalidateQueries({ queryKey: ["finance"] })),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rows = (report.data?.rows ?? []).filter((r) => !category || r.category === category);
  const exportCsv = () =>
    downloadCsv(`expenses-${range.from}-to-${range.to}.csv`, [
      ["Date", "Category", "Vendor", "Description", "Amount (KES)", "VAT inside (KES)", "Reference", "Source"],
      ...rows.map((r) => [r.spentOn, EXPENSE_CATEGORIES[r.category] ?? r.category, r.vendor, r.description, r.amount, r.taxAmount, r.reference, r.source === "netport" ? "NetPort" : "Recorded"]),
    ]);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Expenses & VAT</h1>
          <p className="text-sm text-muted-foreground">What you paid NetPort (plan and SMS) and the costs you record, with export for your accountant.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={exportCsv} disabled={!rows.length}><Download className="mr-1 h-4 w-4" /> Export CSV</Button>
          {canEdit && <Button onClick={() => setEditing("new")}><Plus className="mr-1 h-4 w-4" /> Add expense</Button>}
        </div>
      </header>

      <div className="flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="x-range" className="text-xs">Period</Label>
          <select id="x-range" className="block h-9 rounded-md border border-input bg-background px-3 text-sm" value={rk} onChange={(e) => setRk(e.target.value as RangeKey)}>
            {Object.entries(PERIODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        {rk === "custom" && (
          <>
            <div><Label htmlFor="x-from" className="text-xs">From</Label><Input id="x-from" type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></div>
            <div><Label htmlFor="x-to" className="text-xs">To</Label><Input id="x-to" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></div>
          </>
        )}
        <div>
          <Label htmlFor="x-cat" className="text-xs">Category</Label>
          <select id="x-cat" className="block h-9 rounded-md border border-input bg-background px-3 text-sm" value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory | "")}>
            <option value="">All categories</option>
            {Object.entries(EXPENSE_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>

      {report.data && (
        <dl className="grid gap-3 sm:grid-cols-4">
          <Stat label="Total spent" value={kes(report.data.totals.all)} />
          <Stat label="Paid to NetPort" value={kes(report.data.totals.netport)} hint="Plan and message top-ups" />
          <Stat label="Your recorded costs" value={kes(report.data.totals.own)} />
          <Stat label="VAT you can claim" value={kes(report.data.totals.inputVat)} hint="Input VAT on recorded costs" />
        </dl>
      )}

      {report.error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(report.error)}</p>}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-surface-sunken text-xs">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Date</th>
              <th className="px-3 py-2 text-left font-medium">Category</th>
              <th className="px-3 py-2 text-left font-medium">Description</th>
              <th className="px-3 py-2 text-left font-medium">Vendor</th>
              <th className="px-3 py-2 text-right font-medium">Amount</th>
              <th className="px-3 py-2 text-right font-medium">VAT</th>
              <th className="px-3 py-2"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {report.isLoading ? (
              <tr><td colSpan={7} className="p-3"><Skeleton className="h-10 w-full" /></td></tr>
            ) : !rows.length ? (
              <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground">Nothing in this period.</td></tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-3 py-2 tabular-nums">{formatDate(r.spentOn)}</td>
                  <td className="px-3 py-2">{EXPENSE_CATEGORIES[r.category] ?? r.category}</td>
                  <td className="px-3 py-2">{r.description}{r.reference && <span className="ml-1 font-mono text-xs text-muted-foreground">{r.reference}</span>}</td>
                  <td className="px-3 py-2">{r.vendor ?? "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{kes(r.amount)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.taxAmount ? kes(r.taxAmount) : "—"}</td>
                  <td className="px-3 py-2 text-right">
                    {r.editable && canEdit ? (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>Edit</Button>
                        <Button size="sm" variant="ghost" className="text-danger" aria-label="Remove expense" onClick={() => confirm("Remove this expense?") && del.mutate(r.id)}><Trash2 className="h-3 w-3" /></Button>
                      </div>
                    ) : r.source === "netport" ? (
                      <span className="text-xs text-muted-foreground">From NetPort billing</span>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="text-lg font-semibold">VAT for this period</h2>
        {vat.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : vat.data ? (
          <>
            {!vat.data.settings.vatEnabled && (
              <p className="text-sm text-muted-foreground">VAT is off. If you are VAT-registered, turn it on below and every new invoice records its VAT.</p>
            )}
            <dl className="grid gap-3 sm:grid-cols-3">
              <Stat label="VAT on sales (output)" value={kes(vat.data.outputVat)} hint={`${vat.data.sales.subscriberInvoices.count} paid subscriber invoices, ${vat.data.sales.ownInvoices.count} of your own`} />
              <Stat label="VAT on purchases (input)" value={kes(vat.data.inputVat)} hint={`${vat.data.purchases.count} recorded expenses`} />
              <Stat label={vat.data.netVatDue >= 0 ? "VAT to pay KRA" : "VAT credit"} value={kes(Math.abs(vat.data.netVatDue))} hint="Check with your accountant before filing" />
            </dl>
          </>
        ) : null}
        {canTax && <TaxSettingsForm />}
      </section>

      {editing && <ExpenseDialog row={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

function TaxSettingsForm() {
  const qc = useQueryClient();
  const tax = useQuery({ queryKey: ["finance", "tax"], queryFn: financeApi.tax });
  const [f, setF] = useState({ vatEnabled: false, ratePct: "16", pricesIncludeVat: true, kraPin: "", invoiceFooter: "" });
  useEffect(() => {
    if (tax.data)
      setF({
        vatEnabled: tax.data.vatEnabled,
        ratePct: String(tax.data.vatRateBp / 100),
        pricesIncludeVat: tax.data.pricesIncludeVat,
        kraPin: tax.data.kraPin ?? "",
        invoiceFooter: tax.data.invoiceFooter ?? "",
      });
  }, [tax.data]);
  const save = useMutation({
    mutationFn: () =>
      financeApi.setTax({
        vatEnabled: f.vatEnabled,
        vatRateBp: Math.round(Number(f.ratePct) * 100),
        pricesIncludeVat: f.pricesIncludeVat,
        kraPin: f.kraPin.trim() ? f.kraPin.trim().toUpperCase() : null,
        invoiceFooter: f.invoiceFooter.trim() || null,
      }),
    onSuccess: () => (toast.success("VAT settings saved"), qc.invalidateQueries({ queryKey: ["finance"] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rateOk = Number(f.ratePct) >= 0 && Number(f.ratePct) <= 50;
  return (
    <form className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2" onSubmit={(e) => (e.preventDefault(), rateOk && save.mutate())}>
      <label className="flex items-center gap-3 sm:col-span-2">
        <Switch checked={f.vatEnabled} onCheckedChange={(v) => setF({ ...f, vatEnabled: v })} />
        <span className="text-sm">I am VAT-registered: show VAT on invoices</span>
      </label>
      <div>
        <Label htmlFor="t-rate">VAT rate (%)</Label>
        <Input id="t-rate" type="number" min={0} max={50} step="0.01" value={f.ratePct} onChange={(e) => setF({ ...f, ratePct: e.target.value })} />
      </div>
      <div>
        <Label htmlFor="t-pin">Your KRA PIN</Label>
        <Input id="t-pin" value={f.kraPin} placeholder="P051234567X" onChange={(e) => setF({ ...f, kraPin: e.target.value.toUpperCase() })} />
      </div>
      <label className="flex items-center gap-3 sm:col-span-2">
        <Switch checked={f.pricesIncludeVat} onCheckedChange={(v) => setF({ ...f, pricesIncludeVat: v })} />
        <span className="text-sm">Prices I type on invoices and quotes already include VAT (package prices always do)</span>
      </label>
      <div className="sm:col-span-2">
        <Label htmlFor="t-foot">Printed at the bottom of invoices and quotes</Label>
        <Textarea id="t-foot" rows={2} maxLength={1000} value={f.invoiceFooter} placeholder="Paybill 123456, account = invoice number. Thank you for your business." onChange={(e) => setF({ ...f, invoiceFooter: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={save.isPending || !rateOk}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save VAT settings</Button>
      </div>
    </form>
  );
}

function ExpenseDialog({ row, onClose }: { row: ExpenseRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    spentOn: row?.spentOn ?? iso(new Date()),
    category: (row?.category ?? "bandwidth") as ExpenseCategory,
    vendor: row?.vendor ?? "",
    description: row?.description ?? "",
    amount: row ? String(row.amount) : "",
    taxAmount: row ? String(row.taxAmount) : "0",
    reference: row?.reference ?? "",
  });
  const amount = Math.round(Number(f.amount));
  const taxAmount = Math.round(Number(f.taxAmount) || 0);
  const valid = f.description.trim() && amount >= 1 && taxAmount >= 0 && taxAmount <= amount;
  const save = useMutation({
    mutationFn: () => {
      const body = { spentOn: f.spentOn, category: f.category, vendor: f.vendor.trim() || null, description: f.description.trim(), amount, taxAmount, reference: f.reference.trim() || null };
      return row ? financeApi.updateExpense(row.id, body) : financeApi.addExpense(body);
    },
    onSuccess: () => (toast.success(row ? "Saved" : "Expense added"), qc.invalidateQueries({ queryKey: ["finance"] }), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{row ? "Edit expense" : "Add expense"}</DialogTitle></DialogHeader>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => (e.preventDefault(), valid && save.mutate())}>
          <div><Label htmlFor="e-date">Date</Label><Input id="e-date" type="date" value={f.spentOn} onChange={(e) => setF({ ...f, spentOn: e.target.value })} required /></div>
          <div>
            <Label htmlFor="e-cat">Category</Label>
            <select id="e-cat" className="block h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as ExpenseCategory })}>
              {Object.entries(EXPENSE_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div className="sm:col-span-2"><Label htmlFor="e-desc">What for</Label><Input id="e-desc" value={f.description} maxLength={300} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Upstream 1 Gbps, December" required /></div>
          <div><Label htmlFor="e-vendor">Paid to</Label><Input id="e-vendor" value={f.vendor} maxLength={120} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></div>
          <div><Label htmlFor="e-ref">Receipt / reference</Label><Input id="e-ref" value={f.reference} maxLength={80} onChange={(e) => setF({ ...f, reference: e.target.value })} /></div>
          <div><Label htmlFor="e-amt">Amount paid (KES)</Label><Input id="e-amt" type="number" min={1} step={1} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></div>
          <div>
            <Label htmlFor="e-vat">VAT inside (KES)</Label>
            <div className="flex gap-1">
              <Input id="e-vat" type="number" min={0} step={1} value={f.taxAmount} onChange={(e) => setF({ ...f, taxAmount: e.target.value })} />
              <Button type="button" variant="outline" size="sm" title="Work out 16% VAT inside the amount" disabled={!amount} onClick={() => setF({ ...f, taxAmount: String(Math.round((amount * 16) / 116)) })}>16%</Button>
            </div>
          </div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || save.isPending}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
