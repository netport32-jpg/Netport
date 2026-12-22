import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpDown, Award, Download, HardHat, Search, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { DateRange, presetRange, type RangePreset } from "@/components/admin/reports/DateRange";
import { reportsApi, type TeamMember } from "@/lib/reports-api";
import { sortMembers, type SortKey } from "@/lib/team-sort";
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
            <EmptyState title="No active staff" description="Add your team under Team → Staff." />
          ) : (
            <TeamTable members={members} ranked={!solo} />
          )}

          <section className="rounded-xl border border-border bg-muted/40 p-4 text-sm">
            <p className="font-semibold">How customers rate your team</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              <li>After a ticket is resolved or a field visit is finished, the customer is asked to rate it in the app. That rating counts for whoever was assigned.</li>
              <li>
                Every staff member has a <b>staff number</b> and a short <b>review code</b>. Put them on their ID badge or job card; customers search
                by name, number or code under <b>Support → Rate someone who helped you</b> in the app, and people who served them recently are listed there.
              </li>
              <li>Each customer has one vote per person: rating someone again replaces the earlier rating, so asking a customer to rate five times changes nothing.</li>
              <li>A rating only counts if that person really served the customer: the app asked after a finished visit or ticket, or they handled a job or ticket for that customer in the last 30 days. Ratings by review code from anyone else are kept but not counted.</li>
              <li>Ratings given within 15 minutes of a technician closing the visit are marked “on the spot”. A high share of these is worth a look: the customer may have been asked to rate in front of them.</li>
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

const COLUMNS: { key: SortKey; label: string; title?: string; numeric?: boolean }[] = [
  { key: "name", label: "Name" },
  { key: "score", label: "Score", numeric: true, title: "Tickets + 2 × field jobs, adjusted by rating once they have 3+" },
  { key: "rating", label: "Rating", numeric: true },
  { key: "ticketsResolved", label: "Tickets", numeric: true, title: "Tickets resolved" },
  { key: "avgResolutionHours", label: "Avg time", numeric: true, title: "Average hours to resolve (lower is better)" },
  { key: "withinSla", label: "On target", numeric: true, title: "Tickets resolved within target time" },
  { key: "installs", label: "Installs", numeric: true },
  { key: "repairs", label: "Repairs", numeric: true, title: "Repairs, outages and maintenance visits" },
  { key: "jobsOnTime", label: "Jobs on time", numeric: true },
  { key: "openTickets", label: "Open now", numeric: true },
];
const PAGE = 25;

