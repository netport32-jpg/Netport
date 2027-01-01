import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { useIsMobile } from "@/hooks/use-mobile";
import { errorMessage } from "@/lib/api";
import { JOB_STATUS_LABEL, JOB_TYPE_LABEL, jobsApi, type CalendarVisit } from "@/lib/operations-api";
import { cn } from "@/lib/utils";
import { addDays, dayText, nairobiDay, timeText, weekStart, windowText } from "@/lib/visit-times";
import { AskedTimeBox, MissedVisitDialog, MoveVisitDialog } from "./VisitDialogs";

type Open = { kind: "move" | "missed"; visit: CalendarVisit } | null;

/** A week is wider than a small screen: start at today, with the names still in view. */
const showToday = (el: HTMLTableCellElement | null) => {
  const box = el?.closest(".overflow-x-auto");
  if (el && box) box.scrollLeft = Math.max(0, el.offsetLeft - 128);
};

/** Who goes where and when: a day or a week, per technician. On a phone, a list by day. */
export function VisitCalendar() {
  const { can, session } = useAdminPermissions();
  const canManage = can("jobs.manage");
  const mobile = useIsMobile();
  const today = nairobiDay();
  const [view, setView] = useState<"day" | "week">("week");
  const [day, setDay] = useState(today);
  const [open, setOpen] = useState<Open>(null);
  const from = view === "week" ? weekStart(day) : day;
  const days = view === "week" ? 7 : 1;
  const q = useQuery({
    queryKey: ["admin", "jobs", "calendar", from, days],
    queryFn: () => jobsApi.calendar(from, days),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
  const c = q.data;
  const dates = Array.from({ length: c?.days ?? days }, (_, i) => addDays(c?.from ?? from, i));
  // A visit that began before the first day shown is listed on that first day.
  const shownOn = (v: CalendarVisit) => [nairobiDay(v.scheduledStart!), dates[0]].sort()[1];
  const actions: Actions = {
    canMove: canManage,
    canMiss: (v) => canManage || (can("jobs.work") && v.assigneeId === session?.user?.id),
    open: setOpen,
  };
  const card = (v: CalendarVisit, showWho = false) => <VisitCard key={v.id} v={v} showWho={showWho} {...actions} />;
  const visits = c?.visits ?? [];
  const rows = [
    ...(visits.some((v) => !v.assigneeId) ? [{ id: null as string | null, name: "Nobody yet" }] : []),
    ...(c?.technicians ?? []),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="group" aria-label="Show">
          {(["day", "week"] as const).map((v) => (
            <Button key={v} size="sm" variant={view === v ? "default" : "outline"} aria-pressed={view === v} onClick={() => setView(v)}>{v === "day" ? "Day" : "Week"}</Button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" aria-label={view === "day" ? "Day before" : "Week before"} onClick={() => setDay(addDays(from, -days))}><ChevronLeft className="h-4 w-4" /></Button>
          <Button size="sm" variant="outline" onClick={() => setDay(today)}>Today</Button>
          <Button size="icon" variant="ghost" aria-label={view === "day" ? "Next day" : "Next week"} onClick={() => setDay(addDays(from, days))}><ChevronRight className="h-4 w-4" /></Button>
        </div>
        <p className="text-sm font-medium" aria-live="polite">{days === 1 ? dayText(from, true) : `${dayText(from)} to ${dayText(addDays(from, 6))}`}</p>
      </div>

      {q.isLoading ? (
        <Skeleton className="h-72 rounded-xl" />
      ) : q.isError && !c ? (
        <EmptyState title="Could not load the visits" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />
      ) : c ? (
        <>
          <ToDo title="Customers who asked for another time" visits={c.asks}>
            {(v) => <AskedTimeBox visit={v} canAnswer={canManage} />}
          </ToDo>
          <ToDo title="Time has passed" visits={c.late}>
            {(v) => (
              <>
                <p className="text-sm text-muted-foreground">{[windowText(v.scheduledStart, v.scheduledEnd), v.assigneeName ?? "Nobody yet"].join(" · ")}</p>
                <VisitActions v={v} {...actions} />
              </>
            )}
          </ToDo>
          <ToDo title="Needs a time" visits={c.needsTime}>
            {(v) => (
              <>
                <p className="text-sm text-muted-foreground">
                  {[JOB_TYPE_LABEL[v.type], v.assigneeName ?? "Nobody yet", v.missedCount ? `missed ${v.missedCount}x` : null].filter(Boolean).join(" · ")}
                </p>
                <VisitActions v={v} {...actions} />
              </>
            )}
          </ToDo>

          {visits.length === 0 ? (
            <EmptyState icon={CalendarDays} title={days === 1 ? "No visits this day" : "No visits this week"} description={c.ownOnly ? "You see the visits given to you." : undefined} />
          ) : mobile ? (
            <div className="space-y-5">
              {dates.map((d) => {
                const list = visits.filter((v) => shownOn(v) === d);
                return list.length === 0 ? null : (
                  <section key={d} aria-label={dayText(d, true)} className="space-y-2">
                    <h2 className={cn("text-sm font-semibold", d === today && "text-primary")}>{d === today ? `Today, ${dayText(d)}` : dayText(d, true)}</h2>
                    {list.map((v) => card(v, !c.ownOnly))}
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full table-fixed text-left text-sm" style={{ minWidth: days === 1 ? undefined : "64rem" }}>
                <caption className="sr-only">Visits per technician</caption>
                <thead className="border-b border-border text-muted-foreground">
                  <tr>
                    <th scope="col" className="sticky left-0 z-10 w-32 bg-card px-3 py-2 font-medium">Technician</th>
                    {dates.map((d) => (
                      <th key={d} ref={d === today ? showToday : undefined} scope="col" aria-current={d === today ? "date" : undefined} className={cn("px-2 py-2 font-medium", d === today && "text-primary")}>{dayText(d)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.id ?? "none"} className={cn("border-b border-border/60 align-top last:border-0", !t.id && "bg-warning-soft/40")}>
                      <th scope="row" className="sticky left-0 z-10 break-words bg-card px-3 py-2 font-medium">{t.name}</th>
                      {dates.map((d) => (
                        <td key={d} className="space-y-2 px-1.5 py-2">{visits.filter((v) => v.assigneeId === t.id && shownOn(v) === d).map((v) => card(v))}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
      {open?.kind === "move" && <MoveVisitDialog visit={open.visit} people={c?.technicians} onClose={() => setOpen(null)} />}
      {open?.kind === "missed" && <MissedVisitDialog visit={open.visit} people={c?.technicians} canRebook={canManage} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ToDo({ title, visits, children }: { title: string; visits: CalendarVisit[]; children: (v: CalendarVisit) => ReactNode }) {
  if (!visits.length) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-sm font-semibold">{title} ({visits.length})</h2>
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {visits.map((v) => (
          <li key={v.id} className="space-y-2 rounded-xl border border-warning/40 bg-card p-3">
            <p className="break-words text-sm">
              <Link to={`/admin/jobs/${v.id}`} className="font-medium hover:underline">{v.ref} {v.title}</Link>
              {v.customerName && <span className="text-muted-foreground"> · {v.customerName}</span>}
            </p>
            {children(v)}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Actions = { canMove: boolean; canMiss: (v: CalendarVisit) => boolean; open: (o: Open) => void };

function VisitActions({ v, canMove, canMiss, open }: { v: CalendarVisit } & Actions) {
  const planned = v.status === "open" || v.status === "scheduled";
  const miss = planned && !!v.scheduledStart && new Date(v.scheduledStart).getTime() < Date.now() && canMiss(v);
  if (!planned || (!canMove && !miss)) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {canMove && <Button size="sm" variant="outline" className="h-8 px-2 text-xs" aria-label={`Move ${v.ref}`} onClick={() => open({ kind: "move", visit: v })}>{v.scheduledStart ? "Move" : "Choose a time"}</Button>}
      {miss && <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" aria-label={`${v.ref} was missed`} onClick={() => open({ kind: "missed", visit: v })}>Missed</Button>}
    </div>
  );
}

function VisitCard({ v, showWho, ...actions }: { v: CalendarVisit; showWho: boolean } & Actions) {
  const start = v.scheduledStart!;
  const sameDay = !v.scheduledEnd || nairobiDay(v.scheduledEnd) === nairobiDay(start);
  return (
    <article className={cn("space-y-1 rounded-lg border border-border bg-background p-2 text-xs", v.status === "done" && "opacity-70", v.clashesWith.length > 0 && "border-danger/60")}>
      <p className="font-semibold">{sameDay ? `${timeText(start)}${v.scheduledEnd ? ` to ${timeText(v.scheduledEnd)}` : ""}` : windowText(start, v.scheduledEnd)}</p>
      <Link to={`/admin/jobs/${v.id}`} className="block break-words text-sm font-medium hover:underline">{v.title}</Link>
      <p className="break-words text-muted-foreground">{[v.ref, v.customerName, showWho ? (v.assigneeName ?? "Nobody yet") : null, v.status === "scheduled" || (showWho && v.status === "open") ? null : JOB_STATUS_LABEL[v.status]].filter(Boolean).join(" · ")}</p>
      {v.address && <p className="break-words text-muted-foreground">{v.address}</p>}
      {v.clashesWith.length > 0 && (
        <p className="flex gap-1 font-medium text-danger"><AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden /> Same time as {v.clashesWith.join(", ")}</p>
      )}
      {v.asked?.status === "waiting" && <p className="font-medium text-warning">Customer asked for another time</p>}
      <VisitActions v={v} {...actions} />
    </article>
  );
}
