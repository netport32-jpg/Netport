import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/api";
import { jobsApi, type CustomerJob } from "@/lib/operations-api";
import { addDays, nairobiDay, windowText } from "@/lib/visit-times";

const PARTS = [
  { label: "Morning", from: "08:00", to: "12:00" },
  { label: "Afternoon", from: "12:00", to: "17:00" },
  { label: "Evening", from: "17:00", to: "20:00" },
];
const at = (day: string, time: string) => new Date(`${day}T${time}:00+03:00`);

/** Ask for another visit time. Only a question: the visit stays as it is until the ISP says yes. */
export function AskVisitTime({ job }: { job: CustomerJob }) {
  const qc = useQueryClient();
  const today = nairobiDay();
  const [asking, setAsking] = useState(false);
  const [day, setDay] = useState(addDays(today, 1));
  const [part, setPart] = useState(0);
  const [note, setNote] = useState("");
  const ask = useMutation({
    mutationFn: () => jobsApi.askTime(job.id, { start: at(day, PARTS[part].from).toISOString(), end: at(day, PARTS[part].to).toISOString(), note: note.trim() || null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me", "jobs"] });
      setAsking(false);
      toast.success("Sent. You get a notice when they answer.");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const a = job.asked;
  // The server wants an hour's notice; a part of today that has begun cannot be asked for.
  const tooSoon = !day || at(day, PARTS[part].from).getTime() < Date.now() + 3_600_000;
  return (
    <div className="mt-2 space-y-2">
      {a?.status === "waiting" && <p>You asked for {windowText(a.start, a.end)}. We will answer you. Until then nothing changes.</p>}
      {a?.status === "declined" && <p>We could not come {windowText(a.start, a.end)}.{a.reply ? ` ${a.reply}` : ""}</p>}
      {a?.status === "accepted" && a.reply && <p>{a.reply}</p>}
      {job.canAskTime && !asking && (
        <Button size="sm" variant="outline" onClick={() => setAsking(true)}>{a?.status === "waiting" ? "Ask for a different time" : "Ask for another time"}</Button>
      )}
      {job.canAskTime && asking && (
        <form className="space-y-3 rounded-lg bg-card p-3" onSubmit={(e) => (e.preventDefault(), ask.mutate())}>
          <div className="space-y-1.5">
            <Label htmlFor="visit-day">Which day suits you?</Label>
            <Input id="visit-day" type="date" required min={today} max={addDays(today, 59)} value={day} onChange={(e) => setDay(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Part of the day">
            {PARTS.map((p, i) => (
              <Button key={p.label} type="button" size="sm" variant={part === i ? "default" : "outline"} aria-pressed={part === i} onClick={() => setPart(i)}>{p.label} ({p.from} to {p.to})</Button>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="visit-note">Anything to add? (optional)</Label>
            <Input id="visit-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {tooSoon && <p role="alert" className="text-danger">Choose a later time.</p>}
          <p className="text-xs text-muted-foreground">This is a question, not a booking. We will tell you yes or no.</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={ask.isPending || tooSoon}>Send</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>Close</Button>
          </div>
        </form>
      )}
    </div>
  );
}