function TeamTable({ members, ranked }: { members: TeamMember[]; ranked: boolean }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "score", dir: "desc" });
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("all");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<TeamMember | null>(null);
  const rankOf = useMemo(() => new Map([...members].sort((a, b) => b.score - a.score).map((m, i) => [m.id, i + 1])), [members]);
  const depts = useMemo(() => [...new Set(members.map((m) => m.department ?? "Staff"))].sort(), [members]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const filtered = members.filter(
      (m) =>
        (dept === "all" || (m.department ?? "Staff") === dept) &&
        (!term || m.name.toLowerCase().includes(term) || String(m.staffNumber) === term.replace(/^no\.?\s*|^#/, "") || m.reviewCode.toLowerCase() === term),
    );
    return sortMembers(filtered, sort.key, sort.dir);
  }, [members, q, dept, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);

  const toggle = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: key === "name" || key === "avgResolutionHours" ? "asc" : "desc" }));

  const exportCsv = () => {
    const head = ["Rank", "Name", "Staff No.", "Department", "Score", "Rating", "Ratings", "Tickets resolved", "Avg hours", "Within target %", "Installs", "Repairs", "Jobs on time %", "Open tickets"];
    const body = rows.map((m) => [rankOf.get(m.id), m.name, m.staffNumber, m.department ?? "", m.score, m.rating ?? "", m.ratings, m.ticketsResolved, m.avgResolutionHours ?? "", m.withinSla ?? "", m.installs, m.repairs, m.jobsOnTime ?? "", m.openTickets]);
    const csv = [head, ...body].map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `team-performance-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const fmt = (m: TeamMember, k: SortKey) => {
    switch (k) {
      case "rating":
        return m.rating === null ? "—" : `${m.rating.toFixed(1)} (${nf(m.ratings)})`;
      case "avgResolutionHours":
        return m.avgResolutionHours === null ? "—" : `${m.avgResolutionHours} h`;
      case "withinSla":
      case "jobsOnTime":
        return m[k] === null ? "—" : `${m[k]}%`;
      default:
        return nf(m[k] as number);
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} placeholder="Search name, staff number or code" className="pl-9" aria-label="Search team" />
        </div>
        <select
          aria-label="Department"
          className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          value={dept}
          onChange={(e) => (setDept(e.target.value), setPage(1))}
        >
          <option value="all">All departments</option>
          {depts.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
        <select
          aria-label="Sort by"
          className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          value={`${sort.key}:${sort.dir}`}
          onChange={(e) => {
            const [key, dir] = e.target.value.split(":") as [SortKey, "asc" | "desc"];
            setSort({ key, dir });
          }}
        >
          <option value="score:desc">Top performers first</option>
          <option value="score:asc">Lowest performers first</option>
          <option value="rating:desc">Highest rated</option>
          <option value="rating:asc">Lowest rated</option>
          <option value="ticketsResolved:desc">Most tickets resolved</option>
          <option value="installs:desc">Most installs</option>
          <option value="avgResolutionHours:asc">Fastest to resolve</option>
          <option value="openTickets:desc">Most open tickets</option>
          <option value="name:asc">Name A–Z</option>
        </select>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!rows.length}>
          <Download className="mr-1 h-4 w-4" /> Export CSV
        </Button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[960px] text-sm">
          <thead className="bg-surface-sunken text-xs">
            <tr>
              {ranked && <th className="px-3 py-2 text-left font-medium">#</th>}
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" className={`px-3 py-2 font-medium ${c.numeric ? "text-right" : "text-left"}`} aria-sort={sort.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => toggle(c.key)} title={c.title} className={`inline-flex items-center gap-1 hover:text-foreground ${c.numeric ? "flex-row-reverse" : ""}`}>
                    {c.label}
                    {sort.key === c.key ? (sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : <ArrowUpDown className="h-3 w-3 opacity-40" />}
                  </button>
                </th>
              ))}
              <th className="px-3 py-2"><span className="sr-only">Details</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={COLUMNS.length + 2} className="px-3 py-8 text-center text-muted-foreground">Nobody matches.</td>
              </tr>
            ) : (
              shown.map((m) => (
                <tr key={m.id} className="cursor-pointer border-t border-border hover:bg-accent/50" onClick={() => setOpen(m)}>
                  {ranked && <td className="px-3 py-2 tabular-nums text-muted-foreground">{rankOf.get(m.id)}</td>}
                  <td className="px-3 py-2">
                    <span className="font-medium">{m.name}</span>
                    {m.fieldOnly && <HardHat className="ml-1 inline h-3 w-3 text-muted-foreground" aria-label="Field member" />}
                    <span className="block text-xs text-muted-foreground">{m.department ?? "Staff"} · No. {m.staffNumber}</span>
                  </td>
                  {COLUMNS.slice(1).map((c) => (
                    <td key={c.key} className="px-3 py-2 text-right tabular-nums">
                      {c.key === "rating" && m.rating !== null && <Star className="mr-1 inline h-3 w-3 fill-signal text-signal" aria-hidden />}
                      {fmt(m, c.key)}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-right">
                    <Button variant="ghost" size="sm" onClick={(e) => (e.stopPropagation(), setOpen(m))}>View</Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{rows.length} people · page {Math.min(page, pages)} of {pages}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</Button>
            <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </div>
        </div>
      )}

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          {open && <PersonDetails m={open} rank={ranked ? rankOf.get(open.id) ?? null : null} />}
        </SheetContent>
      </Sheet>
    </section>
  );
}

function PersonDetails({ m, rank }: { m: TeamMember; rank: number | null }) {
  const facts: [string, string][] = [
    ["Score", String(m.score)],
    ["Tickets resolved", nf(m.ticketsResolved)],
    ["Average time to resolve", m.avgResolutionHours === null ? "—" : `${m.avgResolutionHours} h`],
    ["Within target time", m.withinSla === null ? "—" : `${m.withinSla}%`],
    ["Field jobs done", nf(m.jobsDone)],
    ["Installs", nf(m.installs)],
    ["Repairs and visits", nf(m.repairs)],
    ["Jobs on time", m.jobsOnTime === null ? "—" : `${m.jobsOnTime}%`],
    ["Open tickets now", nf(m.openTickets)],
  ];
  return (
    <>
      <SheetHeader>
        <SheetTitle>
          {rank !== null && <span className="mr-2 text-muted-foreground">#{rank}</span>}
          {m.name}
        </SheetTitle>
        <SheetDescription>
          {m.department ?? "Staff"} · Staff No. {m.staffNumber} · review code <span className="font-mono font-semibold">{m.reviewCode}</span>
          {m.fieldOnly && " · field member (no sign-in)"}
        </SheetDescription>
      </SheetHeader>
      <div className="mt-4 rounded-lg border border-border p-3">
        {m.rating === null ? (
          <p className="text-sm text-muted-foreground">No ratings for these dates.</p>
        ) : (
          <p className="flex items-center gap-2 text-lg font-semibold" aria-label={`Rated ${m.rating} out of 5`}>
            <Star className="h-5 w-5 fill-signal text-signal" aria-hidden /> {m.rating.toFixed(1)}
            <span className="text-sm font-normal text-muted-foreground">from {nf(m.ratings)} customer{m.ratings === 1 ? "" : "s"}</span>
          </p>
        )}
        {(m.onSpotRatings ?? 0) > 0 && m.ratings > 0 && (
          <p className={`mt-1 text-xs ${(m.onSpotRatings ?? 0) / m.ratings >= 0.6 && m.ratings >= 5 ? "font-medium text-warning" : "text-muted-foreground"}`}>
            {Math.round(((m.onSpotRatings ?? 0) / m.ratings) * 100)}% given on the spot (within 15 minutes of closing a visit)
          </p>
        )}
        {(m.unverifiedRatings ?? 0) > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            {nf(m.unverifiedRatings ?? 0)} not counted: from customers they had not served
          </p>
        )}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-6 text-sm font-semibold">What customers said</h3>
      {m.comments.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">No comments for these dates.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {m.comments.map((c) => (
            <li key={c.at} className="rounded-lg bg-muted/50 p-2 text-sm">
              <span className="font-semibold">{c.rating ? `${c.rating}★ ` : ""}</span>“{c.comment}”
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
