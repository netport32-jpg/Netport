import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DemoBadge } from "@/components/shared/DemoBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { platformApi } from "@/lib/platform-api";
import type { Tenant } from "@/lib/platform-types";
import { useAuth } from "@/stores/auth";

const split = (v: string) => v.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);

/** Owners mark NetPort's own test ISPs here, with a reason and the phones that may get its SMS. */
export function DemoIspCard({ tenant: t }: { tenant: Tenant }) {
  const qc = useQueryClient();
  const me = useAuth((s) => s.session);
  const [open, setOpen] = useState<"mark" | "numbers" | "end" | null>(null);
  const [reason, setReason] = useState("");
  const [numbers, setNumbers] = useState((t.demoSmsNumbers ?? []).join("\n"));
  const run = useMutation({
    mutationFn: async (what: "mark" | "numbers" | "approve" | "refuse" | "end") => {
      if (what === "mark") return (await platformApi.markDemo(t.id, { reason: reason.trim(), smsNumbers: split(numbers) })).state === "waiting" ? "Waiting for another owner to approve" : "This is now a demo ISP";
      if (what === "numbers") return platformApi.setDemoNumbers(t.id, split(numbers)).then(() => "Numbers saved");
      await platformApi.demoStep(t.id, what);
      return { approve: "This is now a demo ISP", refuse: "Request removed", end: "This is a normal ISP again" }[what];
    },
    onSuccess: (message) => {
      toast.success(message);
      setOpen(null);
      setReason("");
      void qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const r = t.demoRequest;
  const phones = (
    <div className="space-y-1.5">
      <Label htmlFor="demo-phones">Phones that may get its SMS</Label>
      <Textarea id="demo-phones" rows={3} value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder={"0712345678\n0722000000"} />
      <p className="text-xs text-muted-foreground">One on each line, at most 20. SMS to any other number are not sent.</p>
    </div>
  );
  if (me?.role !== "platform_owner") return null;
  return (
    <section className="space-y-3 rounded-xl border border-border p-4" aria-labelledby="demo-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="demo-title" className="flex items-center gap-2 font-semibold">Demo ISP {t.demoSince && <DemoBadge />}</h3>
        {!t.demoSince && !r && !open && <Button size="sm" variant="outline" onClick={() => setOpen("mark")}>Mark as demo</Button>}
      </div>
      {t.demoSince ? (
        <>
          <p className="break-words text-sm">Since {formatDate(t.demoSince)}, by {t.demoByName}: {t.demoReason}</p>
          <p className="text-sm text-muted-foreground">No NetPort bill, and left out of income, growth and customer totals.</p>
          <p className="break-words text-sm">SMS go only to: {t.demoSmsNumbers?.length ? t.demoSmsNumbers.join(", ") : "nobody yet"}</p>
          {!open && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => { setNumbers((t.demoSmsNumbers ?? []).join("\n")); setOpen("numbers"); }}>Change phones</Button>
              <Button size="sm" variant="outline" onClick={() => setOpen("end")}>Stop being a demo</Button>
            </div>
          )}
        </>
      ) : r ? (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
          <p className="break-words">{r.byName} asked on {formatDate(r.at)}: {r.reason}</p>
          <p>This ISP took real payments in the last 90 days, so another owner must approve. Its income then leaves NetPort&apos;s totals.</p>
          <div className="flex flex-wrap gap-2">
            {r.byId !== me.user.id && <Button size="sm" disabled={run.isPending} onClick={() => run.mutate("approve")}>Approve</Button>}
            <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate("refuse")}>{r.byId === me.user.id ? "Cancel request" : "Refuse"}</Button>
          </div>
        </div>
      ) : !open ? (
        <p className="text-sm text-muted-foreground">For NetPort&apos;s own shows and tests. A demo gets no bill and counts in no total.</p>
      ) : null}
      {open && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run.mutate(open); }}>
          {open === "mark" && (
            <div className="space-y-1.5">
              <Label htmlFor="demo-why">Why is it a demo?</Label>
              <Input id="demo-why" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          )}
          {open === "end" ? <p className="text-sm">It counts in NetPort&apos;s totals again, its SMS go to everyone, and billing starts from today.</p> : phones}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" disabled={run.isPending || (open === "mark" && reason.trim().length < 5)}>{run.isPending ? "Saving…" : open === "mark" ? "Mark as demo" : open === "end" ? "Stop being a demo" : "Save phones"}</Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(null)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
