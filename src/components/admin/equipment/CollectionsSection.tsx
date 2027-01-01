import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { TechnicianSelect, VisitWindowFields } from "@/components/admin/jobs/VisitFields";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { COLLECTION_STATUS_LABELS, EQUIPMENT_LABELS, infraApi, LEFT_REASON_LABELS, type EquipmentCollection } from "@/lib/infra-api";
import { dayText, fromLocalInput, nairobiDay, timeText, windowText } from "@/lib/visit-times";

type Action = { kind: "book" | "collected" | "lost" | "written_off" | "history"; line: EquipmentCollection } | null;
const KEY = ["equipment", "collections"];
const on = (iso: string) => dayText(nairobiDay(iso));

/** What customers who left still have of the ISP's: book a visit, then say how it ended. Nobody is charged from here. */
export function CollectionsSection() {
  const { can } = useAdminPermissions();
  const canManage = can("equipment.manage");
  const canBook = canManage && can("jobs.manage");
  const canOpenJob = can("jobs.view") || can("jobs.manage");
  const canOpenCustomer = can("customers.view");
  const [show, setShow] = useState<"waiting" | "closed">("waiting");
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<Action>(null);
  const q = useQuery({ queryKey: [...KEY, show, page], queryFn: () => infraApi.collections({ show, page }) });
  const rows = q.data?.data ?? [];
  const total = q.data?.meta.total ?? 0;
  const close = () => setAction(null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {(["waiting", "closed"] as const).map((s) => (
          <Button key={s} size="sm" variant={show === s ? "default" : "outline"} aria-pressed={show === s} onClick={() => (setShow(s), setPage(1))}>{s === "waiting" ? "Waiting" : "Finished"}</Button>
        ))}
        <p className="w-full text-sm text-muted-foreground">Your equipment at customers who left. When a customer is active again, the line closes by itself. Customers are not charged from here.</p>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Could not load the list" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState icon={PackageCheck} title={show === "waiting" ? "Nothing to collect" : "Nothing finished yet"} description={show === "waiting" ? "When a customer with your equipment leaves, it appears here." : undefined} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((l) => (
            <li key={l.id} className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words font-medium">{l.model}</p>
                  <p className="text-xs text-muted-foreground">{EQUIPMENT_LABELS[l.kind]}{l.serial ? <> · <span className="break-all font-mono">{l.serial}</span></> : " · no serial number"}</p>
                </div>
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                  {l.status === "waiting" ? (l.daysWaiting === 1 ? "1 day" : `${l.daysWaiting} days`) : COLLECTION_STATUS_LABELS[l.status]}
                </span>
              </div>
              {l.customer && (
                <div>
                  {canOpenCustomer && !l.customer.deleted ? <Link to={`/admin/customers/${l.customer.id}`} className="font-medium hover:underline">{l.customer.name}</Link> : <span className="font-medium">{l.customer.name}</span>}
                  <span className="text-muted-foreground"> · {l.customer.accountNumber}</span>
                  {l.customer.phone && <p><a href={`tel:${l.customer.phone}`} className="text-primary">{l.customer.phone}</a></p>}
                  {l.customer.address && <p className="break-words text-muted-foreground">{l.customer.address}</p>}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {LEFT_REASON_LABELS[l.leftReason]}, {on(l.leftAt)}{l.resolvedAt ? ` · finished ${on(l.resolvedAt)}` : ""}
              </p>
              {l.job && (
                <p className="text-xs">
                  {canOpenJob ? <Link to={`/admin/jobs/${l.job.id}`} className="font-medium underline">{l.job.ref}</Link> : l.job.ref}
                  {l.job.open ? ` · ${[l.job.technician ?? "nobody yet", windowText(l.job.scheduledStart, l.job.scheduledEnd) ?? "no time yet"].join(" · ")}` : " · visit closed"}
                </p>
              )}
              <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
                {l.status === "waiting" && canManage && (
                  <>
                    <Button size="sm" onClick={() => setAction({ kind: "collected", line: l })}>Collected</Button>
                    {canBook && !l.job?.open && <Button size="sm" variant="outline" onClick={() => setAction({ kind: "book", line: l })}>Book a visit</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setAction({ kind: "lost", line: l })}>Lost</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAction({ kind: "written_off", line: l })}>Write off</Button>
                  </>
                )}
                <Button size="sm" variant="ghost" onClick={() => setAction({ kind: "history", line: l })}>History</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {total > 50 && (
        <div className="flex items-center justify-between text-sm">
          <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {page} of {Math.ceil(total / 50)}</span>
          <Button size="sm" variant="outline" disabled={page * 50 >= total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      {action?.kind === "book" && <BookDialog line={action.line} onClose={close} />}
      {action?.kind === "history" && <HistoryDialog line={action.line} onClose={close} />}
      {action && action.kind !== "book" && action.kind !== "history" && <CloseDialog line={action.line} outcome={action.kind} onClose={close} />}
    </div>
  );
}

function useDone(onClose: () => void) {
  const qc = useQueryClient();
  return (text: string) => {
    void qc.invalidateQueries({ queryKey: ["equipment"] });
    void qc.invalidateQueries({ queryKey: ["admin", "jobs"] });
    toast.success(text);
    onClose();
  };
}

function BookDialog({ line, onClose }: { line: EquipmentCollection; onClose: () => void }) {
  const [assignee, setAssignee] = useState("none");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [note, setNote] = useState("");
  const done = useDone(onClose);
  const save = useMutation({
    mutationFn: () => infraApi.bookCollection(line.id, { assigneeId: assignee === "none" ? null : assignee, scheduledStart: fromLocalInput(start), scheduledEnd: fromLocalInput(end), note: note.trim() || null }),
    onSuccess: (r) => done(`${r.ref} booked`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const wrong = !!start && !!end && end <= start;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Book a visit to collect</DialogTitle>
          <DialogDescription>One visit for everything {line.customer?.name ?? "this customer"} still has of yours.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <TechnicianSelect id="collect-assignee" value={assignee} onChange={setAssignee} />
          <VisitWindowFields idPrefix="collect" start={start} end={end} onStart={setStart} onEnd={setEnd} />
          {wrong && <p role="alert" className="text-sm text-danger">The end must be after the start.</p>}
          <div className="space-y-1.5">
            <Label htmlFor="collect-note">Note for the technician</Label>
            <Textarea id="collect-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || wrong || (!start && !!end)}>Book the visit</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const CLOSE_TEXT = {
  collected: { title: "Mark as collected", text: "It goes back to your store.", button: "Mark as collected" },
  lost: { title: "Mark as lost", text: "It leaves your list to collect. Say what happened.", button: "Mark as lost" },
  written_off: { title: "Write off", text: "You stop trying to get it back. Say why.", button: "Write it off" },
};

function CloseDialog({ line, outcome, onClose }: { line: EquipmentCollection; outcome: keyof typeof CLOSE_TEXT; onClose: () => void }) {
  const [note, setNote] = useState("");
  const [condition, setCondition] = useState<"good" | "faulty">("good");
  const done = useDone(onClose);
  const t = CLOSE_TEXT[outcome];
  const save = useMutation({
    mutationFn: () => infraApi.closeCollection(line.id, { outcome, ...(outcome === "collected" ? { condition } : {}), note: note.trim() || null }),
    onSuccess: () => done(`${line.model}: ${COLLECTION_STATUS_LABELS[outcome].toLowerCase()}`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>{line.model}{line.serial ? ` (${line.serial})` : ""}. {t.text} The customer is not charged.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {outcome === "collected" && (
            <div className="flex gap-2" role="group" aria-label="Condition">
              {(["good", "faulty"] as const).map((c) => (
                <Button key={c} type="button" size="sm" variant={condition === c ? "default" : "outline"} aria-pressed={condition === c} onClick={() => setCondition(c)}>{c === "good" ? "Works" : "Faulty"}</Button>
              ))}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="close-note">{outcome === "collected" ? "Note (optional)" : "Reason"}</Label>
            <Textarea id="close-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || (outcome !== "collected" && note.trim().length < 3)}>{t.button}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const EVENT_TEXT: Record<string, string> = {
  listed: "added it to the list",
  job_booked: "booked a visit",
  collected: "collected it",
  lost: "marked it as lost",
  written_off: "wrote it off",
  came_back: "closed it: the customer is active again",
  moved: "closed it: the item was moved in the equipment list",
};

function HistoryDialog({ line, onClose }: { line: EquipmentCollection; onClose: () => void }) {
  const q = useQuery({ queryKey: [...KEY, "history", line.id], queryFn: () => infraApi.collectionHistory(line.id) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>History</DialogTitle>
          <DialogDescription>{line.model}{line.serial ? ` (${line.serial})` : ""}</DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <Skeleton className="h-24" />
        ) : q.isError ? (
          <div className="space-y-2 text-sm"><p className="text-danger">{errorMessage(q.error)}</p><Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button></div>
        ) : (
          <ol className="space-y-3 text-sm">
            {(q.data ?? []).map((e) => (
              <li key={e.id}>
                <p><span className="font-medium">{e.by ?? "NetPort"}</span> {EVENT_TEXT[e.type] ?? e.type}</p>
                {e.note && <p className="break-words text-muted-foreground">{e.note}</p>}
                <p className="text-xs text-muted-foreground">{on(e.at)}, {timeText(e.at)}</p>
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
