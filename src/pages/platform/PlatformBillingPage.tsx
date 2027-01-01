import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Ban, Download, AlertTriangle, Zap, Bell, Plus, Trash2, Play, Receipt, CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DraftInvoices } from "@/components/platform/DraftInvoices";
import { platformApi } from "@/lib/platform-api";
import type {
  DunningAction, DunningChannel, DunningRuleInput, PlatformInvoice, PlatformInvoiceStatus, PlatformPaymentMethod,
} from "@/lib/platform-types";
import { downloadText, errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/format";
import { BILLING_CBK_NOTE, CURRENCY } from "@/config/pricing";

const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

function invoiceTone(status: PlatformInvoiceStatus): { tone?: "success" | "warning" | "danger" | "info" | "neutral"; label?: string } {
  if (status === "overdue") return { tone: "danger", label: "Overdue" };
  if (status === "open") return { tone: "info", label: "Open" };
  if (status === "void") return { tone: "neutral", label: "Void" };
  if (status === "draft") return { tone: "neutral", label: "Draft" };
  return {};
}

export default function PlatformBillingPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<PlatformInvoiceStatus | "all">("all");
  const [payInvoice, setPayInvoice] = useState<PlatformInvoice | null>(null);
  const [voidInvoice, setVoidInvoice] = useState<PlatformInvoice | null>(null);
  const [autoSuspendOpen, setAutoSuspendOpen] = useState(false);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "invoices", status],
    queryFn: () => platformApi.listInvoices({ status: status === "all" ? undefined : status }),
  });

  const markPaid = useMutation({
    mutationFn: ({ id, method, reference }: { id: string; method: PlatformPaymentMethod; reference: string }) =>
      platformApi.markInvoicePaid(id, method, reference),
    onSuccess: () => {
      toast({ title: "Invoice marked paid", description: "Tenant reactivated if all dues are settled. Recorded in the audit log." });
      qc.invalidateQueries({ queryKey: ["plat"] });
      setPayInvoice(null);
    },
    onError: fail("Could not record payment"),
  });
  const voidInv = useMutation({
    mutationFn: platformApi.voidInvoice,
    onSuccess: () => {
      toast({ title: "Invoice voided", description: "Recorded in the audit log." });
      qc.invalidateQueries({ queryKey: ["plat"] });
      setVoidInvoice(null);
    },
    onError: fail("Could not void invoice"),
  });
  const autoSuspend = useMutation({
    mutationFn: () => platformApi.runAutoSuspend(30),
    onSuccess: ({ suspended }) => {
      toast({
        title: suspended.length ? `Auto-suspended ${suspended.length} tenant(s)` : "No tenants exceeded the grace period",
        description: suspended.map((t) => t.name).join(", ") || "Recorded in the audit log.",
      });
      qc.invalidateQueries({ queryKey: ["plat"] });
      setAutoSuspendOpen(false);
    },
    onError: fail("Auto-suspend failed"),
  });
  const generateMonthly = useMutation({
    mutationFn: () => platformApi.generateMonthlyInvoices(),
    onSuccess: (res) => {
      toast({
        title: res.created.length
          ? `Created ${res.created.length} invoice(s)`
          : "No new invoices",
        description: res.created.length
          ? res.created.some((i) => i.status === "draft")
            ? "They wait below for your approval."
            : res.created.map((i) => i.number).join(", ")
          : `${res.skipped.length} skipped (already invoiced or not billable).`,
      });
      qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: fail("Monthly invoice generation failed"),
  });
  const runLifecycle = useMutation({
    mutationFn: () => platformApi.runSaasLifecycle(),
    onSuccess: () => {
      toast({ title: "Lifecycle tick completed", description: "Overdue → suspend → purge transitions applied." });
      qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: fail("Lifecycle run failed"),
  });

  const { data: claims } = useQuery({
    queryKey: ["plat", "isp-payments", "pending"],
    queryFn: () => platformApi.listPlatformPayments({ status: "pending_approval" }),
  });
  const approveClaim = useMutation({
    mutationFn: (id: string) => platformApi.approvePlatformPayment(id),
    onSuccess: () => {
      toast({ title: "Payment approved", description: "ISP activated, or its balance topped up." });
      qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: fail("Approve failed"),
  });
  const rejectClaim = useMutation({
    mutationFn: (id: string) => platformApi.rejectPlatformPayment(id, "Rejected by platform owner"),
    onSuccess: () => {
      toast({ title: "Payment rejected" });
      qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: fail("Reject failed"),
  });

  const totals = (data ?? []).reduce(
    (a, i) => {
      if (i.status === "paid") a.paid += i.amountKes;
      if (i.status === "open" || i.status === "overdue") a.outstanding += i.amountKes;
      if (i.status === "overdue") a.overdueCount += 1;
      return a;
    },
    { paid: 0, outstanding: 0, overdueCount: 0 },
  );

  const exportCsv = () => {
    const rows = [
      ["Number", "Tenant", "Status", "Issued", "Due", "Paid", "Method", "Reference", `Amount ${CURRENCY}`],
      ...(data ?? []).map((i) => [
        i.number, i.tenantName, i.status, i.issuedAt, i.dueAt, i.paidAt ?? "",
        i.method ?? "", i.reference ?? "", String(i.amountKes),
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    downloadText(`platform-invoices-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">SaaS billing</h1>
          <p className="text-sm text-muted-foreground">
            Invoices NetPort issues to ISP owners in {CURRENCY}. Mark paid to lift suspensions automatically.
            Amounts follow each ISP's plan or agreed price.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={generateMonthly.isPending}
            onClick={() => generateMonthly.mutate()}
          >
            <CalendarPlus className="mr-1 h-4 w-4" />
            {generateMonthly.isPending ? "Creating…" : "Create bills that are due"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setAutoSuspendOpen(true)}>
            <Zap className="mr-1 h-4 w-4" /> Run auto-suspend
          </Button>
          <Button variant="outline" size="sm" disabled={runLifecycle.isPending} onClick={() => runLifecycle.mutate()}>
            <Play className="mr-1 h-4 w-4" /> {runLifecycle.isPending ? "Running…" : "Run lifecycle"}
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!data?.length}>
            <Download className="mr-1 h-4 w-4" /> Export CSV
          </Button>
        </div>
      </header>

      <div className="rounded-xl border border-warning/30 bg-warning-soft/40 px-4 py-3 text-sm text-muted-foreground">
        {BILLING_CBK_NOTE}
      </div>

      <DraftInvoices onVoid={setVoidInvoice} />

      {(claims?.length ?? 0) > 0 && (
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-semibold">Pending ISP payment claims</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tenant</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Ref</TableHead>
                <TableHead className="text-right">KES</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {claims!.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>{c.tenantName}</TableCell>
                  <TableCell>{c.kind === "sms_credits" ? `SMS ×${c.segments ?? "?"}` : c.kind === "plan_start" ? "Plan start (first month)" : "SaaS invoice"}</TableCell>
                  <TableCell className="font-mono text-xs">{c.providerReceipt ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums"><Money amount={c.amountKes} /></TableCell>
                  <TableCell className="space-x-2 text-right">
                    <Button size="sm" disabled={approveClaim.isPending} onClick={() => approveClaim.mutate(c.id)}>
                      Approve
                    </Button>
                    <Button size="sm" variant="outline" disabled={rejectClaim.isPending} onClick={() => rejectClaim.mutate(c.id)}>
                      Reject
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label={`Collected (${CURRENCY})`} value={<Money amount={totals.paid} className="text-xl font-semibold" />} />
        <Stat
          label="Outstanding"
          value={<Money amount={totals.outstanding} className="text-xl font-semibold" />}
          accent={totals.outstanding > 0 ? "warn" : undefined}
        />
        <Stat
          label="Overdue invoices"
          value={<span className="num text-xl font-semibold">{totals.overdueCount}</span>}
          accent={totals.overdueCount > 0 ? "danger" : undefined}
        />
      </section>

      <div className="flex flex-wrap gap-2">
        <Select value={status} onValueChange={(v) => setStatus(v as PlatformInvoiceStatus | "all")}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="overdue">Overdue</SelectItem>
            <SelectItem value="paid">Paid</SelectItem>
            <SelectItem value="void">Void</SelectItem>
            <SelectItem value="draft">Draft</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="overflow-hidden rounded-xl border border-border/60 bg-card">
        <Table>
          <TableHeader>
            <TableRow className="h-9 bg-surface-sunken hover:bg-surface-sunken">
              <TableHead className="text-xs font-medium">Invoice</TableHead>
              <TableHead className="text-xs font-medium">Tenant</TableHead>
              <TableHead className="text-xs font-medium">Issued</TableHead>
              <TableHead className="text-xs font-medium">Due</TableHead>
              <TableHead className="text-xs font-medium">Status</TableHead>
              <TableHead className="text-right text-xs font-medium">Amount</TableHead>
              <TableHead className="text-right text-xs font-medium">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 6 }).map((_, i) => (
                <TableRow key={i}><TableCell colSpan={7}><Skeleton className="h-9 w-full" /></TableCell></TableRow>
              ))
            ) : isError ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-sm text-destructive">{errorMessage(error)}</TableCell>
              </TableRow>
            ) : data?.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="p-0">
                  <EmptyState
                    icon={Receipt}
                    title="No invoices yet"
                    description="Issue invoices from a tenant’s detail panel when an ISP leaves trial or renews."
                  />
                </TableCell>
              </TableRow>
            ) : data?.map((inv) => {
              const tone = invoiceTone(inv.status);
              return (
                <TableRow key={inv.id} className="h-11">
                  <TableCell className="font-mono text-xs">{inv.number}</TableCell>
                  <TableCell className="text-sm font-medium">{inv.tenantName}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDate(inv.issuedAt)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatDate(inv.dueAt)}</TableCell>
                  <TableCell>
                    <StatusBadge status={inv.status} tone={tone.tone} label={tone.label} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Money amount={inv.amountKes} className="text-sm font-semibold" />
                  </TableCell>
                  <TableCell className="text-right">
                    {(inv.status === "open" || inv.status === "overdue") && (
                      <>
                        <Button size="sm" variant="ghost" className="text-success" onClick={() => setPayInvoice(inv)}>
                          <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Mark paid
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setVoidInvoice(inv)}>
                          <Ban className="mr-1 h-3.5 w-3.5" /> Void
                        </Button>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!payInvoice} onOpenChange={(o) => !o && setPayInvoice(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record payment for {payInvoice?.number}</DialogTitle>
          </DialogHeader>
          <PayForm
            key={payInvoice?.id}
            invoice={payInvoice}
            onSubmit={(v) => payInvoice && markPaid.mutate({ id: payInvoice.id, ...v })}
            loading={markPaid.isPending}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!voidInvoice} onOpenChange={(o) => !o && setVoidInvoice(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Void {voidInvoice?.number}?</AlertDialogTitle>
            <AlertDialogDescription>
              {voidInvoice?.tenantName} will no longer owe{" "}
              {voidInvoice ? <Money amount={voidInvoice.amountKes} /> : null} for this invoice.
              This cannot be undone and will be recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={voidInv.isPending}
              onClick={(e) => { e.preventDefault(); if (voidInvoice) voidInv.mutate(voidInvoice.id); }}
            >
              Void invoice
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={autoSuspendOpen} onOpenChange={setAutoSuspendOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-warning" /> Run auto-suspension?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Any past-due tenant whose oldest unpaid invoice is more than <strong>30 days overdue</strong> will be
              suspended. Their end customers lose access until payment. This will be recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={autoSuspend.isPending}
              onClick={(e) => { e.preventDefault(); autoSuspend.mutate(); }}
            >
              Run now
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DunningSection />
    </div>
  );
}

function DunningSection() {
  const qc = useQueryClient();
  const { data: rules, isLoading } = useQuery({ queryKey: ["plat", "dunning"], queryFn: platformApi.listDunningRules });
  const upsert = useMutation({
    mutationFn: platformApi.upsertDunningRule,
    onSuccess: (list) => qc.setQueryData(["plat", "dunning"], list),
    onError: fail("Could not save the reminder"),
    onSettled: () => qc.invalidateQueries({ queryKey: ["plat", "dunning"] }),
  });
  const remove = useMutation({
    mutationFn: platformApi.deleteDunningRule,
    onSuccess: (list) => { toast({ title: "Reminder removed" }); qc.setQueryData(["plat", "dunning"], list); },
    onError: fail("Could not remove the reminder"),
  });
  const run = useMutation({
    mutationFn: platformApi.runDunning,
    onSuccess: ({ actions }) => {
      toast({
        title: actions ? `Extra reminders: ${actions} sent` : "Nothing to send",
        description: "All triggers logged in platform audit.",
      });
      qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: fail("Could not send the reminders"),
  });
  const [draft, setDraft] = useState<DunningRuleInput | null>(null);
  const [deleteId, setDeleteId] = useState<{ id: string; name: string } | null>(null);

  return (
    <section className="rounded-xl border border-border/60 bg-card p-5">
      <header className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary-soft text-primary">
            <Bell className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-base font-semibold">Extra reminders</h2>
            <p className="text-xs text-muted-foreground">NetPort already reminds, warns and pauses ISPs by itself. These extra messages go out only when you press the button.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDraft({ name: "New rule", daysOverdue: 5, channel: "email", action: "remind", enabled: true })}
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> Add rule
          </Button>
          <Button size="sm" onClick={() => run.mutate()} disabled={run.isPending}>
            <Play className="mr-1 h-3.5 w-3.5" /> Send extra reminders
          </Button>
        </div>
      </header>

      <div className="overflow-hidden rounded-xl border border-border/60">
        <Table>
          <TableHeader>
            <TableRow className="h-9 bg-surface-sunken hover:bg-surface-sunken">
              <TableHead className="text-xs font-medium">Enabled</TableHead>
              <TableHead className="text-xs font-medium">Name</TableHead>
              <TableHead className="text-right text-xs font-medium">Days overdue</TableHead>
              <TableHead className="text-xs font-medium">Channel</TableHead>
              <TableHead className="text-xs font-medium">Action</TableHead>
              <TableHead className="text-right text-xs font-medium" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={6}><Skeleton className="h-9 w-full" /></TableCell></TableRow>
            ) : !rules?.length ? (
              <TableRow>
                <TableCell colSpan={6} className="p-0">
                  <EmptyState
                    title="No extra reminders"
                    description="Add a rule to remind or suspend ISPs when platform invoices go unpaid."
                  />
                </TableCell>
              </TableRow>
            ) : [...rules].sort((a, b) => a.daysOverdue - b.daysOverdue).map((r) => (
              <TableRow key={r.id} className="h-11">
                <TableCell>
                  <Switch checked={r.enabled} disabled={upsert.isPending} onCheckedChange={(v) => upsert.mutate({ ...r, enabled: v })} />
                </TableCell>
                <TableCell className="font-medium">{r.name}</TableCell>
                <TableCell className="text-right num">{r.daysOverdue}d</TableCell>
                <TableCell>
                  <StatusBadge status="lead" label={r.channel === "in_app" ? "In-app" : r.channel.toUpperCase()} tone="neutral" />
                </TableCell>
                <TableCell>
                  <StatusBadge
                    status={r.action === "suspend" ? "suspended" : r.action === "warn" ? "past_due" : "open"}
                    label={r.action === "suspend" ? "Suspend" : r.action === "warn" ? "Warn" : "Remind"}
                  />
                </TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="ghost" onClick={() => setDraft(r)}>Edit</Button>
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleteId({ id: r.id, name: r.name })}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{draft?.id ? "Edit reminder" : "Add reminder"}</DialogTitle></DialogHeader>
          {draft && (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label>Name</Label>
                <Input value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="grid gap-1.5">
                  <Label>Days overdue</Label>
                  <Input
                    type="number"
                    min={0}
                    max={365}
                    value={draft.daysOverdue}
                    onChange={(e) => setDraft({ ...draft, daysOverdue: Number(e.target.value) })}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Channel</Label>
                  <Select value={draft.channel} onValueChange={(v) => setDraft({ ...draft, channel: v as DunningChannel })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="email">Email</SelectItem>
                      <SelectItem value="sms">SMS</SelectItem>
                      <SelectItem value="in_app">In-app</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label>Action</Label>
                  <Select value={draft.action} onValueChange={(v) => setDraft({ ...draft, action: v as DunningAction })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="remind">Remind</SelectItem>
                      <SelectItem value="warn">Warn</SelectItem>
                      <SelectItem value="suspend">Suspend tenant</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              disabled={!draft || upsert.isPending || draft.name.trim().length < 2}
              onClick={() => {
                if (!draft) return;
                upsert.mutate(
                  { ...draft, name: draft.name.trim() },
                  { onSuccess: () => { setDraft(null); toast({ title: "Rule saved" }); } },
                );
              }}
            >
              {upsert.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={(o) => !o && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete rule “{deleteId?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>This will be recorded in the audit log.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (deleteId) {
                  remove.mutate(deleteId.id);
                  setDeleteId(null);
                }
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function Stat({
  label, value, accent,
}: { label: string; value: ReactNode; accent?: "warn" | "danger" }) {
  const ring = accent === "danger" ? "border-destructive/40" : accent === "warn" ? "border-warning/40" : "border-border/60";
  return (
    <div className={`rounded-xl border ${ring} bg-card p-4`}>
      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="mt-1">{value}</div>
    </div>
  );
}

function PayForm({
  invoice, onSubmit, loading,
}: {
  invoice: PlatformInvoice | null;
  onSubmit: (v: { method: PlatformPaymentMethod; reference: string }) => void;
  loading: boolean;
}) {
  const [method, setMethod] = useState<PlatformPaymentMethod>("mpesa");
  const [reference, setReference] = useState("");
  if (!invoice) return null;
  return (
    <>
      <div className="grid gap-3">
        <div className="rounded-lg bg-surface-sunken p-3 text-sm">
          <div className="font-semibold">{invoice.tenantName}</div>
          <div className="text-muted-foreground">
            <Money amount={invoice.amountKes} /> · due {formatDate(invoice.dueAt)}
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label>Method</Label>
          <Select value={method} onValueChange={(v) => setMethod(v as PlatformPaymentMethod)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="mpesa">M-Pesa</SelectItem>
              <SelectItem value="bank">Bank transfer</SelectItem>
              <SelectItem value="manual">Manual</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label>Reference</Label>
          <Input
            value={reference}
            maxLength={60}
            onChange={(e) => setReference(e.target.value)}
            placeholder="M-Pesa code or bank reference"
          />
        </div>
      </div>
      <DialogFooter>
        <Button disabled={loading || reference.trim().length < 2} onClick={() => onSubmit({ method, reference: reference.trim() })}>
          {loading ? "Recording…" : "Record payment"}
        </Button>
      </DialogFooter>
    </>
  );
}
