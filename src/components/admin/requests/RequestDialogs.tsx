import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { TechnicianSelect, VisitWindowFields } from "@/components/admin/jobs/VisitFields";
import { errorMessage, isApiError, newIdempotencyKey } from "@/lib/api";
import {
  REQUESTS_KEY,
  connectionRequestsApi,
  requestChanges,
  showDay,
  showPhone,
  type ConnectionRequest,
  type PromptResult,
} from "@/lib/connection-requests-api";
import { PackageSelect, RequestFields } from "./RequestFields";
import { draftOf, draftProblem, emptyDraft, inputOf, useRequestSaved, windowProblem } from "./request-draft";

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{errorMessage(error)}</AlertDescription>
    </Alert>
  );
}

/** Walk-ins and calls: the same queue as the website form. Mount it only while open. */
export function AddRequestDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (r: ConnectionRequest) => void }) {
  const saved = useRequestSaved();
  const [draft, setDraft] = useState(emptyDraft);
  const [tried, setTried] = useState(false);
  const key = useRef(newIdempotencyKey());
  const create = useMutation({
    mutationFn: () => connectionRequestsApi.create(inputOf(draft), key.current),
    onSuccess: (r) => {
      saved(r);
      toast.success(`${r.ref} added`);
      onAdded(r);
    },
    // An answer from the server ends this attempt; no answer means the same attempt may be sent again.
    onError: (e) => {
      if (isApiError(e) && e.status > 0 && e.status < 500) key.current = newIdempotencyKey();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add request</DialogTitle>
          <DialogDescription>For someone who called or walked in. They join the same queue as people from your website and invites.</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (!draftProblem(draft) && !create.isPending) create.mutate();
          }}
        >
          <RequestFields draft={draft} onChange={setDraft} showErrors={tried} />
          <Problem error={create.error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? "Adding…" : "Add request"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditRequestDialog({ request, onClose }: { request: ConnectionRequest; onClose: () => void }) {
  const saved = useRequestSaved();
  const [draft, setDraft] = useState(() => draftOf(request));
  const [tried, setTried] = useState(false);
  const changes = requestChanges(request, inputOf(draft));
  const save = useMutation({
    mutationFn: () => connectionRequestsApi.update(request.id, changes),
    onSuccess: (r) => {
      saved(r);
      toast.success(`${r.ref} updated`);
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit {request.ref}</DialogTitle>
          <DialogDescription>You can change this until a visit is booked.</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (!draftProblem(draft) && !save.isPending) save.mutate();
          }}
        >
          <RequestFields draft={draft} onChange={setDraft} showErrors={tried} current={request.plan} />
          <Problem error={save.error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || Object.keys(changes).length === 0}>{save.isPending ? "Saving…" : "Save changes"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const toIso = (local: string) => (local ? new Date(local).toISOString() : null);

/** One press makes the customer, the first invoice and the install job. */
export function BookVisitDialog({ request, onClose }: { request: ConnectionRequest; onClose: () => void }) {
  const saved = useRequestSaved();
  const [planId, setPlanId] = useState(request.plan?.id ?? "");
  const [assignee, setAssignee] = useState("none");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [notes, setNotes] = useState("");
  const problem = windowProblem(start, end);
  const book = useMutation({
    mutationFn: () =>
      connectionRequestsApi.book(request.id, {
        planId,
        assigneeId: assignee === "none" ? null : assignee,
        scheduledStart: toIso(start),
        scheduledEnd: toIso(end),
        notes: notes.trim() || null,
      }),
    onSuccess: (r) => {
      saved(r);
      toast.success(`Visit booked for ${r.fullName}${r.jobRef ? ` (${r.jobRef})` : ""}`);
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Book a visit for {request.fullName}</DialogTitle>
          <DialogDescription>
            {request.customerId ? "This makes a new installation job for the customer." : "This makes the customer, the first invoice and the installation job."}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (planId && !problem && !book.isPending) book.mutate();
          }}
        >
          <PackageSelect id="book-plan" value={planId} onChange={setPlanId} current={request.plan} />
          {request.preferredDate && <p className="text-sm text-muted-foreground">They asked for {showDay(request.preferredDate)}.</p>}
          <div className="space-y-1.5">
            <VisitWindowFields idPrefix="book" start={start} end={end} onStart={setStart} onEnd={setEnd} />
            {problem ? <p role="alert" className="text-sm text-danger">{problem}</p> : !start && <p className="text-xs text-muted-foreground">Leave the time empty to plan it later in Field jobs.</p>}
          </div>
          <TechnicianSelect id="book-tech" value={assignee} onChange={setAssignee} />
          <div className="space-y-1.5">
            <Label htmlFor="book-notes">Notes for the technician (optional)</Label>
            <Textarea id="book-notes" rows={3} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <Problem error={book.error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!planId || !!problem || book.isPending}>{book.isPending ? "Booking…" : "Book visit"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Cancel (needs a reason) and "no coverage" (a note is optional). */
export function CloseRequestDialog({ request, kind, onClose }: { request: ConnectionRequest; kind: "cancel" | "no_coverage"; onClose: () => void }) {
  const saved = useRequestSaved();
  const [text, setText] = useState("");
  const cancelling = kind === "cancel";
  const close = useMutation({
    mutationFn: () => (cancelling ? connectionRequestsApi.cancel(request.id, text.trim()) : connectionRequestsApi.noCoverage(request.id, text.trim() || undefined)),
    onSuccess: (r) => {
      saved(r);
      toast.success(cancelling ? `${r.ref} cancelled` : `${r.ref} marked as no coverage`);
      onClose();
    },
  });
  const ready = !cancelling || text.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{cancelling ? `Cancel ${request.ref}?` : `No coverage for ${request.fullName}?`}</DialogTitle>
          <DialogDescription>
            {cancelling
              ? request.status === "booked"
                ? "The booked installation job is cancelled too. You can reopen the request later."
                : "It leaves the queue. You can reopen it later."
              : "It leaves the queue and counts under Areas without coverage. Reopen it when you reach the area."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !close.isPending) close.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="close-text">{cancelling ? "Reason" : "Note (optional)"}</Label>
            <Textarea id="close-text" rows={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} placeholder={cancelling ? "They chose another provider" : "Nearest pole is 400 m away"} />
          </div>
          <Problem error={close.error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Go back</Button>
            <Button type="submit" variant={cancelling ? "destructive" : "default"} disabled={!ready || close.isPending}>
              {close.isPending ? "Saving…" : cancelling ? "Cancel request" : "Mark as no coverage"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const PROMPT_FAILED = new Set(["failed", "cancelled", "expired"]);

/** Asks first, then says what happened. The same key is kept until the server answers, so a lost reply can't charge twice. */
export function SendPromptDialog({ request, onClose }: { request: ConnectionRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const key = useRef(newIdempotencyKey());
  const [result, setResult] = useState<PromptResult | null>(null);
  const send = useMutation({
    mutationFn: () => connectionRequestsApi.sendPrompt(request.id, key.current),
    onSuccess: (r) => {
      setResult(r);
      void qc.invalidateQueries({ queryKey: REQUESTS_KEY });
    },
    onError: (e) => {
      if (isApiError(e) && e.status > 0 && e.status < 500) key.current = newIdempotencyKey();
    },
  });
  const amount = `KES ${(request.amountDue ?? 0).toLocaleString("en-KE")}`;
  const failed = !!result && PROMPT_FAILED.has(result.status);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{result ? (failed ? "The prompt didn't go through" : result.status === "success" ? "Paid" : "Prompt sent") : "Send M-Pesa prompt?"}</DialogTitle>
          <DialogDescription>
            {result
              ? result.message || (failed ? "Ask them to try again, or to pay from their request page." : "Ask them to check their phone and enter their M-Pesa PIN.")
              : `${request.fullName} gets a prompt for ${amount} on ${showPhone(request.phone)}. They pay only if they enter their PIN.`}
          </DialogDescription>
        </DialogHeader>
        <Problem error={send.error} />
        <DialogFooter>
          {result ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>Not now</Button>
              <Button onClick={() => send.mutate()} disabled={send.isPending}>
                {send.isPending && <Loader2 className="animate-spin" aria-hidden />}
                {send.isPending ? "Sending prompt…" : `Send prompt for ${amount}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
