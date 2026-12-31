import { Check } from "lucide-react";
import type { TrackStep, Tracking } from "@/lib/connect-api";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const TZ = "Africa/Nairobi";
const day = (iso: string) => formatDate(iso, { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
const time = (iso: string) => formatDate(iso, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });

const SAID: Record<TrackStep["state"], string> = { done: "Done: ", current: "Now: ", todo: "Next: " };

export function TrackSteps({ steps }: { steps: TrackStep[] }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="steps-h">
      <h2 id="steps-h" className="mb-4 text-lg font-semibold">Your progress</h2>
      <ol>
        {steps.map((s, i) => (
          <li key={s.key} className="relative flex gap-3 pb-5 last:pb-0" aria-current={s.state === "current" ? "step" : undefined}>
            {i < steps.length - 1 && (
              <span className={cn("absolute left-3 top-6 h-full w-0.5 -translate-x-1/2", s.state === "done" ? "bg-success" : "bg-border")} aria-hidden />
            )}
            <span
              aria-hidden
              className={cn(
                "relative grid h-6 w-6 shrink-0 place-items-center rounded-full border-2",
                s.state === "done" ? "border-success bg-success text-success-foreground" : s.state === "current" ? "border-primary bg-card" : "border-border-strong bg-card",
              )}
            >
              {s.state === "done" && <Check className="h-3.5 w-3.5" />}
              {s.state === "current" && <span className="h-2.5 w-2.5 rounded-full bg-primary" />}
            </span>
            <span className="min-w-0">
              <span className="sr-only">{SAID[s.state]}</span>
              <span className={cn("block", s.state === "current" && "font-semibold", s.state === "todo" && "text-muted-foreground")}>{s.label}</span>
              {s.at && <span className="block text-sm text-muted-foreground">{day(s.at)}, {time(s.at)}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function VisitCard({ visit }: { visit: NonNullable<Tracking["visit"]> }) {
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="visit-h">
      <h2 id="visit-h" className="text-sm text-muted-foreground">Your visit</h2>
      <p className="mt-1 text-lg font-semibold">
        {day(visit.start)}, {time(visit.start)}{visit.end ? ` to ${time(visit.end)}` : ""}
      </p>
      {visit.technicianFirstName && <p className="mt-1">{visit.technicianFirstName} will come to you.</p>}
    </section>
  );
}
