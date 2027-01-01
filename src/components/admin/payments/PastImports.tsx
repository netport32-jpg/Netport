import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileSpreadsheet } from "lucide-react";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatCurrency, formatDate } from "@/lib/format";
import { statementsApi, type StatementImport, type StatementImportDetail } from "@/lib/statements-api";
import { StatementDifferencesView } from "./StatementDifferencesView";
import { Totals } from "./StatementImportDialog";
import { outcomeOf } from "./statement-words";

const when = (d: string) => formatDate(d, { dateStyle: "medium", timeStyle: "short" });
const title = (i: StatementImport) => i.fileName ?? "Pasted statement";

function ImportBadge({ i }: { i: StatementImport }) {
  if (i.undo?.status === "done") return <StatusBadge status="undone" tone="neutral" label="Undone" />;
  if (i.undo) return <StatusBadge status="undo" tone="warning" label={i.undo.status === "requested" ? "Undo waiting" : "Undo not finished"} />;
  if (i.status === "completed") return <StatusBadge status="done" tone="success" label="Imported" />;
  return <StatusBadge status={i.status} tone="warning" label={i.status === "running" ? "Importing" : "Stopped early"} />;
}

/** Statements imported so far, newest first. `openId` shows one of them. */
export function PastImports({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ["admin", "statements", "list", page],
    queryFn: () => statementsApi.page({ page, limit: 20 }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.data.some((i) => i.status === "running") ? 4000 : false),
  });
  const rows = list.data?.data ?? [];

  return (
    <section aria-label="Past imports" className="space-y-3">
      {list.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : list.error ? (
        <div className="space-y-2 py-6 text-center text-sm">
          <p className="text-danger">{errorMessage(list.error)}</p>
          <Button size="sm" variant="outline" onClick={() => void list.refetch()}>Try again</Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState icon={FileSpreadsheet} title="No statements yet" description="Import your M-Pesa or bank statement to find payments that are missing in NetPort." />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {rows.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => onOpen(i.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="truncate text-sm font-medium">{title(i)}</p>
                  <p className="text-xs text-muted-foreground">
                    {when(i.createdAt)} · {i.importedBy ?? "Former staff"}
                    {i.periodFrom && i.periodTo ? ` · covers ${formatDate(i.periodFrom)} to ${formatDate(i.periodTo)}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {i.totals.credited.count + i.totals.claim.count} added ({formatCurrency(i.totals.credited.amount + i.totals.claim.amount)}) · {i.totals.recorded.count} already in NetPort
                    {i.totals.unmatched.count ? ` · ${i.totals.unmatched.count} without a customer` : ""}
                  </p>
                </div>
                <ImportBadge i={i} />
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || list.data?.meta.hasMore) && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <Button size="sm" variant="outline" disabled={!list.data?.meta.hasMore} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
      <ImportDetails id={openId} onClose={() => onOpen(null)} />
    </section>
  );
}

function ImportDetails({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["admin", "statements", "one", id],
    queryFn: () => statementsApi.get(id!),
    enabled: !!id,
    refetchInterval: (s) => (s.state.data?.status === "running" || s.state.data?.undo?.status === "running" ? 3000 : false),
  });
  const i = q.data;
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] w-[calc(100vw-1rem)] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-all pr-6">{i ? title(i) : "Statement"}</DialogTitle>
          <DialogDescription>
            {i ? `${i.provider === "mpesa" ? "M-Pesa" : "Bank"}${i.account ? ` · ${i.account}` : ""} · imported ${when(i.createdAt)} by ${i.importedBy ?? "former staff"}` : "What this statement did."}
          </DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : !i ? (
          <p className="text-sm text-danger">{errorMessage(q.error)}</p>
        ) : (
          <Tabs defaultValue="summary" key={i.id}>
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="summary">Summary</TabsTrigger>
              <TabsTrigger value="lines">Lines</TabsTrigger>
              <TabsTrigger value="differences">Differences</TabsTrigger>
            </TabsList>
            <TabsContent value="summary" className="space-y-4">
              {i.status === "stopped" && <p className="text-sm text-warning">This import stopped before the end. Import the same file again to finish it: nothing is added twice.</p>}
              <Totals totals={i.totals} mode="did" />
              {i.ignored > 0 && <p className="text-xs text-muted-foreground">{i.ignored} other lines were left out: money out, fees or failed.</p>}
              <Undo i={i} />
            </TabsContent>
            <TabsContent value="lines"><Lines id={i.id} undone={!!i.undo} /></TabsContent>
            <TabsContent value="differences"><StatementDifferencesView id={i.id} /></TabsContent>
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}

const UNDO_WORDS = { reversed: "Taken back", withdrawn: "Removed", kept: "Kept" } as const;

function Lines({ id, undone }: { id: string; undone: boolean }) {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["admin", "statements", "lines", id, undone, page], queryFn: () => statementsApi.lines(id, { page, limit: 50 }), placeholderData: keepPreviousData });
  if (q.isLoading) return <Skeleton className="h-40 w-full" />;
  if (q.error) return <p className="text-sm text-danger">{errorMessage(q.error)}</p>;
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-border rounded-lg border border-border">
        {q.data!.data.map((l) => (
          <li key={l.line} className="space-y-1 px-3 py-2 text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate">{l.customer ? `${l.customer.name} · ${l.customer.accountNumber}` : `Line ${l.line}`}</span>
              {l.amount !== null && <Money amount={l.amount} decimals={!Number.isInteger(l.amount)} className="shrink-0 font-semibold" />}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
              <span><span className="font-mono">{l.code ?? "No code"}</span>{l.paidAt ? ` · ${when(l.paidAt)}` : ""}</span>
              <StatusBadge status={l.outcome} tone={l.undoResult ? "neutral" : outcomeOf(l.outcome).tone} label={l.undoResult ? UNDO_WORDS[l.undoResult] : outcomeOf(l.outcome).did} />
            </div>
            {(l.undoMessage ?? l.message) && <p className="text-xs text-muted-foreground">{l.undoMessage ?? l.message}</p>}
          </li>
        ))}
      </ul>
      {(page > 1 || q.data!.meta.hasMore) && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Back</Button>
          <Button size="sm" variant="outline" disabled={!q.data!.meta.hasMore} onClick={() => setPage(page + 1)}>More</Button>
        </div>
      )}
    </div>
  );
}

/** One person asks, another approves, as for a refund. */
function Undo({ i }: { i: StatementImportDetail }) {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const act = useMutation({
    mutationFn: (v: "request" | "approve" | "reject") => (v === "request" ? statementsApi.requestUndo(i.id, reason.trim()) : v === "approve" ? statementsApi.approveUndo(i.id) : statementsApi.rejectUndo(i.id)),
    onSuccess: (r, v) => {
      qc.setQueryData(["admin", "statements", "one", i.id], r);
      setAsking(false);
      setReason("");
      toast({ title: v === "request" ? "Undo requested" : v === "reject" ? "Undo refused" : r.undo?.status === "done" ? "Import undone" : "Undo started" });
    },
    onError: (e) => toast({ title: "Nothing was changed", description: errorMessage(e), variant: "destructive" }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "statements"] });
      void qc.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
  });
  const canDecide = can("payments.refund") && can("payments.approve");

  if (i.undo?.status === "done") {
    return (
      <p className="rounded-lg border border-border bg-surface-sunken p-3 text-sm" role="status">
        Undone{i.undo.undoneAt ? ` on ${when(i.undo.undoneAt)}` : ""}: {i.undo.reversed} taken back from customers, {i.undo.withdrawn} removed
        {i.undo.kept ? `, ${i.undo.kept} kept. Look under Lines for the reason.` : "."}
      </p>
    );
  }
  if (i.undo) {
    return (
      <div className="space-y-3 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
        <p className="text-warning">
          {i.undo.status === "running" ? "The undo has not finished." : `${i.undo.requestedBy ?? "Someone"} asked to undo this import: "${i.undo.reason}"`}
        </p>
        {canDecide ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={act.isPending} onClick={() => act.mutate("approve")}>{act.isPending ? "Working…" : i.undo.status === "running" ? "Finish the undo" : "Approve the undo"}</Button>
            {i.undo.status === "requested" && <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("reject")}>Refuse</Button>}
          </div>
        ) : (
          <p className="text-muted-foreground">Someone who may approve refunds has to decide.</p>
        )}
      </div>
    );
  }
  if (!can("payments.refund") || i.status === "running" || !i.undoable) return null;
  if (!asking) return <Button variant="outline" size="sm" onClick={() => setAsking(true)}>Undo this import</Button>;
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <p className="text-sm">
        This takes back the money this import added to customers and removes the payments still without a customer. Payments that were in NetPort before stay. Internet time already given stays too, so a customer may end up owing money. A second person approves it; if you are the only one, you can.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="undo-reason">Why?</Label>
        <Textarea id="undo-reason" rows={2} maxLength={250} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Wrong file, wrong Paybill…" />
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" disabled={reason.trim().length < 3 || act.isPending} onClick={() => act.mutate("request")}>{act.isPending ? "Sending…" : "Ask to undo"}</Button>
        <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
      </div>
    </div>
  );
}

/** Undo requests waiting for a second person, shown with the refunds. */
export function UndoRequests({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useQuery({ queryKey: ["admin", "statements", "list", "undo"], queryFn: () => statementsApi.page({ undo: "requested", limit: 20 }) });
  if (!q.data?.data.length) return null;
  return (
    <ul className="space-y-2" aria-label="Statement imports to undo">
      {q.data.data.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning-soft p-3 text-sm">
          <span className="min-w-0 text-warning">{i.undo?.requestedBy ?? "Someone"} asked to undo the import of {title(i)}.</span>
          <Button size="sm" variant="outline" onClick={() => onOpen(i.id)}>Look at it</Button>
        </li>
      ))}
    </ul>
  );
}
