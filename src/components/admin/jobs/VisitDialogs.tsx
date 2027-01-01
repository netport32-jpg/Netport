import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { jobsApi, type AskedTime, type JobDetail } from "@/lib/operations-api";
import { fromLocalInput, toLocalInput, windowText } from "@/lib/visit-times";
import { TechnicianSelect, VisitWindowFields } from "./VisitFields";

/** What the dialogs need to know of a visit: a calendar entry or an open job. */
export interface VisitRef {
  id: string;
  ref: string;
  title: string;
  assigneeId: string | null;
  assigneeName: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  asked: AskedTime | null;
}
type People = { id: string; name: string }[];

const withCurrent = (v: VisitRef, people?: People) =>
  people && v.assigneeId && !people.some((p) => p.id === v.assigneeId) ? [...people, { id: v.assigneeId, name: v.assigneeName ?? "Current technician" }] : people;

/** Save, show the job as it is now, and warn when the technician is already somewhere else then. */
function useSaved(onClose: () => void) {
  const qc = useQueryClient();
  return (j: JobDetail, text: string) => {
    qc.setQueryData(["admin", "job", j.id], j);
    void qc.invalidateQueries({ queryKey: ["admin", "jobs"] });
    toast.success(text);
    if (j.clashes.length) toast.warning(`${j.assignee?.fullName ?? "The technician"} also has ${j.clashes.map((c) => c.ref).join(", ")} at that time.`);
    onClose();
  };
}

export function MoveVisitDialog({ visit, people, onClose }: { visit: VisitRef; people?: People; onClose: () => void }) {
  const [assignee, setAssignee] = useState(visit.assigneeId ?? "none");
  const [start, setStart] = useState(toLocalInput(visit.scheduledStart));
  const [end, setEnd] = useState(toLocalInput(visit.scheduledEnd));
  const saved = useSaved(onClose);
  const save = useMutation({
    mutationFn: () => {
      const who = assignee === "none" ? null : assignee;
      // Only what changed is sent, so that nobody gets a notice about the rest.
      return jobsApi.update(visit.id, {
        ...(who !== visit.assigneeId ? { assigneeId: who } : {}),
        ...(start !== toLocalInput(visit.scheduledStart) ? { scheduledStart: fromLocalInput(start) } : {}),
        ...(end !== toLocalInput(visit.scheduledEnd) ? { scheduledEnd: fromLocalInput(end) } : {}),
      });
    },
    onSuccess: (j) => saved(j, `${j.ref} changed`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const wrong = !!start && !!end && end <= start;
  const same = (assignee === "none" ? null : assignee) === visit.assigneeId && start === toLocalInput(visit.scheduledStart) && end === toLocalInput(visit.scheduledEnd);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Move {visit.ref}</DialogTitle>
          <DialogDescription>{visit.title}. A customer waiting for this visit is told the new time. A new technician is told too.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <TechnicianSelect id="move-assignee" value={assignee} onChange={setAssignee} options={withCurrent(visit, people)} />
          <VisitWindowFields idPrefix="move" start={start} end={end} onStart={setStart} onEnd={setEnd} />
          <p className="text-xs text-muted-foreground">Nairobi time.</p>
          {wrong && <p role="alert" className="text-sm text-danger">The end must be after the start.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || wrong || same || (!start && !!end)}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const REASONS = ["Nobody was home", "The technician could not go", "No access to the building", "Bad weather"];

export function MissedVisitDialog({ visit, people, canRebook, onClose }: { visit: VisitRef; people?: People; canRebook: boolean; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [rebook, setRebook] = useState(false);
  const [assignee, setAssignee] = useState(visit.assigneeId ?? "none");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const saved = useSaved(onClose);
  const save = useMutation({
    mutationFn: () => {
      const s = fromLocalInput(start);
      return jobsApi.missed(visit.id, {
        reason: reason.trim(),
        ...(rebook && s ? { scheduledStart: s, scheduledEnd: fromLocalInput(end), assigneeId: assignee === "none" ? null : assignee } : {}),
      });
    },
    onSuccess: (j) => saved(j, rebook ? `${j.ref} marked as missed and booked again` : `${j.ref} marked as missed. It now needs a new time.`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const wrong = rebook && !!start && !!end && end <= start;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{visit.ref} did not happen</DialogTitle>
          <DialogDescription>{windowText(visit.scheduledStart, visit.scheduledEnd) ?? visit.title}. The reason stays on the job, for staff.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="missed-reason">Why</Label>
            <div className="flex flex-wrap gap-2">
              {REASONS.map((r) => (
                <Button key={r} type="button" size="sm" variant={reason === r ? "default" : "outline"} aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</Button>
              ))}
            </div>
            <Input id="missed-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Or write it" />
          </div>
          {canRebook && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox checked={rebook} onCheckedChange={(v) => setRebook(v === true)} /> Book a new time now
            </label>
          )}
          {rebook && (
            <>
              <TechnicianSelect id="rebook-assignee" value={assignee} onChange={setAssignee} options={withCurrent(visit, people)} />
              <VisitWindowFields idPrefix="rebook" start={start} end={end} onStart={setStart} onEnd={setEnd} />
              {wrong && <p role="alert" className="text-sm text-danger">The end must be after the start.</p>}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || reason.trim().length < 3 || wrong || (rebook && !start)}>
            {rebook ? "Save and book again" : "Mark as missed"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The customer's wish for another time. Accepting moves the visit; either way the customer is told. */
export function AskedTimeBox({ visit, canAnswer }: { visit: VisitRef; canAnswer: boolean }) {
  const [declining, setDeclining] = useState(false);
  const [reply, setReply] = useState("");
  const saved = useSaved(() => setDeclining(false));
  const answer = useMutation({
    mutationFn: (accept: boolean) => jobsApi.answerTime(visit.id, accept, accept ? undefined : reply.trim()),
    onSuccess: (j, accept) => saved(j, accept ? `${j.ref} moved. The customer has been told.` : "Declined. The customer has been told."),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const a = visit.asked;
  if (a?.status !== "waiting") return null;
  return (
    <div className="space-y-2 text-sm">
      <p>
        The customer asks for <span className="font-medium">{windowText(a.start, a.end)}</span>
        {visit.scheduledStart ? ` instead of ${windowText(visit.scheduledStart, visit.scheduledEnd)}` : ""}.
      </p>
      {a.note && <p className="break-words text-muted-foreground">"{a.note}"</p>}
      {!canAnswer ? (
        <p className="text-xs text-muted-foreground">Someone who plans the visits will answer.</p>
      ) : declining ? (
        <div className="space-y-2">
          <Label htmlFor={`reply-${visit.id}`}>Message to the customer (optional)</Label>
          <Textarea id={`reply-${visit.id}`} rows={2} maxLength={300} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="We are fully booked then. Is the morning after possible?" />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => answer.mutate(false)} disabled={answer.isPending}>Send and decline</Button>
            <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => answer.mutate(true)} disabled={answer.isPending}>Accept</Button>
          <Button size="sm" variant="outline" onClick={() => setDeclining(true)} disabled={answer.isPending}>Decline</Button>
        </div>
      )}
    </div>
  );
}
