import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Award, Star } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { DateRange, presetRange, type RangePreset } from "@/components/admin/reports/DateRange";
import { reportsApi, type TeamMember } from "@/lib/reports-api";
import { errorMessage } from "@/lib/api";

const nf = (n: number) => n.toLocaleString("en-KE");

/**
 * Reports → Team performance. Work done (tickets, installs, repairs) and what customers said
 * about it, per person. Ratings come from the review after a ticket or visit, or from customers
 * typing the person's review code in the app.
 */
export default function AdminTeamPage() {
  const [preset, setPreset] = useState<RangePreset>("month");
  const [range, setRange] = useState(presetRange("month"));
  const { data, isLoading, error } = useQuery({
    queryKey: ["reports", "team", range],
    queryFn: () => reportsApi.team(range),
    placeholderData: (prev) => prev,
  });

  const members = [...(data?.members ?? [])].sort((a, b) => b.score - a.score);
  const solo = members.length <= 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Team performance</h1>
        <p className="text-sm text-muted-foreground">
          Who resolved tickets, installed and fixed connections, and how customers rated them.
        </p>
      </header>

      <section className="rounded-xl border border-border bg-card p-4">
        <DateRange
          preset={preset}
          from={range.from}
          to={range.to}
          onChange={(v) => {
            setPreset(v.preset);
            setRange({ from: v.from, to: v.to });
          }}
        />
      </section>

      {error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(error)}</p>}
      {isLoading || !data ? (
        <Skeleton className="h-96 w-full rounded-xl" />
      ) : (
        <>
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Total label="Tickets resolved" value={data.totals.ticketsResolved} />
            <Total label="Field jobs done" value={data.totals.jobsDone} />
            <Total label="New connections installed" value={data.totals.installs} />
            <Total label="Customer ratings" value={data.totals.ratings} />
          </section>

          {data.standout && !solo && (
            <section className="flex items-start gap-4 rounded-xl border-2 border-signal bg-card p-5">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-signal text-signal-foreground">
                <Award className="h-6 w-6" aria-hidden />
              </span>
              <div>
                <p className="text-sm text-muted-foreground">Standout for these dates</p>
                <p className="text-xl font-semibold">{data.standout.name}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Most work done, weighted by customer ratings: each ticket counts 1, each field job 2, adjusted by their average rating once
                  they have three or more.
                </p>
              </div>
            </section>
          )}

          {members.length === 0 ? (
            <EmptyState title="No active staff" description="Invite your team under Team → Staff." />
          ) : (
            <ul className="grid gap-4 lg:grid-cols-2">
              {members.map((m, i) => (
                <Person key={m.id} m={m} rank={solo ? null : i + 1} />
              ))}
            </ul>
          )}

          <section className="rounded-xl border border-border bg-muted/40 p-4 text-sm">
            <p className="font-semibold">How customers rate your team</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              <li>After a ticket is resolved or a field visit is finished, the customer is asked to rate it in the app. That rating counts for whoever was assigned.</li>
              <li>
                Every staff member has a short <b>review code</b> (shown on their card). Put it on their ID badge or job card; customers enter it
                under <b>Support → Rate someone who helped you</b> in the app.
              </li>
              <li>A customer can rate the same person once a week, so ratings can't be stuffed.</li>
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

function Total({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{nf(value)}</p>
    </div>
  );
}

function Person({ m, rank }: { m: TeamMember; rank: number | null }) {
  const facts: [string, string][] = [
    ["Tickets resolved", nf(m.ticketsResolved)],
    ["Average time to resolve", m.avgResolutionHours === null ? "—" : `${m.avgResolutionHours} h`],
    ["Within target time", m.withinSla === null ? "—" : `${m.withinSla}%`],
    ["Installs", nf(m.installs)],
    ["Repairs and visits", nf(m.repairs)],
    ["Jobs on time", m.jobsOnTime === null ? "—" : `${m.jobsOnTime}%`],
    ["Open tickets now", nf(m.openTickets)],
  ];
  return (
    <li className="rounded-xl border border-border bg-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold">
            {rank !== null && <span className="mr-2 text-muted-foreground">#{rank}</span>}
            {m.name}
          </p>
          <p className="text-sm text-muted-foreground">
            {m.department ?? "Staff"} · No. <span className="tabular-nums">{m.staffNumber}</span> · review code <span className="font-mono font-semibold text-foreground">{m.reviewCode}</span>
          </p>
        </div>
        <div className="text-right">
          {m.rating === null ? (
            <p className="text-sm text-muted-foreground">No ratings yet</p>
          ) : (
            <>
              <p className="flex items-center justify-end gap-1 text-lg font-semibold" aria-label={`Rated ${m.rating} out of 5`}>
                <Star className="h-4 w-4 fill-signal text-signal" aria-hidden /> {m.rating.toFixed(1)}
              </p>
              <p className="text-xs text-muted-foreground">{nf(m.ratings)} ratings</p>
            </>
          )}
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {m.comments.length > 0 && (
        <ul className="mt-4 space-y-2 border-t border-border pt-3">
          {m.comments.map((c) => (
            <li key={c.at} className="text-sm">
              <span className="font-semibold">{c.rating ? `${c.rating}★ ` : ""}</span>“{c.comment}”
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
