import { railLabel } from "@/lib/format";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { urlEnum } from "@/lib/format";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import {
  CheckCircle2, Download, Scale, AlertTriangle, ChevronLeft, ChevronRight,
  RefreshCcw, Search, X, Ban, Banknote, ArrowRightLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CollectionsReport } from "@/components/admin/payments/CollectionsReport";
import { DuplicatesReport } from "@/components/admin/payments/DuplicatesReport";
import { HeldPayments } from "@/components/admin/payments/HeldPayments";
import { PaymentStepsButton } from "@/components/payments/PaymentSteps";
import { MovePaymentDialog } from "@/components/admin/payments/MovePaymentDialog";
import { PossibleRepeatDialog, repeatQuestion, type RepeatAnswer, type RepeatQuestion } from "@/components/admin/payments/PossibleRepeatDialog";
import { PastImports, UndoRequests } from "@/components/admin/payments/PastImports";
import { StatementImportDialog } from "@/components/admin/payments/StatementImportDialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminApi, type AdminPayment, type ReversalRequest } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import type { PaymentMethod, PaymentProvider, PaymentStatus } from "@/lib/types";

const PAGE_SIZE = 50;
const TABS = ["all", "unmatched", "repeats", "refunds", "statements", "collections"];

export default function AdminPaymentsPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canApprove = can("payments.approve");
  const canRefund = can("payments.refund");
  const canImport = can("payments.import");

  const [params] = useSearchParams();
  const [status, setStatus] = useState<PaymentStatus | "all">(urlEnum(params.get("status"), "all"));
  const [method, setMethod] = useState<PaymentMethod | "all">(urlEnum(params.get("method"), "all"));
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [q, setQ] = useState(params.get("q") ?? "");
  const [page, setPage] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const [tab, setTab] = useState(TABS.find((t) => t === params.get("tab")) ?? "all");
  const [statementId, setStatementId] = useState<string | null>(null);
  const showStatement = (id: string) => {
    setStatementId(id);
    setTab("statements");
  };
  const [manualOpen, setManualOpen] = useState(false);
  const [manualCustomerId, setManualCustomerId] = useState("");
  const [manualCustomerQ, setManualCustomerQ] = useState("");
  const [manualAmount, setManualAmount] = useState("");
  const [manualProvider, setManualProvider] = useState<PaymentProvider>("manual");
  const [manualRef, setManualRef] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [approveTarget, setApproveTarget] = useState<AdminPayment | null>(null);
  const [approveNote, setApproveNote] = useState("");
  const [approveAsk, setApproveAsk] = useState<{ id: string; question: RepeatQuestion } | null>(null);
  const [refundTarget, setRefundTarget] = useState<AdminPayment | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [moveTarget, setMoveTarget] = useState<AdminPayment | null>(null);
  const [rejectTarget, setRejectTarget] = useState<AdminPayment | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const filters = {
    status: status === "all" ? undefined : status,
    method: method === "all" ? undefined : method,
    search: q || undefined,
  };

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "payments", { ...filters, page }],
    queryFn: () => adminApi.pagePayments({ ...filters, page, limit: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const { data: reversalsPage } = useQuery({
    queryKey: ["admin", "reversals", "pending"],
    // Approved ones stay until someone marks the money as sent back.
    queryFn: async () => {
      const [asked, approved] = await Promise.all([adminApi.pageReversals({ status: "requested", limit: 50 }), adminApi.pageReversals({ status: "approved", limit: 50 })]);
      return { data: [...asked.data, ...approved.data] };
    },
    enabled: canRefund || canApprove,
  });

  const { data: heldPage } = useQuery({
    queryKey: ["admin", "payments", "held", "count"],
    queryFn: () => adminApi.pageHeldPayments({ limit: 1 }),
  });
  const heldCount = heldPage?.meta.total ?? 0;

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pendingApproval = rows.filter(
    (p) =>
      (p.status === "pending_approval" && !p.heldAgainstId) ||
      (p.status === "pending" && (p.method === "claim" || p.method === "manual")),
  );

  const approve = useMutation({
    mutationFn: ({ id, answer }: { id: string; answer?: RepeatAnswer }) => adminApi.approvePayment(id, { note: approveNote.trim() || undefined, ...answer }),
    onSuccess: (p) => {
      toast(
        p.status === "duplicate"
          ? { title: "Closed as the same payment", description: "Nothing more was added to the customer." }
          : { title: "Payment approved", description: "If this pays for their package, their internet comes back by itself." },
      );
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      setApproveTarget(null);
      setApproveAsk(null);
      setApproveNote("");
    },
    onError: (e, v) => {
      const question = repeatQuestion(e, v.answer);
      setApproveAsk(question ? { id: v.id, question } : null);
      if (!question) toast({ title: "Couldn't approve", description: errorMessage(e), variant: "destructive" });
    },
  });

  const reject = useMutation({
    mutationFn: () => adminApi.rejectPayment(rejectTarget!.id, rejectReason.trim()),
    onSuccess: () => {
      toast({ title: "Payment rejected" });
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      setRejectTarget(null);
      setRejectReason("");
    },
    onError: (e) => toast({ title: "Couldn't reject", description: errorMessage(e), variant: "destructive" }),
  });

  const requestRefund = useMutation({
    mutationFn: () => adminApi.requestReversal(refundTarget!.id, { reason: refundReason.trim() }),
    onSuccess: () => {
      toast({
        title: "Refund requested",
        description: "Another staff member must approve it. If you are the only one, you can approve it yourself.",
      });
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      qc.invalidateQueries({ queryKey: ["admin", "reversals"] });
      setRefundTarget(null);
      setRefundReason("");
    },
    onError: (e) => toast({ title: "Couldn't request refund", description: errorMessage(e), variant: "destructive" }),
  });

  const decideReversal = useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: "approve" | "reject"; note?: string }) =>
      action === "approve"
        ? adminApi.approveReversal(id, note)
        : adminApi.rejectReversal(id, note || "Rejected"),
    onSuccess: (_, v) => {
      toast({
        title: v.action === "approve" ? "Refund approved" : "Refund rejected",
        description:
          v.action === "approve"
            ? "Send the money back on the M-Pesa portal, then mark it complete with the reference."
            : "Nothing was changed on the customer's account.",
      });
      qc.invalidateQueries({ queryKey: ["admin", "reversals"] });
    },
    onError: (e) => toast({ title: "Couldn't update refund", description: errorMessage(e), variant: "destructive" }),
  });

  const completeReversal = useMutation({
    mutationFn: ({ id, reference }: { id: string; reference: string }) =>
      adminApi.completeReversal(id, reference),
    onSuccess: () => {
      toast({ title: "Refund marked complete" });
      qc.invalidateQueries({ queryKey: ["admin", "reversals"] });
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
    onError: (e) => toast({ title: "Couldn't complete", description: errorMessage(e), variant: "destructive" }),
  });

  const { data: customerHits } = useQuery({
    queryKey: ["admin", "customers", "manual-pay", manualCustomerQ],
    queryFn: () => adminApi.listCustomers(manualCustomerQ || undefined),
    enabled: manualOpen && manualCustomerQ.trim().length >= 2,
  });

  const recordManual = useMutation({
    mutationFn: () =>
      adminApi.recordManualPayment({
        customerId: manualCustomerId,
        amount: Number(manualAmount),
        provider: manualProvider,
        reference: manualRef.trim() || undefined,
        note: manualNote.trim() || undefined,
      }),
    onSuccess: () => {
      toast({
        title: "Manual payment recorded",
        description: "Another staff member must approve it.",
      });
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      setManualOpen(false);
      setManualCustomerId("");
      setManualCustomerQ("");
      setManualAmount("");
      setManualRef("");
      setManualNote("");
      setManualProvider("manual");
    },
    onError: (e) => toast({ title: "Couldn't record payment", description: errorMessage(e), variant: "destructive" }),
  });

  const exportCsv = async () => {
    try {
      const csv = await adminApi.exportPaymentsCsv(filters);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `payments-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: "Export downloaded" });
    } catch (e) {
      toast({ title: "Export failed", description: errorMessage(e), variant: "destructive" });
    }
  };

  const activeFilters = [status !== "all", method !== "all", !!q].filter(Boolean).length;

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Payments</h1>
          <p className="text-sm text-muted-foreground">
            Approve payments, find the customer for unmatched ones, import statements and refund.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canApprove && (
            <Button size="sm" onClick={() => setManualOpen(true)}>
              <Banknote className="mr-1 h-4 w-4" /> Record manual payment
            </Button>
          )}
          {canImport && (
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Scale className="mr-1 h-4 w-4" /> Import statement
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="mr-1 h-4 w-4" /> Export CSV
          </Button>
        </div>
      </header>

      <Dialog open={manualOpen} onOpenChange={setManualOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record manual payment</DialogTitle>
            <DialogDescription>
              A payment in cash, by bank or at your desk. A different staff member must approve it before the customer gets it.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label>Customer</Label>
              <Input
                value={manualCustomerQ}
                onChange={(e) => {
                  setManualCustomerQ(e.target.value);
                  setManualCustomerId("");
                }}
                placeholder="Search name, phone, or account…"
              />
              {manualCustomerQ.trim().length >= 2 && (
                <ul className="max-h-36 overflow-y-auto rounded-md border border-border bg-muted/30 text-sm">
                  {(customerHits ?? []).slice(0, 8).map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        className={`w-full px-3 py-2 text-left hover:bg-accent ${
                          manualCustomerId === c.id ? "bg-primary/10 font-medium" : ""
                        }`}
                        onClick={() => {
                          setManualCustomerId(c.id);
                          setManualCustomerQ(`${c.fullName} · ${c.accountNumber}`);
                        }}
                      >
                        {c.fullName} · {c.accountNumber} · {c.phone}
                      </button>
                    </li>
                  ))}
                  {(customerHits ?? []).length === 0 && (
                    <li className="px-3 py-2 text-xs text-muted-foreground">No matches</li>
                  )}
                </ul>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="manual-amt">Amount (KES)</Label>
              <Input
                id="manual-amt"
                type="number"
                min={1}
                value={manualAmount}
                onChange={(e) => setManualAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Provider</Label>
              <Select value={manualProvider} onValueChange={(v) => setManualProvider(v as PaymentProvider)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">Cash / desk</SelectItem>
                  <SelectItem value="mpesa">M-Pesa (manual entry)</SelectItem>
                  <SelectItem value="bank">Bank transfer</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="manual-ref">Reference (optional)</Label>
              <Input id="manual-ref" value={manualRef} onChange={(e) => setManualRef(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="manual-note">Note (optional)</Label>
              <Textarea id="manual-note" rows={2} value={manualNote} onChange={(e) => setManualNote(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setManualOpen(false)}>Cancel</Button>
            <Button
              disabled={recordManual.isPending || !manualCustomerId || !(Number(manualAmount) > 0)}
              onClick={() => recordManual.mutate()}
            >
              {recordManual.isPending ? "Recording…" : "Record payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="all">All payments</TabsTrigger>
          <TabsTrigger value="unmatched">Unmatched payments</TabsTrigger>
          <TabsTrigger value="repeats">Possible repeats{heldCount > 0 ? ` (${heldCount})` : ""}</TabsTrigger>
          <TabsTrigger value="refunds">Refunds to approve</TabsTrigger>
          {canImport && <TabsTrigger value="statements">Statements</TabsTrigger>}
          <TabsTrigger value="collections">Collections</TabsTrigger>
        </TabsList>

        <TabsContent value="collections" className="mt-4">
          <CollectionsReport />
          {can("finance.view") && (
            <div className="mt-6">
              <DuplicatesReport />
            </div>
          )}
        </TabsContent>

        {canImport && (
          <TabsContent value="statements" className="mt-4">
            <PastImports openId={statementId} onOpen={setStatementId} />
          </TabsContent>
        )}

        <TabsContent value="repeats" className="space-y-4">
          <p className="text-sm text-muted-foreground">
            A payment that may be the same money as one you already counted, because that one has no code yet. Check your M-Pesa
            statement, then say if it is one payment or two.
          </p>
          <HeldPayments canDecide={canApprove} />
        </TabsContent>

        <TabsContent value="all" className="space-y-4">
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name, account, phone, M-Pesa receipt…"
                className="h-10 pl-9"
              />
            </div>
            <Select
              value={status}
              onValueChange={(v) => {
                setStatus(v as typeof status);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-10 w-full md:w-44">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="success">Paid</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="pending_approval">Awaiting approval</SelectItem>
                <SelectItem value="processing">Processing</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="reversed">Reversed</SelectItem>
                <SelectItem value="duplicate">Repeats</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={method}
              onValueChange={(v) => {
                setMethod(v as typeof method);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-10 w-full md:w-40">
                <SelectValue placeholder="Method" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All methods</SelectItem>
                <SelectItem value="stk">M-Pesa prompt</SelectItem>
                <SelectItem value="c2b">Paybill or Till</SelectItem>
                <SelectItem value="claim">Reported by customer</SelectItem>
                <SelectItem value="statement">Statement</SelectItem>
                <SelectItem value="manual">Manual</SelectItem>
              </SelectContent>
            </Select>
            {activeFilters > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStatus("all");
                  setMethod("all");
                  setSearch("");
                  setQ("");
                  setPage(1);
                }}
              >
                <X className="mr-1 h-3.5 w-3.5" /> Clear ({activeFilters})
              </Button>
            )}
          </div>

          {pendingApproval.length > 0 && canApprove && (
            <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
              <AlertTriangle className="mr-1 inline h-4 w-4" />
              {pendingApproval.length} payment{pendingApproval.length === 1 ? "" : "s"} on this page await
              staff approval. NetPort keeps a record of who approves.
            </div>
          )}

          <PaymentsTable
            rows={rows}
            isLoading={isLoading}
            error={error}
            emptyLabel={activeFilters ? "No payments match these filters" : "No payments yet"}
            onClear={
              activeFilters
                ? () => {
                    setStatus("all");
                    setMethod("all");
                    setSearch("");
                    setQ("");
                  }
                : undefined
            }
            canApprove={canApprove}
            canRefund={canRefund}
            onApprove={setApproveTarget}
            onReject={setRejectTarget}
            onRefund={setRefundTarget}
            onMove={setMoveTarget}
          />

          {meta && meta.total > 0 && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Showing {(meta.page - 1) * meta.limit + 1}–
                {Math.min(meta.page * meta.limit, meta.total)} of <span className="num">{meta.total}</span>
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={meta.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-4 w-4" /> Prev
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!meta.hasMore}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="unmatched" className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Money that arrived without an account number we know. Choose the customer for each one. Till payments never carry
            an account number; with a Paybill, customers type it and NetPort finds them by itself.
          </p>
          <UnmatchedPayments
            canApprove={canApprove}
            onApproved={() => qc.invalidateQueries({ queryKey: ["admin", "payments"] })}
          />
        </TabsContent>

        <TabsContent value="refunds" className="space-y-4">
          <p className="text-sm text-muted-foreground">
            A different staff member approves each refund. If you are the only one at your company, you can approve your own
            after confirming it is you. Send the money back on the M-Pesa portal, then mark it complete.
          </p>
          {canImport && (canApprove || canRefund) && <UndoRequests onOpen={showStatement} />}
          <ReversalsTable
            rows={reversalsPage?.data ?? []}
            canDecide={canApprove || canRefund}
            onApprove={(id) => decideReversal.mutate({ id, action: "approve" })}
            onReject={(id) => {
              const reason = window.prompt("Why do you reject it?");
              if (reason?.trim()) decideReversal.mutate({ id, action: "reject", note: reason.trim() });
            }}
            onComplete={(id) => {
              const reference = window.prompt("M-Pesa reversal reference");
              if (reference?.trim()) completeReversal.mutate({ id, reference: reference.trim() });
            }}
          />
        </TabsContent>
      </Tabs>

      <AlertDialog open={!!approveTarget} onOpenChange={(o) => !o && setApproveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Approve this payment?</AlertDialogTitle>
            <AlertDialogDescription>
              The money is added to the customer and may switch their internet back on. NetPort keeps a record.
              {approveTarget?.providerRef ? (
                <>
                  {" "}
                  Receipt <span className="font-mono">{approveTarget.providerRef}</span>.
                </>
              ) : approveTarget?.claimedRef ? (
                <>
                  {" "}
                  The customer or staff typed <span className="font-mono">{approveTarget.claimedRef}</span>. The provider has not
                  confirmed it, so check your statement first.
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="approve-note">Note (optional)</Label>
            <Input
              id="approve-note"
              value={approveNote}
              onChange={(e) => setApproveNote(e.target.value)}
              placeholder="Verified against SMS"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => approve.mutate({ id: approveTarget!.id })} disabled={approve.isPending}>
              {approve.isPending ? "Approving…" : "Approve"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!rejectTarget} onOpenChange={(o) => !o && setRejectTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject this payment?</AlertDialogTitle>
            <AlertDialogDescription>
              The customer gets nothing for it. Please say why.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="reject-reason">Reason</Label>
            <Textarea
              id="reject-reason"
              rows={2}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={!rejectReason.trim() || reject.isPending}
              onClick={() => reject.mutate()}
            >
              Reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!refundTarget} onOpenChange={(o) => !o && setRefundTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Request a refund?</AlertDialogTitle>
            <AlertDialogDescription>
              This does <strong>not</strong> move money yet. Another staff member must approve (or you, if you are the only one), then you
              complete the reversal on M-Pesa. Amount{" "}
              {refundTarget && <Money amount={refundTarget.amountReceived ?? refundTarget.amount} />}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="refund-reason">Reason</Label>
            <Textarea
              id="refund-reason"
              rows={3}
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="Duplicate payment / wrong account…"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={refundReason.trim().length < 4 || requestRefund.isPending}
              onClick={() => requestRefund.mutate()}
            >
              {requestRefund.isPending ? "Submitting…" : "Submit refund request"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PossibleRepeatDialog
        ask={approveAsk?.question ?? null}
        pending={approve.isPending}
        onAnswer={(answer) => approve.mutate({ id: approveAsk!.id, answer })}
        onClose={() => setApproveAsk(null)}
      />
      <MovePaymentDialog payment={moveTarget} onClose={() => setMoveTarget(null)} />
      {canImport && <StatementImportDialog open={importOpen} onOpenChange={setImportOpen} onShowDetails={showStatement} />}
    </div>
  );
}

function PaymentsTable({
  rows,
  isLoading,
  error,
  emptyLabel,
  onClear,
  canApprove,
  canRefund,
  onApprove,
  onReject,
  onRefund,
  onMove,
}: {
  rows: AdminPayment[];
  isLoading: boolean;
  error: unknown;
  emptyLabel: string;
  onClear?: () => void;
  canApprove: boolean;
  canRefund: boolean;
  onApprove: (p: AdminPayment) => void;
  onReject: (p: AdminPayment) => void;
  onRefund: (p: AdminPayment) => void;
  onMove: (p: AdminPayment) => void;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Time</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Customer</TableHead>
            <TableHead className="hidden h-9 bg-surface-sunken text-xs font-medium md:table-cell">Method</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">M-Pesa / ref</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Amount</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading ? (
            Array.from({ length: 8 }).map((_, i) => (
              <TableRow key={i}>
                <TableCell colSpan={7}>
                  <Skeleton className="h-9 w-full" />
                </TableCell>
              </TableRow>
            ))
          ) : error ? (
            <TableRow>
              <TableCell colSpan={7} className="py-10 text-center text-sm text-danger">
                {errorMessage(error)}
              </TableCell>
            </TableRow>
          ) : rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="p-0">
                <EmptyState
                  title={emptyLabel}
                  description={onClear ? "Try clearing filters." : "Payments appear when customers pay."}
                  action={
                    onClear ? (
                      <Button variant="outline" size="sm" onClick={onClear}>
                        Clear filters
                      </Button>
                    ) : undefined
                  }
                />
              </TableCell>
            </TableRow>
          ) : (
            rows.map((p) => {
              const needsApproval =
                (p.status === "pending_approval" && !p.heldAgainstId) ||
                (p.status === "pending" &&
                  (p.method === "claim" || p.method === "manual" || p.method === "statement"));
              return (
                <TableRow key={p.id} className="h-11 hover:bg-accent/50">
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground num">
                    {formatDate(p.createdAt, { dateStyle: "medium", timeStyle: "short" })}
                  </TableCell>
                  <TableCell>
                    <p className="text-sm font-medium leading-tight">{p.customerName ?? "No customer yet"}</p>
                    <p className="font-mono text-xs text-muted-foreground">
                      {p.customerAccountNumber ?? p.accountReference ?? "—"}
                    </p>
                    {p.movedFrom && (
                      <p className="text-xs text-muted-foreground">Moved from {p.movedFrom.name ?? p.movedFrom.accountNumber ?? "another customer"}</p>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                    {railLabel(p.method)} · {railLabel(p.provider)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {p.providerRef ?? p.claimedRef ?? "—"}
                    {!p.providerRef && p.claimedRef && <span className="block font-sans text-muted-foreground">Typed, not confirmed</span>}
                  </TableCell>
                  <TableCell className="text-right">
                    <Money amount={p.amountReceived ?? p.amount} className="text-sm font-semibold" />
                    {p.amountReceivedExact != null && (
                      <span className="block text-xs text-muted-foreground">
                        Paid <Money amount={p.amountReceivedExact} decimals />
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={p.status === "success" ? "completed" : p.status} label={p.heldAgainstId ? "Possible repeat" : undefined} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <PaymentStepsButton paymentId={p.id} asStaff />
                      {canApprove && needsApproval && (
                        <>
                          <Button size="sm" variant="ghost" className="text-success" onClick={() => onApprove(p)}>
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve
                          </Button>
                          <Button size="sm" variant="ghost" className="text-danger" onClick={() => onReject(p)}>
                            <Ban className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                      {canRefund && p.status === "success" && (
                        <Button size="sm" variant="ghost" onClick={() => onRefund(p)}>
                          <RefreshCcw className="mr-1 h-3.5 w-3.5" /> Refund
                        </Button>
                      )}
                      {canApprove && p.status === "success" && p.customerId && p.provider !== "credit" && p.provider !== "voucher" && (
                        <Button size="sm" variant="ghost" onClick={() => onMove(p)}>
                          <ArrowRightLeft className="mr-1 h-3.5 w-3.5" /> Move
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function UnmatchedPayments({ canApprove, onApproved }: { canApprove: boolean; onApproved: () => void }) {
  const [search, setSearch] = useState("");
  const [allocating, setAllocating] = useState<AdminPayment | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [customerQ, setCustomerQ] = useState("");
  const [ask, setAsk] = useState<RepeatQuestion | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "payments", "suspense"],
    queryFn: () => adminApi.pageSuspensePayments({ limit: 100 }),
  });

  const unmatched = data?.data ?? [];

  const { data: customers } = useQuery({
    queryKey: ["admin", "customers", "alloc", customerQ],
    queryFn: () => adminApi.listCustomers(customerQ || undefined),
    enabled: !!allocating,
  });

  const allocate = useMutation({
    mutationFn: (answer?: RepeatAnswer) => adminApi.approvePayment(allocating!.id, { customerId, ...answer }),
    onSuccess: (p) => {
      toast(p.status === "duplicate" ? { title: "Closed as the same payment", description: "Nothing more was added to the customer." } : { title: "Payment added to the customer" });
      setAsk(null);
      setAllocating(null);
      setCustomerId("");
      onApproved();
    },
    onError: (e, answer) => {
      const question = repeatQuestion(e, answer ?? undefined);
      setAsk(question);
      if (!question) toast({ title: "Couldn't add the payment", description: errorMessage(e), variant: "destructive" });
    },
  });

  const filtered = unmatched.filter((p) => {
    if (!search.trim()) return true;
    const hay = `${p.providerRef} ${p.phone} ${p.payerName} ${p.amount}`.toLowerCase();
    return hay.includes(search.trim().toLowerCase());
  });

  return (
    <>
      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Filter by receipt, phone, payer…"
        className="max-w-sm"
      />
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Time</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Payer</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Receipt</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Amount</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={5}>
                  <Skeleton className="h-9 w-full" />
                </TableCell>
              </TableRow>
            ) : filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="p-0">
                  <EmptyState
                    icon={Scale}
                    title="No unmatched payments"
                    description="Payments without a customer wait here."
                  />
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="text-xs text-muted-foreground num">{formatDate(p.createdAt)}</TableCell>
                  <TableCell>
                    <p className="text-sm">{p.payerName ?? "Unknown"}</p>
                    <p className="font-mono text-xs text-muted-foreground">{p.phone ?? "—"}</p>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{p.providerRef ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    <Money amount={p.amountReceived ?? p.amount} />
                  </TableCell>
                  <TableCell className="text-right">
                    {canApprove && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setAllocating(p);
                          setCustomerId("");
                          setCustomerQ("");
                        }}
                      >
                        Choose customer
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!allocating} onOpenChange={(o) => !o && setAllocating(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Whose payment is this?</DialogTitle>
            <DialogDescription>
              Payment <span className="font-mono">{allocating?.providerRef}</span> (
              {allocating && <Money amount={allocating.amountReceived ?? allocating.amount} />}).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="match-customer">Search customer</Label>
            <Input
              id="match-customer"
              value={customerQ}
              onChange={(e) => setCustomerQ(e.target.value)}
              placeholder="Name, phone or account…"
            />
            <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
              {(customers ?? []).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCustomerId(c.id)}
                  className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-accent/50 ${
                    customerId === c.id ? "bg-primary-soft text-primary" : ""
                  }`}
                >
                  <span>{c.fullName}</span>
                  <span className="font-mono text-xs text-muted-foreground">{c.accountNumber}</span>
                </button>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAllocating(null)}>
              Cancel
            </Button>
            <Button disabled={!customerId || allocate.isPending} onClick={() => allocate.mutate(undefined)}>
              {allocate.isPending ? "Adding…" : "Add to this customer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PossibleRepeatDialog ask={ask} pending={allocate.isPending} onAnswer={(a) => allocate.mutate(a)} onClose={() => setAsk(null)} />
    </>
  );
}

