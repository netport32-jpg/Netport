import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/api";
import { plannedKey, remindersApi, remindersKey, type PlannedReminders, type ReminderPrefs } from "@/lib/reminders-api";
import { SectionHeader } from "./SectionHeader";

const BEFORE = [
  { days: 7, label: "7 days before" },
  { days: 5, label: "5 days before" },
  { days: 3, label: "3 days before" },
  { days: 2, label: "2 days before" },
  { days: 1, label: "1 day before" },
  { days: 0, label: "Same day" },
];
const AFTER = [
  { days: 1, label: "1 day after" },
  { days: 3, label: "3 days after" },
];
const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const same = (a: number[], b: number[]) => a.length === b.length && a.every((d) => b.includes(d));

/** Settings → Messages: when customers are reminded to pay, and when nothing is sent. */
export function RemindersSection() {
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery({ queryKey: remindersKey, queryFn: remindersApi.settings });
  const planned = useQuery({ queryKey: plannedKey, queryFn: remindersApi.planned });
  const [draft, setDraft] = useState<ReminderPrefs | null>(null);
  useEffect(() => {
    if (data) setDraft(data);
  }, [data]);

  const save = useMutation({
    mutationFn: (p: ReminderPrefs) => remindersApi.setSettings(p),
    onSuccess: (saved) => {
      qc.setQueryData(remindersKey, saved);
      void qc.invalidateQueries({ queryKey: plannedKey });
      toast.success("Reminder settings saved");
    },
  });

  const header = <SectionHeader icon={AlarmClock} guide="reminders" title="Payment reminders" subtitle="When customers are reminded to pay, and when nothing is sent." />;
  if (error && !draft)
    return (
      <article className="space-y-3 rounded-xl border border-border bg-card p-6 shadow-xs">
        {header}
        <p role="alert" className="text-sm text-danger">{errorMessage(error)}</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
      </article>
    );
  if (!draft || !data) return <Skeleton className="h-80 w-full rounded-xl" aria-label="Loading payment reminders" />;

  const toggle = (key: "before" | "after", days: number, on: boolean) => setDraft({ ...draft, [key]: on ? [...draft[key], days] : draft[key].filter((d) => d !== days) });
  const hoursOk = !draft.quiet || draft.quietFrom !== draft.quietTo;
  const dirty = !same(draft.before, data.before) || !same(draft.after, data.after) || draft.quiet !== data.quiet || draft.quietFrom !== data.quietFrom || draft.quietTo !== data.quietTo;
  const days = (key: "before" | "after", list: { days: number; label: string }[]) => (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {list.map((o) => (
        <label key={o.days} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
          <Checkbox aria-label={o.label} checked={draft[key].includes(o.days)} onCheckedChange={(v) => toggle(key, o.days, v === true)} /> {o.label}
        </label>
      ))}
    </div>
  );
  const hour = (id: string, label: string, key: "quietFrom" | "quietTo") => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={String(draft[key])} onValueChange={(v) => setDraft({ ...draft, [key]: Number(v) })}>
        <SelectTrigger id={id} className="w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {HOURS.map((h) => (
            <SelectItem key={h} value={String(h)}>{clock(h)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <article id="reminders" className="scroll-mt-24 space-y-6 rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {header}
        <Link to="/admin/templates" className="text-sm font-medium text-primary hover:underline">Change the texts</Link>
      </div>

      <Planned q={planned.data} failed={planned.isError} retry={() => void planned.refetch()} />

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Before the package ends</legend>
        {days("before", BEFORE)}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">After it ended</legend>
        {days("after", AFTER)}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Each reminder goes out once, and only while something is left to pay. Customers caught in an outage are not reminded until it is over.
        {!draft.before.length && !draft.after.length ? " No day is chosen: no reminders will be sent." : ""}
      </p>

      <div className="space-y-3 rounded-lg border border-border p-4">
        <label className="flex items-start gap-3">
          <Switch checked={draft.quiet} onCheckedChange={(v) => setDraft({ ...draft, quiet: v })} aria-label="Quiet hours" />
          <span className="text-sm">
            <span className="font-medium">Quiet hours</span>
            <span className="block text-muted-foreground">Reminders and offers wait until they are over. Sign-in codes, receipts, outage news and technician messages are always sent at once.</span>
          </span>
        </label>
        {draft.quiet && (
          <div className="flex flex-wrap gap-4">
            {hour("quiet-from", "From", "quietFrom")}
            {hour("quiet-to", "Until", "quietTo")}
          </div>
        )}
        {!hoursOk && <p role="alert" className="text-xs text-danger">Choose two different times, or switch quiet hours off.</p>}
      </div>

      {save.isError && <p role="alert" className="text-sm text-danger">{errorMessage(save.error)}</p>}
      <div className="flex justify-end">
        <Button onClick={() => save.mutate(draft)} disabled={!dirty || !hoursOk || save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
      </div>
    </article>
  );
}

function Planned({ q, failed, retry }: { q?: PlannedReminders; failed: boolean; retry: () => void }) {
  if (!q && failed)
    return (
      <p className="text-sm text-danger">
        Could not work out the next 24 hours.{" "}
        <Button variant="link" size="sm" className="h-auto p-0" onClick={retry}>Try again</Button>
      </p>
    );
  if (!q) return <Skeleton className="h-16 rounded-lg" aria-label="Loading the next 24 hours" />;
  const cost = !q.bySms
    ? "They go to the app only, because SMS reminders are off."
    : q.costKes === null
      ? "Sent through your own SMS gateway, so NetPort charges nothing."
      : `About KES ${q.costKes.toLocaleString("en-KE", { maximumFractionDigits: 2 })} for SMS.`;
  return (
    <div className="rounded-lg border border-border bg-surface-sunken p-3 text-sm" aria-live="polite">
      <p className="font-medium">
        {q.reminders ? `Next 24 hours: about ${q.reminders.toLocaleString("en-KE")} reminder${q.reminders === 1 ? "" : "s"}` : "No reminders in the next 24 hours"}
      </p>
      <p className="text-xs text-muted-foreground">
        {q.reminders ? `${cost} Anyone who pays first is left out.` : "With the days saved now, nobody is due."}
        {q.quietUntil ? ` It is quiet now, until ${new Date(q.quietUntil).toLocaleTimeString("en-KE", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}.` : ""}
      </p>
    </div>
  );
}
