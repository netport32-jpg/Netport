import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Scale } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { recordsApi } from "@/lib/records-api";

/** During a dispute nothing about this customer is erased, also not by the nightly clean-up. */
export function CustomerHoldCard({ customerId }: { customerId: string }) {
  const qc = useQueryClient();
  const key = ["admin", "customer", customerId, "legal-hold"];
  const q = useQuery({ queryKey: key, queryFn: () => recordsApi.customerHold(customerId) });
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const held = q.data;
  const save = useMutation({
    mutationFn: () => (held ? recordsApi.releaseCustomer(customerId, reason.trim()) : recordsApi.holdCustomer(customerId, reason.trim())),
    onSuccess: (next) => {
      qc.setQueryData(key, next);
      setAsking(false);
      setReason("");
      toast.success(next ? "Everything about this customer is kept" : "The hold has ended");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 font-semibold"><Scale className="h-4 w-4 text-primary" aria-hidden /> Legal hold</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {q.isError ? errorMessage(q.error) : held ? "Nothing about this customer is erased until you end the hold." : "For a court case or an official question: keeps everything about this customer until you end it."}
          </p>
          <GuideLink guide="legalHold" about="Legal hold" className="mt-1" />
        </div>
        {!asking && q.isSuccess && <Button size="sm" variant="outline" onClick={() => setAsking(true)}>{held ? "End the hold" : "Keep everything"}</Button>}
      </div>
      {held && <p className="mt-3 break-words rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">Since {formatDate(held.placedAt)}, by {held.placedBy}: {held.reason}</p>}
      {asking && (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="hold-reason">{held ? "Why does it end?" : "Why?"}</Label>
            <Input id="hold-reason" autoFocus value={reason} maxLength={500} placeholder={held ? "e.g. Case closed on 3 March" : "e.g. Court case number"} onChange={(e) => setReason(e.target.value)} />
            {held && <p className="text-xs text-muted-foreground">Old records that were due are removed the next night. Download what you still need first.</p>}
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={reason.trim().length < 5 || save.isPending}>{save.isPending ? "Saving…" : held ? "End the hold" : "Keep everything"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
