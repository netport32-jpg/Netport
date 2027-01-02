import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionHeader } from "@/components/admin/settings/SectionHeader";
import { errorMessage } from "@/lib/api";
import { kesText, MESSAGES_KEY, messagesApi, type BalanceWarningSettings } from "@/lib/messages-api";
import { toast } from "@/hooks/use-toast";

/** "about 200 messages, around 4 days at your usual use". */
export function levelHint(kes: number, priceKes: number, perDayKes: number | null): string {
  if (!(kes > 0) || !(priceKes > 0)) return "";
  const n = Math.floor(Math.round(kes * 100) / Math.round(priceKes * 100));
  const messages = `About ${n.toLocaleString("en-KE")} message${n === 1 ? "" : "s"}`;
  if (!perDayKes) return `${messages}.`;
  const days = Math.floor(kes / perDayKes);
  return `${messages}, ${days < 1 ? "less than a day" : `around ${days.toLocaleString("en-KE")} day${days === 1 ? "" : "s"}`} at your usual use.`;
}

/** Messages, Settings: at which balance the ISP is told that messages run low, and who is told. */
export function BalanceWarnings() {
  const q = useQuery({ queryKey: [...MESSAGES_KEY, "warnings"], queryFn: messagesApi.warnings });
  if (q.isLoading) return <Skeleton className="h-56 w-full rounded-xl" aria-label="Loading the warnings" />;
  if (q.isError || !q.data) return <EmptyState title="Could not load the warnings" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />;
  return <WarningsForm d={q.data} />;
}

function WarningsForm({ d }: { d: BalanceWarningSettings }) {
  const qc = useQueryClient();
  const [low, setLow] = useState("");
  const [two, setTwo] = useState(true);
  const [urgent, setUrgent] = useState("");
  const [staff, setStaff] = useState<string[]>([]);
  const [sms, setSms] = useState(false);
  useEffect(() => {
    setLow(String(d.lowBalanceKes));
    setTwo(d.urgentBalanceKes !== null);
    setUrgent(String(d.urgentBalanceKes ?? d.lowBalanceKes / 2));
    setStaff(d.staffIds);
    setSms(d.sms);
  }, [d]);
  const save = useMutation({
    mutationFn: () => messagesApi.saveWarnings({ lowBalanceKes: Number(low), urgentBalanceKes: two ? Number(urgent) : null, staffIds: staff, sms }),
    onSuccess: () => {
      toast({ title: "Saved", description: "We warn you once at each level, and again after you top up and it falls once more." });
      void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
      void qc.invalidateQueries({ queryKey: ["admin", "messaging-credits"] });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  const lowOk = low.trim() !== "" && Number(low) >= d.minKes && Number(low) <= d.maxKes;
  const urgentOk = !two || (urgent.trim() !== "" && Number(urgent) > 0 && Number(urgent) < Number(low));
  return (
    <form id="warnings" className="scroll-mt-20 rounded-xl border border-border bg-card p-5 shadow-xs" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <SectionHeader icon={BellRing} guide="balance" title="Warn us before messages stop" subtitle="Choose at which balance you are told, so you can top up in time." />
      {!d.used && <p className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">Your own SMS gateway sends everything, so there is no NetPort balance to warn you about. These settings start to count if you use the balance.</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="warn-low">First warning at (KES)</Label>
          <Input id="warn-low" className="mt-1" type="number" inputMode="decimal" step="any" value={low} onChange={(e) => setLow(e.target.value)} aria-invalid={!lowOk} aria-describedby="warn-low-hint" />
          <p id="warn-low-hint" aria-live="polite" className={`mt-1 text-xs ${lowOk ? "text-muted-foreground" : "text-danger"}`}>
            {lowOk ? levelHint(Number(low), d.priceKes, d.perDayKes) : `Choose between ${kesText(d.minKes)} and ${kesText(d.maxKes)}.`}
          </p>
        </div>
        <div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <Checkbox checked={two} onCheckedChange={(v) => setTwo(!!v)} /> Second, urgent warning
          </label>
          {two && (
            <>
              <Input className="mt-1" aria-label="Urgent warning at (KES)" type="number" inputMode="decimal" step="any" value={urgent} onChange={(e) => setUrgent(e.target.value)} aria-invalid={!urgentOk} aria-describedby="warn-urgent-hint" />
              <p id="warn-urgent-hint" aria-live="polite" className={`mt-1 text-xs ${urgentOk ? "text-muted-foreground" : "text-danger"}`}>
                {urgentOk ? levelHint(Number(urgent), d.priceKes, d.perDayKes) : "It must be above zero and below the first warning."}
              </p>
            </>
          )}
        </div>
      </div>
      <fieldset className="mt-4">
        <legend className="text-sm font-medium">Who gets the email</legend>
        <p className="text-xs text-muted-foreground">The owner always does, also when the balance is empty. Everyone who can top up sees a notice here in the console.</p>
        {d.staff.length > 0 ? (
          <ul className="mt-2 space-y-2">
            {d.staff.map((p) => (
              <li key={p.id}>
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox className="mt-0.5" checked={staff.includes(p.id)} onCheckedChange={(v) => setStaff((s) => (v ? [...s, p.id] : s.filter((x) => x !== p.id)))} />
                  <span className="min-w-0 break-words">{p.name} <span className="text-muted-foreground">{p.email}</span></span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">No other staff can see the message balance yet. Give them "See message balance and top up" under Roles to choose them here.</p>
        )}
      </fieldset>
      <label className="mt-4 flex items-start gap-2 text-sm">
        <Checkbox className="mt-0.5" checked={sms} onCheckedChange={(v) => setSms(!!v)} />
        <span>Also send them an SMS <span className="block text-xs text-muted-foreground">It is paid from your balance like any message, so it cannot be sent once the balance is empty. The email still is.</span></span>
      </label>
      <Button type="submit" className="mt-4 w-full sm:w-auto" disabled={!lowOk || !urgentOk || save.isPending}>Save warnings</Button>
    </form>
  );
}
