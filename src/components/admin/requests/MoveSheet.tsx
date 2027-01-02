import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigation } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { TechnicianSelect, VisitWindowFields } from "@/components/admin/jobs/VisitFields";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { showDay } from "@/lib/connection-requests-api";
import { formatDate } from "@/lib/format";
import { isOpenMove, moveKey, MOVES_KEY, movesApi, refundOf, type HouseMove } from "@/lib/moves-api";
import { JOB_STATUS_LABEL, SEE_JOBS } from "@/lib/operations-api";
import { feeText, MoveBadge } from "./MovesList";
import { ContactLinks } from "./RequestSheet";
import { windowProblem } from "./request-draft";

type Open = "offer" | "not_covered" | "book" | "cancel" | "pause" | null;
const at = (iso: string) => formatDate(iso, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;

/** One move beside the list: from, to, the price, and what to do next. */
export function MoveSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">{id && <Detail key={id} id={id} />}</SheetContent>
    </Sheet>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] items-baseline gap-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{children}</dd>
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const q = useQuery({ queryKey: moveKey(id), queryFn: () => movesApi.get(id), refetchInterval: 20_000 });
  const { can, canAny } = useAdminPermissions();
  const [open, setOpen] = useState<Open>(null);
  const m = q.data;
  if (!m)
    return (
      <div className="space-y-4 p-6">
        <SheetHeader>
          <SheetTitle>Move</SheetTitle>
          <SheetDescription>{q.isError ? errorMessage(q.error) : "Loading the details"}</SheetDescription>
        </SheetHeader>
        {q.isError ? <Button variant="outline" onClick={() => void q.refetch()}>Try again</Button> : <Skeleton className="h-72 rounded-xl" />}
      </div>
    );
  const pin = m.lat != null && m.lng != null ? `${m.lat},${m.lng}` : null;
  const steps: [string, string | null][] = [
    ["Customer asked to move", m.createdAt],
    [m.feeKes === 0 ? "You said it is covered and free" : "You sent the price", m.feeKes == null ? null : m.answeredAt],
    ["Customer agreed", m.feeKes ? m.acceptedAt : null],
    ["Visit booked", m.bookedAt],
    [m.status === "done" ? "Moved. The address is now the new one" : m.status === "not_covered" ? "Marked as not covered" : m.closedBy === "customer" ? "The customer cancelled" : "Cancelled", m.closedAt],
  ];
  return (
    <>
      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        <SheetHeader className="pr-8 text-left">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">{m.ref}</span>
            <MoveBadge move={m} />
          </div>
          <SheetTitle className="break-words text-xl">{m.customer.fullName}</SheetTitle>
          <SheetDescription>Moving on {showDay(m.moveDate)}</SheetDescription>
          <div className="text-sm"><ContactLinks phone={m.phone} name={m.customer.fullName} /></div>
        </SheetHeader>

        <dl className="divide-y divide-border border-y border-border">
          <Row label="From">{[m.from.address, m.from.area].filter(Boolean).join(", ") || "No address saved"}</Row>
          <Row label="To"><span className="font-medium">{[m.address, m.area].filter(Boolean).join(", ")}</span></Row>
          {pin ? (
            <Row label="New location">
              <a href={`https://www.google.com/maps/dir/?api=1&destination=${pin}`} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                <Navigation className="h-4 w-4" aria-hidden /> Open on the map
              </a>
            </Row>
          ) : (
            <Row label="New location">{m.hasPin ? 'Sent. Only staff with "See home locations" can open it.' : "No pin sent"}</Row>
          )}
          {m.notes && <Row label="They wrote"><span className="whitespace-pre-wrap">{m.notes}</span></Row>}
          <Row label="Customer">
            {can("customers.view") || can("customers.search") ? <Link to={`/admin/customers/${m.customer.id}`} className="font-medium text-primary hover:underline">Open customer <span className="font-mono text-xs">{m.customer.accountNumber}</span></Link> : m.customer.accountNumber}
          </Row>
          <Row label="Package">
            {m.plan ?? "None"}
            {m.pausedUntil && <span className="block text-xs text-muted-foreground">Paused for the move until {at(m.pausedUntil)}, or until the move ends</span>}
          </Row>
          <Row label="Moving fee">{feeText(m)}{m.offerNote && <span className="block text-xs text-muted-foreground">{m.offerNote}</span>}</Row>
          {m.refundedKes > 0 && <Row label="Given back">{kes(m.refundedKes)} to their account</Row>}
          {m.jobId && (
            <Row label="Visit">
              {canAny(SEE_JOBS) ? <Link to={`/admin/jobs/${m.jobId}`} className="font-medium text-primary hover:underline">Open job <span className="font-mono text-xs">{m.jobRef}</span></Link> : m.jobRef}
              <span className="block text-xs text-muted-foreground">{[m.jobStatus && m.jobStatus !== "open" && JOB_STATUS_LABEL[m.jobStatus], m.visitStart ? at(m.visitStart) : "No time set", m.technicianName ?? "No technician yet"].filter(Boolean).join(" · ")}</span>
            </Row>
          )}
          {m.closeReason && <Row label="Reason">{m.closeReason}</Row>}
        </dl>

        <section aria-label="What happened" className="space-y-2">
          <h3 className="text-sm font-semibold">What happened</h3>
          <ol className="space-y-2 border-l border-border pl-4 text-sm">
            {steps.filter(([, t]) => t).map(([label, t]) => (
              <li key={label}>{label}<time dateTime={t!} className="num block text-xs text-muted-foreground">{at(t!)}</time></li>
            ))}
          </ol>
        </section>
      </div>
      <Actions m={m} onOpen={setOpen} />
      {open === "offer" && <OfferDialog move={m} onClose={() => setOpen(null)} />}
      {open === "book" && <BookDialog move={m} onClose={() => setOpen(null)} />}
      {open === "pause" && <PauseDialog move={m} onClose={() => setOpen(null)} />}
      {(open === "cancel" || open === "not_covered") && <CloseDialog move={m} kind={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Actions({ m, onOpen }: { m: HouseMove; onOpen: (o: Open) => void }) {
  const { can } = useAdminPermissions();
  if (!isOpenMove(m)) return null;
  if (!can("requests.manage")) return <p className="border-t border-border p-4 text-sm text-muted-foreground">Your role can see moves but not change them.</p>;
  const plan = can("jobs.manage");
  const undecided = m.status === "new" || m.status === "offered";
  return (
    <div className="space-y-2 border-t border-border p-4">
      <div className="flex flex-wrap gap-2">
        {undecided && <Button variant={m.status === "new" ? "default" : "outline"} onClick={() => onOpen("offer")}>{m.status === "new" ? "We cover it" : "Change the price"}</Button>}
        {undecided && <Button variant="outline" onClick={() => onOpen("not_covered")}>Not covered</Button>}
        {m.status === "accepted" && <Button onClick={() => onOpen("book")} disabled={!plan}>Book visit</Button>}
        {(m.status === "accepted" || m.status === "booked") && m.planStatus === "active" && can("customers.suspend") && <Button variant="outline" onClick={() => onOpen("pause")}>Pause the plan</Button>}
        {m.canCancel && <Button variant="ghost" className="text-danger" onClick={() => onOpen("cancel")}>Cancel move</Button>}
      </div>
      {m.status === "offered" && <p className="text-xs text-muted-foreground">Waiting for the customer to agree in the app. You can book the visit after that.</p>}
      {m.status === "accepted" && !plan && <p className="text-xs text-muted-foreground">Booking also needs the permission "Plan field jobs".</p>}
      {!m.canCancel && <p className="text-xs text-muted-foreground">The technician has started. To stop the move, cancel the job first.</p>}
    </div>
  );
}

function useAct(done: string, onClose: () => void) {
  const qc = useQueryClient();
  return (m: HouseMove) => {
    qc.setQueryData(moveKey(m.id), m);
    void qc.invalidateQueries({ queryKey: MOVES_KEY });
    toast.success(done);
    onClose();
  };
}

function Form({ title, text, error, busy, ready, submit, danger, onSubmit, onClose, children }: { title: string; text: string; error: unknown; busy: boolean; ready: boolean; submit: string; danger?: boolean; onSubmit: () => void; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{text}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) onSubmit();
          }}
        >
          {children}
          {!!error && <Alert variant="destructive"><AlertDescription>{errorMessage(error)}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Go back</Button>
            <Button type="submit" variant={danger ? "destructive" : "default"} disabled={!ready || busy}>{busy ? "Saving…" : submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OfferDialog({ move, onClose }: { move: HouseMove; onClose: () => void }) {
  const [fee, setFee] = useState(move.feeKes == null ? "" : String(move.feeKes));
  const [note, setNote] = useState(move.offerNote ?? "");
  const n = Number(fee);
  const ok = /^\d+$/.test(fee.trim()) && n <= 100_000;
  const saved = useAct(ok && n === 0 ? "Covered and free. You can book the visit" : "Price sent to the customer", onClose);
  const send = useMutation({ mutationFn: () => movesApi.offer(move.id, n, note.trim() || null), onSuccess: saved });
  return (
    <Form title={`You cover ${move.area}`} text="Set what the move costs. With a fee, nothing is booked until the customer agrees in the app." error={send.error} busy={send.isPending} ready={ok} submit={ok && n === 0 ? "Move them for free" : "Send the price"} onSubmit={() => send.mutate()} onClose={onClose}>
      <div className="space-y-1.5">
        <Label htmlFor="move-fee">Moving fee (KES)</Label>
        <Input id="move-fee" inputMode="numeric" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0" aria-describedby="move-fee-hint" />
        <p id="move-fee-hint" className="text-xs text-muted-foreground">{fee && !ok ? "Enter a whole number from 0 to 100,000." : "Write 0 if it is free. Their package price does not change."}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="move-note">Note to the customer (optional)</Label>
        <Textarea id="move-note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Includes 50 m of new cable" />
      </div>
    </Form>
  );
}

function CloseDialog({ move, kind, onClose }: { move: HouseMove; kind: "cancel" | "not_covered"; onClose: () => void }) {
  const cancelling = kind === "cancel";
  const [text, setText] = useState("");
  const [theirs, setTheirs] = useState(false);
  const saved = useAct(cancelling ? "Move cancelled" : "Marked as not covered", onClose);
  const go = useMutation({ mutationFn: () => (cancelling ? movesApi.cancel(move.id, text.trim(), theirs) : movesApi.notCovered(move.id, text.trim() || undefined)), onSuccess: saved });
  const fee = move.feeKes ?? 0;
  const back = move.feePaid ? refundOf(fee, theirs ? move.refundPercent : 100) : 0;
  return (
    <Form
      title={cancelling ? `Cancel ${move.ref}?` : `You don't cover ${move.area}?`}
      text={cancelling ? "The booked visit is cancelled too. Their internet at the current home stays as it is." : "The customer is told. Their internet at the current home stays as it is."}
      error={go.error}
      busy={go.isPending}
      ready={!cancelling || text.trim().length >= 3}
      submit={cancelling ? "Cancel move" : "Mark as not covered"}
      danger={cancelling}
      onSubmit={() => go.mutate()}
      onClose={onClose}
    >
      <div className="space-y-1.5">
        <Label htmlFor="move-why">{cancelling ? "Reason" : "Note to the customer (optional)"}</Label>
        <Textarea id="move-why" rows={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {cancelling && (
        <label className="flex items-start gap-3 text-sm">
          <Checkbox checked={theirs} onCheckedChange={(v) => setTheirs(v === true)} className="mt-0.5" />
          <span>The customer asked to cancel</span>
        </label>
      )}
      {cancelling && move.feePaid && (
        <p className="text-sm" aria-live="polite">{back ? <><strong>{kes(back)}</strong> of the {kes(fee)} fee goes back to their account.</> : `Your rule keeps the ${kes(fee)} fee.`}</p>
      )}
    </Form>
  );
}

const toIso = (local: string) => (local ? new Date(local).toISOString() : null);

function BookDialog({ move, onClose }: { move: HouseMove; onClose: () => void }) {
  const [assignee, setAssignee] = useState("none");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [notes, setNotes] = useState("");
  const problem = windowProblem(start, end);
  const saved = useAct("Visit booked", onClose);
  const book = useMutation({ mutationFn: () => movesApi.book(move.id, { assigneeId: assignee === "none" ? null : assignee, scheduledStart: toIso(start), scheduledEnd: toIso(end), notes: notes.trim() || null }), onSuccess: saved });
  return (
    <Form title={`Book the move for ${move.customer.fullName}`} text={`This makes a relocation job. They move on ${showDay(move.moveDate)}. The address changes when the job is finished.`} error={book.error} busy={book.isPending} ready={!problem} submit="Book visit" onSubmit={() => book.mutate()} onClose={onClose}>
      {!!move.feeKes && !move.feePaid && <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">The {kes(move.feeKes)} fee is not paid yet. You can still book.</p>}
      <div className="space-y-1.5">
        <VisitWindowFields idPrefix="move-book" start={start} end={end} onStart={setStart} onEnd={setEnd} />
        {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
      </div>
      <TechnicianSelect id="move-tech" value={assignee} onChange={setAssignee} />
      <div className="space-y-1.5">
        <Label htmlFor="move-book-notes">Notes for the technician (optional)</Label>
        <Textarea id="move-book-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Form>
  );
}

function PauseDialog({ move, onClose }: { move: HouseMove; onClose: () => void }) {
  const [days, setDays] = useState("3");
  const ok = /^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 90;
  const saved = useAct("Plan paused", onClose);
  const pause = useMutation({ mutationFn: () => movesApi.pause(move.id, Number(days)), onSuccess: saved });
  return (
    <Form title="Pause the plan for the move?" text="Use this when the line is down for some days. Their internet stops now and the unused days are kept. It starts again when the job is finished, or after this many days." error={pause.error} busy={pause.isPending} ready={ok} submit="Pause now" onSubmit={() => pause.mutate()} onClose={onClose}>
      <div className="space-y-1.5">
        <Label htmlFor="move-pause-days">For at most how many days (1 to 90)</Label>
        <Input id="move-pause-days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} className="w-24" aria-invalid={!ok} />
      </div>
    </Form>
  );
}
