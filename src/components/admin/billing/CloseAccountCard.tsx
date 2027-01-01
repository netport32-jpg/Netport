import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { errorMessage, isApiError } from "@/lib/api";
import { closingApi, type ClosingView } from "@/lib/closing-api";
import { formatDate } from "@/lib/format";
import { saveBlob, workspaceApi } from "@/lib/workspace-api";

const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;

/** Owner only (the server checks too): close the account, see what happens when, or change your mind. */
export function CloseAccountCard() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const q = useQuery({ queryKey: ["admin", "closing"], queryFn: closingApi.view, retry: (n, e) => !(isApiError(e) && e.status === 403) && n < 2 });
  const saved = (v: ClosingView) => {
    qc.setQueryData(["admin", "closing"], v);
    void qc.invalidateQueries({ queryKey: ["admin", "saas-billing"] });
  };
  const ask = useMutation({
    mutationFn: () => closingApi.request(reason.trim() || undefined),
    onSuccess: (v) => {
      saved(v);
      setOpen(false);
      toast({ title: `Your account closes on ${formatDate(v.closesAt)}`, description: "Until then everything works as before. We sent you an email." });
    },
    onError: (e) => toast({ title: "Couldn't ask to close", description: errorMessage(e), variant: "destructive" }),
  });
  const cancel = useMutation({
    mutationFn: closingApi.cancel,
    onSuccess: (v) => {
      saved(v);
      toast({ title: "Your account stays open" });
    },
    onError: (e) => toast({ title: "Couldn't cancel", description: errorMessage(e), variant: "destructive" }),
  });
  const download = useMutation({
    mutationFn: workspaceApi.exportZip,
    onSuccess: (blob) => saveBlob(`netport-export-${new Date().toISOString().slice(0, 10)}.zip`, blob),
    onError: (e) => toast({ title: "Couldn't prepare the download", description: errorMessage(e), variant: "destructive" }),
  });

  // Somebody who is not the owner has no business here.
  if (isApiError(q.error) && q.error.status === 403) return null;
  if (q.isLoading) return <Skeleton className="h-28 rounded-xl" />;
  if (q.error || !q.data) {
    return (
      <section className="rounded-xl border border-border bg-card p-5 text-sm">
        <p className="text-danger">{errorMessage(q.error, "Couldn't load this.")}</p>
        <Button className="mt-3" variant="outline" onClick={() => void q.refetch()}>
          Try again
        </Button>
      </section>
    );
  }
  const v = q.data;
  const downloadButton = (
    <Button variant="outline" onClick={() => download.mutate()} disabled={download.isPending}>
      <Download className="mr-1 h-4 w-4" aria-hidden /> {download.isPending ? "Preparing…" : "Download all data"}
    </Button>
  );

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="close-account">
      <h2 id="close-account" className="text-base font-semibold">
        {v.request?.status === "closed" ? "This account is closed" : v.request ? `This account closes on ${formatDate(v.closesAt)}` : "Close this account"}
      </h2>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        {v.request?.status === "closed"
          ? `You can still read and download your data, at least until ${formatDate(v.exportUntil)}. Nothing can be changed. To come back, write to NetPort.${v.unpaidKes ? ` ${kes(v.unpaidKes)} is still to be paid.` : ""}`
          : v.request
            ? `Asked by ${v.request.requestedBy} on ${formatDate(v.request.requestedAt)}. Everything works as before until that day, and you can still change your mind.`
            : v.onTrial
              ? "You can stop at any time. During the free trial it costs nothing."
              : "You can stop at any time. It takes effect at the end of your billing month."}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {downloadButton}
        {v.request?.status === "waiting" && (
          <Button onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            {cancel.isPending ? "Saving…" : "Keep my account"}
          </Button>
        )}
        {!v.request && (
          <Button variant="outline" className="text-danger" onClick={() => setOpen(true)}>
            Close account
          </Button>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Close your NetPort account?</DialogTitle>
            <DialogDescription>It would close on {formatDate(v.closesAt)}. Please read what happens.</DialogDescription>
          </DialogHeader>
          <dl className="space-y-3 text-sm">
            <Fact title="Today">Nothing changes. Your customers stay online, and you can cancel until {formatDate(v.closesAt)}.</Fact>
            <Fact title={`On ${formatDate(v.closesAt)}`}>
              The account closes. You can read and download everything, but not change anything. Your customers can no longer open your app or pay through NetPort. NetPort does not disconnect them, but it also stops
              switching customers on and off: arrange another way to run your network before that day.
            </Fact>
            <Fact title="Your data">
              Download it before you go. You can do so until at least {formatDate(v.exportUntil)}. Nothing is deleted automatically, and the law may require NetPort to keep some records.
            </Fact>
            <Fact title="Money">
              {v.onTrial ? "The free trial is not charged." : "You get one last bill, for this month."}
              {v.unpaidKes > 0 && ` ${kes(v.unpaidKes)} is still to be paid.`}
              {v.unusedCreditKes > 0 && ` You paid ${kes(v.unusedCreditKes)} ahead; what the last bill does not use is not paid back, except where the terms or the law say so.`}
              {v.messageMoneyKes > 0 && ` You have ${kes(Math.floor(v.messageMoneyKes))} left for messages: use it before that day.`}
            </Fact>
          </dl>
          <div>{downloadButton}</div>
          <div className="space-y-1.5">
            <Label htmlFor="close-reason">Why are you leaving? (if you want to say)</Label>
            <Textarea id="close-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Keep my account
            </Button>
            <Button variant="destructive" onClick={() => ask.mutate()} disabled={ask.isPending}>
              {ask.isPending ? "Saving…" : `Close on ${formatDate(v.closesAt)}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function Fact({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{title}</dt>
      <dd className="text-muted-foreground">{children}</dd>
    </div>
  );
}
