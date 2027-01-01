import { useEffect, useRef, useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSearch, FileSpreadsheet, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { formatCurrency, formatDate } from "@/lib/format";
import { checkStatementSize, readStatement } from "@/lib/spreadsheet";
import { statementsApi, type StatementImportDetail, type StatementPreview, type StatementProvider } from "@/lib/statements-api";
import { cn } from "@/lib/utils";
import { OUTCOMES, outcomeOf } from "./statement-words";

const when = (d: string | null) => (d ? formatDate(d, { dateStyle: "medium", timeStyle: "short" }) : "No date");
const period = (from: string | null, to: string | null) => (from && to ? `${formatDate(from)} to ${formatDate(to)}` : null);

/** Choose a statement, see what it would do, then import it. The server works everything out again at the end. */
export function StatementImportDialog({ open, onOpenChange, onShowDetails }: { open: boolean; onOpenChange: (o: boolean) => void; onShowDetails: (id: string) => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [provider, setProvider] = useState<StatementProvider>("mpesa");
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<{ csv: string; name?: string } | null>(null);
  const [requestKey, setRequestKey] = useState<string>();
  const [seen, setSeen] = useState<StatementPreview | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);

  const preview = useMutation({
    mutationFn: async (v: { from: File | string; accountId?: string }) => {
      if (typeof v.from === "string") checkStatementSize(v.from);
      const next = typeof v.from === "string" ? { csv: v.from, name: file?.csv === v.from ? file.name : undefined } : { csv: await readStatement(v.from), name: v.from.name };
      return { next, result: await statementsApi.preview({ csv: next.csv, provider, accountId: v.accountId }) };
    },
    onSuccess: ({ next, result }) => {
      setFile(next);
      setSeen(result);
      setRequestKey(crypto.randomUUID?.());
    },
  });

  const start = useMutation({
    mutationFn: () => statementsApi.import({ csv: file!.csv, provider, fileName: file!.name, accountId: seen?.accountId ?? undefined, requestKey }),
    onSuccess: (r) => {
      qc.setQueryData(["admin", "statements", "one", r.id], r);
      setDoneId(r.id);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      void qc.invalidateQueries({ queryKey: ["admin", "statements", "list"] });
    },
  });

  const result = useQuery({
    queryKey: ["admin", "statements", "one", doneId],
    queryFn: () => statementsApi.get(doneId!),
    enabled: !!doneId,
    staleTime: 1000,
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : false),
  });
  const finished = result.data && result.data.status !== "running";
  useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: ["admin", "payments"] });
  }, [finished, qc]);

  const reset = () => {
    setFile(null);
    setSeen(null);
    setDoneId(null);
    setPasted("");
    preview.reset();
    start.reset();
  };
  const close = (o: boolean) => {
    if (!o && start.isPending) return;
    onOpenChange(o);
    if (!o) reset();
  };
  const take = (f: File | undefined) => f && !preview.isPending && preview.mutate({ from: f });
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    take(e.dataTransfer.files[0]);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92dvh] w-[calc(100vw-1rem)] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSearch className="h-5 w-5" aria-hidden /> Import statement
          </DialogTitle>
          <DialogDescription>
            {doneId ? "Here is what this statement did." : seen ? "Nothing has changed yet. Check this, then import." : "Choose the statement you downloaded from the M-Pesa portal or your bank. You see what it will do before anything changes."}
          </DialogDescription>
        </DialogHeader>

        {doneId ? (
          result.data ? <Result r={result.data} onDetails={() => { close(false); onShowDetails(doneId); }} onDone={() => close(false)} /> : <p className="text-sm text-danger">{errorMessage(result.error)}</p>
        ) : seen ? (
          <div className="space-y-4">
            {seen.importedBefore && !seen.importedBefore.undone && (
              <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
                {seen.importedBefore.by ?? "Someone"} already imported this file on {when(seen.importedBefore.at)}. Importing it again is safe: payments that are in NetPort are not added twice.
              </p>
            )}
            <div className="text-sm">
              <p className="break-all font-medium">{file?.name ?? "Pasted statement"}</p>
              <p className="text-muted-foreground">
                {[period(seen.periodFrom, seen.periodTo), `${seen.payments} payment${seen.payments === 1 ? "" : "s"}`, seen.ignored ? `${seen.ignored} other line${seen.ignored === 1 ? "" : "s"} left out (money out, fees, failed)` : null].filter(Boolean).join(" · ")}
              </p>
            </div>
            {seen.accounts.length > 1 && (
              <div className="space-y-1.5">
                <Label htmlFor="stmt-account">Which Paybill or Till is this for?</Label>
                <Select value={seen.accountId ?? ""} onValueChange={(accountId) => preview.mutate({ from: file!.csv, accountId })} disabled={preview.isPending}>
                  <SelectTrigger id="stmt-account"><SelectValue placeholder="Choose, so that payments can be compared" /></SelectTrigger>
                  <SelectContent>{seen.accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <Totals totals={seen.totals} mode="will" />
            <ErrorLines errors={seen.errors} />
            {seen.lines.length > 0 && (
              <details className="rounded-lg border border-border" open={seen.lines.length <= 10}>
                <summary className="cursor-pointer px-3 py-2 text-sm font-medium">See every line</summary>
                <ul className="max-h-72 divide-y divide-border overflow-y-auto border-t border-border" tabIndex={0} aria-label="Lines in this statement">
                  {seen.lines.map((l) => (
                    <li key={l.line} className="space-y-1 px-3 py-2 text-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate">{l.customer ? `${l.customer.name} · ${l.customer.accountNumber}` : l.payer ?? "Unknown payer"}</span>
                        <Money amount={l.amount} decimals={!Number.isInteger(l.amount)} className="shrink-0 font-semibold" />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span><span className="font-mono">{l.code}</span> · {when(l.paidAt)}{l.accountRef ? ` · account ${l.accountRef}` : ""}</span>
                        <StatusBadge status={l.outcome} tone={outcomeOf(l.outcome).tone} label={outcomeOf(l.outcome).will} />
                      </div>
                    </li>
                  ))}
                </ul>
                {seen.linesLeftOut > 0 && <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">And {seen.linesLeftOut} more. Every line is listed after the import.</p>}
              </details>
            )}
            {(preview.error ?? start.error) && <p role="alert" className="text-sm text-danger">{errorMessage(preview.error ?? start.error)}</p>}
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={reset} disabled={start.isPending}>Choose another file</Button>
              <Button onClick={() => start.mutate()} disabled={start.isPending || preview.isPending || !seen.payments}>
                {start.isPending ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden /> Importing…</> : `Import ${seen.payments} payment${seen.payments === 1 ? "" : "s"}`}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="stmt-kind">Where is it from?</Label>
              <Select value={provider} onValueChange={(v) => setProvider(v as StatementProvider)}>
                <SelectTrigger id="stmt-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="mpesa">M-Pesa (Paybill or Till)</SelectItem>
                  <SelectItem value="bank">Bank</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {pasting ? (
              <div className="space-y-1.5">
                <Label htmlFor="stmt-text">Paste the statement, with its heading row</Label>
                <Textarea id="stmt-text" rows={8} className="font-mono text-xs" placeholder="Receipt No.,Completion Time,Details,Paid In,…" value={pasted} onChange={(e) => setPasted(e.target.value)} />
                <Button className="w-full" disabled={!pasted.trim() || preview.isPending} onClick={() => preview.mutate({ from: pasted })}>
                  {preview.isPending ? "Reading…" : "Check it"}
                </Button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => input.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={drop}
                disabled={preview.isPending}
                className={cn("flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed border-border bg-surface-sunken px-4 py-8 text-center text-sm transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", dragging && "border-primary bg-primary-soft")}
              >
                {preview.isPending ? <Loader2 className="h-7 w-7 animate-spin text-muted-foreground" aria-hidden /> : <Upload className="h-7 w-7 text-muted-foreground" aria-hidden />}
                <span className="font-medium">{preview.isPending ? "Reading your statement…" : "Choose a file, or drop it here"}</span>
                <span className="text-xs text-muted-foreground">CSV or Excel (.xlsx), up to 5 MB</span>
              </button>
            )}
            <input
              ref={input}
              type="file"
              accept=".csv,.txt,.tsv,.xlsx,.xls,.pdf,text/csv"
              className="sr-only"
              tabIndex={-1}
              aria-label="Statement file"
              onChange={(e) => {
                take(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            {preview.error && <p role="alert" className="text-sm text-danger">{errorMessage(preview.error)}</p>}
            <Button variant="link" className="h-auto p-0" onClick={() => { setPasting(!pasting); preview.reset(); }}>
              {pasting ? "Upload a file instead" : "Paste it instead"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Totals({ totals, mode }: { totals: StatementPreview["totals"]; mode: "will" | "did" }) {
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {OUTCOMES.filter((o) => totals[o.key].count > 0).map((o) => (
        <li key={o.key} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
          <div className="min-w-0">
            <p className="font-medium">{o[mode]}</p>
            <p className="text-xs text-muted-foreground">{o.hint}</p>
          </div>
          <p className="shrink-0 text-right">
            <span className="num font-semibold">{totals[o.key].count}</span>
            {o.key !== "error" && <span className="block text-xs text-muted-foreground">{formatCurrency(totals[o.key].amount)}</span>}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function ErrorLines({ errors }: { errors: { line: number; message: string }[] }) {
  if (!errors.length) return null;
  return (
    <ul className="max-h-40 overflow-y-auto rounded-lg border border-border bg-surface-sunken p-3 text-xs text-muted-foreground" tabIndex={0} aria-label="Lines that cannot be read">
      {errors.map((e) => <li key={e.line}>Line {e.line}: {e.message}</li>)}
    </ul>
  );
}

function Result({ r, onDetails, onDone }: { r: StatementImportDetail; onDetails: () => void; onDone: () => void }) {
  const done = Object.values(r.totals).reduce((n, t) => n + t.count, 0);
  if (r.status === "running") {
    return (
      <div className="space-y-3" role="status">
        <p className="text-sm">Importing: {done} of {r.payments} lines. You can close this window, the import goes on by itself.</p>
        <Progress value={r.payments ? (done / r.payments) * 100 : 0} aria-label="Import progress" />
        <DialogFooter><Button variant="outline" onClick={onDone}>Close</Button></DialogFooter>
      </div>
    );
  }
  return (
    <div className="space-y-4" role="status">
      <p className="flex items-center gap-2 text-sm font-medium">
        <FileSpreadsheet className="h-4 w-4" aria-hidden />
        {r.status === "completed" ? "Statement imported." : "The import stopped before the end. Import the same file again to finish it: nothing is added twice."}
      </p>
      <Totals totals={r.totals} mode="did" />
      <ErrorLines errors={r.errors} />
      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={onDetails}>See differences</Button>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </div>
  );
}
