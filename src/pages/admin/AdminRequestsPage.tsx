import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, ChevronRight, MapPinOff, Plus, Search, Settings2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AddRequestDialog } from "@/components/admin/requests/RequestDialogs";
import { MoveSheet } from "@/components/admin/requests/MoveSheet";
import { MovesList } from "@/components/admin/requests/MovesList";
import { ContactLinks, RequestSheet, StageBadge } from "@/components/admin/requests/RequestSheet";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { useIsMobile } from "@/hooks/use-mobile";
import { errorMessage } from "@/lib/api";
import {
  REQUESTS_KEY,
  connectionRequestsApi,
  isWaiting,
  requestSummaryKey,
  showDay,
  waitedFor,
  type ConnectionRequest,
  type RequestStage,
  type RequestSummary,
} from "@/lib/connection-requests-api";
import { MOVES_KEY, movesApi } from "@/lib/moves-api";
import { formatDate, urlEnum } from "@/lib/format";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 25;

const STAGES: { id: RequestStage; label: string; count?: (s: RequestSummary) => number }[] = [
  { id: "open", label: "All open", count: (s) => s.new + s.contacted + s.booked + s.installed },
  { id: "new", label: "New", count: (s) => s.new },
  { id: "contacted", label: "Called", count: (s) => s.contacted },
  { id: "booked", label: "Booked", count: (s) => s.booked },
  { id: "installed", label: "Installed", count: (s) => s.installed },
  { id: "no_coverage", label: "No coverage", count: (s) => s.noCoverage },
  { id: "connected", label: "Connected" },
  { id: "cancelled", label: "Cancelled" },
];

/**
 * New requests: people who asked to be connected, from the first call to the first payment.
 * They come from the website form, a customer's invite, or are added here by staff.
 */