function ReversalsTable({
  rows,
  canDecide,
  onApprove,
  onReject,
  onComplete,
}: {
  rows: ReversalRequest[];
  canDecide: boolean;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onComplete: (id: string) => void;
}) {
  if (!rows.length) {
    return (
      <EmptyState
        icon={RefreshCcw}
        title="No open refund requests"
        description="Refunds your team asks for wait here until someone else approves them."
      />
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Requested</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Payment</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Amount</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Reason</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
            <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="text-xs text-muted-foreground num">{formatDate(r.createdAt)}</TableCell>
              <TableCell className="font-mono text-xs">{r.paymentId.slice(0, 8)}…</TableCell>
              <TableCell className="text-right">
                <Money amount={r.amount} />
              </TableCell>
              <TableCell className="max-w-[200px] truncate text-sm">{r.reason}</TableCell>
              <TableCell>
                <StatusBadge status={r.status === "requested" ? "pending" : r.status} />
              </TableCell>
              <TableCell className="text-right">
                {canDecide && r.status === "requested" && (
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" className="text-success" onClick={() => onApprove(r.id)}>
                      Approve
                    </Button>
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => onReject(r.id)}>
                      Reject
                    </Button>
                  </div>
                )}
                {r.status === "approved" && (
                  <Button size="sm" variant="outline" onClick={() => onComplete(r.id)}>
                    Mark complete
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
