import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Megaphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { CONSENT_SOURCE_LABEL, consentApi } from "@/lib/sms-gateways-api";

/**
 * Promotional-message consent (§7.4): off unless the customer said yes. Staff record what the
 * customer told them, with a note on how, and every change is kept as proof.
 */
export function MarketingConsentCard({ customerId, canEdit }: { customerId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["admin", "customer", customerId, "consent"];
  const q = useQuery({ queryKey: key, queryFn: () => consentApi.get(customerId) });
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState("");
  const granted = !!q.data?.granted;

  const save = useMutation({
    mutationFn: () => consentApi.set(customerId, !granted, note.trim()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: key });
      setChanging(false);
      setNote("");
      toast.success(granted ? "Offers turned off for this customer" : "Offers turned on for this customer");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary-soft text-primary">
            <Megaphone className="h-4 w-4" />
          </div>
          <div>
            <h2 className="flex flex-wrap items-center gap-2 font-semibold">
              Offers and promotions
              {q.data && <StatusBadge status={granted ? "consented" : "no-consent"} label={granted ? "Agreed" : "Not agreed"} tone={granted ? "success" : "neutral"} />}
            </h2>
            <p className="text-xs text-muted-foreground">
              {q.data?.at
                ? `${granted ? "Agreed" : "Withdrew"} ${formatDate(q.data.at)} · ${CONSENT_SOURCE_LABEL[q.data.source ?? ""] ?? q.data.source}`
                : "Service messages (receipts, reminders, outages) are always sent. Offers only with the customer's yes."}
            </p>
          </div>
        </div>
        {canEdit && q.data && (
          <Button size="sm" variant="outline" onClick={() => setChanging(true)}>
            {granted ? "Turn off" : "Record their yes"}
          </Button>
        )}
      </div>

      {(q.data?.history.length ?? 0) > 0 && (
        <Collapsible className="mt-3">
          <CollapsibleTrigger className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
            History ({q.data!.history.length}) <ChevronDown className="h-3 w-3" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className="mt-2 space-y-1.5 text-xs">
              {[...q.data!.history].reverse().map((h, idx) => (
                <li key={`${h.at}-${idx}`} className="flex flex-wrap gap-x-2">
                  <span className="font-medium">{h.granted ? "Agreed" : "Withdrew"}</span>
                  <span className="text-muted-foreground">{formatDate(h.at, { dateStyle: "medium", timeStyle: "short" })}</span>
                  <span className="text-muted-foreground">· {CONSENT_SOURCE_LABEL[h.source] ?? h.source}</span>
                  {h.note && <span className="w-full text-muted-foreground">“{h.note}”</span>}
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}

      <Dialog open={changing} onOpenChange={setChanging}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{granted ? "Stop sending offers?" : "Record that they agreed to offers"}</DialogTitle>
            <DialogDescription>
              {granted ? "They'll stop getting promotions straight away. Service messages continue." : "Only if the customer said yes to you. The note is kept as proof of consent."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="consent-note">How did they tell you?</Label>
            <Textarea id="consent-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300} placeholder={granted ? "Asked on a call to stop offers" : "Agreed on a call on 17 Dec"} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChanging(false)}>
              Cancel
            </Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending || note.trim().length < 3}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