export default function AdminRequestsPage() {
  const { can } = useAdminPermissions();
  const isMobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const raw = urlEnum<RequestStage>(params.get("stage"), "open");
  const moving = params.get("stage") === "moves";
  const strip = useRef<HTMLDivElement>(null);
  // The last tab is off screen on a phone: bring it into view when someone arrives by link.
  useEffect(() => {
    if (moving && strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [moving]);
  const stage = STAGES.some((s) => s.id === raw) ? raw : "open";
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const next = q.trim();
    if (next === search) return;
    const t = setTimeout(() => {
      setSearch(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q, search]);

  const setParam = (k: "stage" | "id" | "move", v: string | null) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const goTo = (s: RequestStage) => {
    setParam("stage", s === "open" ? null : s);
    setPage(1);
  };

  const summary = useQuery({ queryKey: requestSummaryKey, queryFn: connectionRequestsApi.summary, refetchInterval: 30_000 });
  const list = useQuery({
    queryKey: [...REQUESTS_KEY, "list", { stage, search, page }],
    queryFn: () => connectionRequestsApi.page({ status: stage, search: search || undefined, page, limit: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    enabled: !moving,
  });
  const moves = useQuery({ queryKey: [...MOVES_KEY, "open-count"], queryFn: () => movesApi.page({ status: "open", limit: 1 }), refetchInterval: 30_000 });
  const openMoves = moves.data?.meta?.total ?? 0;
  const rows = list.data?.data ?? [];
  const meta = list.data?.meta;
  // The last person on the last page moved on: go back to where people are.
  const emptyPage = page > 1 && !!list.data && !list.isPlaceholderData && rows.length === 0;
  useEffect(() => {
    if (emptyPage) setPage(1);
  }, [emptyPage]);
  const late = summary.data?.waitingTooLong ?? 0;
  const open = (r: ConnectionRequest) => setParam("id", r.id);
  const filtered = !!search || stage !== "open";

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">New requests</h1>
          <p className="text-sm text-muted-foreground">People who want to be connected, and customers who are moving house. Check coverage, then book the visit.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can("settings.rules") && (
            <Button asChild variant="outline">
              <Link to="/admin/settings?tab=rules">
                <Settings2 aria-hidden /> Form link and settings
              </Link>
            </Button>
          )}
          {can("requests.manage") && (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Add request
            </Button>
          )}
        </div>
      </header>

      {late > 0 && (
        <p role="status" className="flex items-center gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm font-medium text-warning">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          {late === 1 ? "1 person has waited too long for a call." : `${late} people have waited too long for a call.`}
        </p>
      )}

      <div className="space-y-3">
        <div ref={strip} className="-mx-1 overflow-x-auto px-1 pb-1">
          <Tabs value={moving ? "moves" : stage} onValueChange={(v) => (v === "moves" ? (setParam("stage", v), setPage(1)) : goTo(v as RequestStage))}>
            <TabsList aria-label="Stage">
              {STAGES.map((s) => {
                const n = summary.data && s.count ? s.count(summary.data) : 0;
                return (
                  <TabsTrigger key={s.id} value={s.id}>
                    {s.label}
                    {n > 0 && <span className="num text-xs text-muted-foreground">{n}</span>}
                  </TabsTrigger>
                );
              })}
              <TabsTrigger value="moves">
                Moving house
                {openMoves > 0 && <span className="num text-xs text-muted-foreground">{openMoves}</span>}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input type="search" aria-label="Search requests" value={q} onChange={(e) => setQ(e.target.value)} placeholder={moving ? "Name, phone, new area or MOVE number" : "Name, phone, area or REQ number"} className="pl-9" />
        </div>
      </div>

      {moving ? (
        <MovesList search={search} page={page} onPage={setPage} onOpen={(m) => setParam("move", m.id)} />
      ) : list.isLoading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading requests">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-14 rounded-lg" />
          ))}
        </div>
      ) : list.isError && !list.data ? (
        <EmptyState
          icon={AlertTriangle}
          title="Couldn't load the requests"
          description={errorMessage(list.error)}
          action={<Button variant="outline" onClick={() => void list.refetch()}>Try again</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={UserPlus}
          title={filtered ? "No requests match" : "Nobody is waiting"}
          description={filtered ? "Choose another stage or clear the search." : "People who ask through your website form or a friend's invite show up here."}
          action={
            filtered ? (
              <Button
                variant="outline"
                onClick={() => {
                  setQ("");
                  setSearch("");
                  goTo("open");
                }}
              >
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : isMobile ? (
        <ul className="grid gap-2">
          {rows.map((r) => (
            <li key={r.id} className={cn("rounded-xl border bg-card p-4", r.waitingTooLong ? "border-warning" : "border-border")}>
              <button type="button" onClick={() => open(r)} className="block w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0 font-medium">{r.fullName}</span>
                  <StageBadge request={r} />
                </span>
                <span className="mt-1 block text-sm text-muted-foreground">
                  {r.area} · <PlanText r={r} />
                </span>
                <span className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <span className="font-mono">{r.ref}</span>
                  {r.referrer && <span>Invited by {r.referrer.name}</span>}
                  {r.preferredDate && <span>Prefers {showDay(r.preferredDate)}</span>}
                </span>
              </button>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-sm">
                <ContactLinks phone={r.phone} name={r.fullName} />
                <Waited r={r} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Person</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Package</TableHead>
                <TableHead>Area</TableHead>
                <TableHead className="hidden lg:table-cell">Prefers</TableHead>
                <TableHead>Stage</TableHead>
                <TableHead>Waiting</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="py-2">
                    <button type="button" onClick={() => open(r)} className="rounded text-left font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {r.fullName}
                    </button>
                    <span className="block text-xs text-muted-foreground">
                      <span className="font-mono">{r.ref}</span>
                      {r.referrer && ` · invited by ${r.referrer.name}`}
                    </span>
                  </TableCell>
                  <TableCell className="py-2"><ContactLinks phone={r.phone} name={r.fullName} /></TableCell>
                  <TableCell className="py-2"><PlanText r={r} /></TableCell>
                  <TableCell className="py-2">{r.area}</TableCell>
                  <TableCell className="num hidden whitespace-nowrap py-2 lg:table-cell">{r.preferredDate ? showDay(r.preferredDate) : "Any day"}</TableCell>
                  <TableCell className="py-2"><StageBadge request={r} /></TableCell>
                  <TableCell className="py-2"><Waited r={r} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {!moving && meta && meta.total > 0 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="num">
            {(meta.page - 1) * meta.limit + 1} to {Math.min(meta.page * meta.limit, meta.total)} of {meta.total}
          </span>
          {(meta.page > 1 || meta.hasMore) && (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={meta.page <= 1} onClick={() => setPage(meta.page - 1)}>
                <ChevronLeft aria-hidden /> Previous
              </Button>
              <Button variant="outline" size="sm" disabled={!meta.hasMore} onClick={() => setPage(meta.page + 1)}>
                Next <ChevronRight aria-hidden />
              </Button>
            </div>
          )}
        </div>
      )}

      {!moving && !!summary.data?.noCoverageAreas.length && (
        <section aria-labelledby="no-coverage-title" className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <h2 id="no-coverage-title" className="flex items-center gap-2 text-base font-semibold">
            <MapPinOff className="h-4 w-4 text-muted-foreground" aria-hidden /> Areas without coverage
          </h2>
          <p className="text-sm text-muted-foreground">Where people asked for you and you couldn't reach them. The most asked for comes first.</p>
          <ol className="mt-3 divide-y divide-border">
            {summary.data.noCoverageAreas.map((a) => (
              <li key={a.area}>
                <button
                  type="button"
                  onClick={() => {
                    setQ(a.area);
                    setSearch(a.area);
                    goTo("no_coverage");
                  }}
                  className="flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:underline"
                >
                  <span>{a.area}</span>
                  <span className="num text-muted-foreground">{a.count === 1 ? "1 person" : `${a.count} people`}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}

      <MoveSheet id={params.get("move")} onClose={() => setParam("move", null)} />
      <RequestSheet id={params.get("id")} onClose={() => setParam("id", null)} />
      {adding && (
        <AddRequestDialog
          onClose={() => setAdding(false)}
          onAdded={(r) => {
            setAdding(false);
            open(r);
          }}
        />
      )}
    </div>
  );
}

function PlanText({ r }: { r: ConnectionRequest }) {
  if (!r.plan) return <span className="text-muted-foreground">No package yet</span>;
  return (
    <>
      {r.plan.name} · <Money amount={r.plan.price} />
    </>
  );
}

function Waited({ r }: { r: ConnectionRequest }) {
  if (!isWaiting(r) || r.status === "no_coverage") return <span className="num whitespace-nowrap text-xs text-muted-foreground">{formatDate(r.createdAt)}</span>;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1.5 text-sm", r.waitingTooLong ? "font-medium text-warning" : "text-muted-foreground")} title={formatDate(r.createdAt, { dateStyle: "medium", timeStyle: "short" })}>
      <span className="num whitespace-nowrap">{waitedFor(r.createdAt)}</span>
      {r.waitingTooLong && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-warning-soft px-1.5 py-0.5 text-xs">
          <AlertTriangle className="h-3 w-3" aria-hidden /> Too long
        </span>
      )}
    </span>
  );
}
