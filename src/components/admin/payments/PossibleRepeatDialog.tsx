import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { isApiError } from "@/lib/api";
import type { UUID } from "@/lib/types";

/** The server found an equal credit without a code and wants an answer first. Nothing was saved. */
export interface RepeatQuestion {
  message: string;
  firstId: UUID;
  /** Earlier ones already answered with "separate" in this round. */
  separateFrom: UUID[];
}
export type RepeatAnswer = { sameAs: UUID } | { separateFrom: UUID[] };

export function repeatQuestion(e: unknown, answer?: RepeatAnswer): RepeatQuestion | null {
  if (!isApiError(e) || e.code !== "POSSIBLE_REPEAT") return null;
  const firstId = (e.details as { payment?: { id?: UUID } } | undefined)?.payment?.id;
  return firstId ? { message: e.message, firstId, separateFrom: answer && "separateFrom" in answer ? answer.separateFrom : [] } : null;
}

export function PossibleRepeatDialog({ ask, pending, onAnswer, onClose }: { ask: RepeatQuestion | null; pending: boolean; onAnswer: (a: RepeatAnswer) => void; onClose: () => void }) {
  return (
    <AlertDialog open={!!ask} onOpenChange={(o) => !o && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Is this money already counted?</AlertDialogTitle>
          <AlertDialogDescription>{ask?.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>The same payment: nothing more is added to the customer.</li>
          <li>A separate payment: this one is added too. Check that your statement shows both.</li>
        </ul>
        <p className="text-sm text-muted-foreground">Your answer is kept with your name.</p>
        <AlertDialogFooter className="gap-2 sm:flex-wrap sm:space-x-0">
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="outline" disabled={pending} onClick={() => ask && onAnswer({ separateFrom: [...ask.separateFrom, ask.firstId] })}>It is a separate payment</Button>
          <Button disabled={pending} onClick={() => ask && onAnswer({ sameAs: ask.firstId })}>It is the same payment</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
