import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, ChevronLeft, ChevronRight, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorMessage } from "@/lib/api";
import { showDay } from "@/lib/connection-requests-api";
import { MOVE_STATUS, MOVES_KEY, movesApi, type HouseMove, type MoveStage } from "@/lib/moves-api";

const LIMIT = 25;
const STAGES: MoveStage[] = ["open", "new", "offered", "accepted", "booked", "done", "not_covered", "cancelled", "all"];
const stageLabel = (s: MoveStage) => (s === "open" ? "All open" : s === "all" ? "All" : MOVE_STATUS[s].label);

export const MoveBadge = ({ move }: { move: HouseMove }) => <StatusBadge status={move.status} label={MOVE_STATUS[move.status].label} tone={MOVE_STATUS[move.status].tone} />;
export const feeText = (m: HouseMove) => (m.feeKes == null ? "No price yet" : m.feeKes === 0 ? "Free" : <><Money amount={m.feeKes} /> {m.feePaid ? "· paid" : m.status === "accepted" || m.status === "booked" ? "· not paid" : ""}</>);

/** Customers moving house, oldest first while open. */
export function MovesList({ search, page, onPage, onOpen }: { search: string; page: number; onPage: (n: number) => void; onOpen: (m: HouseMove) => void }) {
  const [stage, setStage] = useState<MoveStage>("open");
  const q = useQuery({
    queryKey: [...MOVES_KEY, "list", { stage, search, page }],
    queryFn: () => movesApi.page({ status: stage, search: search || undefined, page, limit: LIMIT }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const rows = q.data?.data ?? [];
  const meta = q.data?.meta;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Label htmlFor="move-stage" className="text-sm">Show</Label>
        <Select value={stage} onValueChange={(v) => (setStage(v as MoveStage), onPage(1))}>
          <SelectTrigger id="move-stage" className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>{STAGES.map((s) => <SelectItem key={s} value={s}>{stageLabel(s)}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {q.isLoading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading moves">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>
      ) : q.isError && !q.data ? (
        <EmptyState icon={AlertTriangle} title="Couldn't load the moves" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => void q.refetch()}>Try again</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState icon={Truck} title={search || stage !== "open" ? "No moves match" : "Nobody is moving"} description={search || stage !== "open" ? "Choose another stage or clear the search." : "When a customer taps I'm moving in the app, it shows up here."} />
      ) : (
        <ul className="grid gap-2">
          {rows.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => onOpen(m)} className="grid w-full gap-x-4 gap-y-1 rounded-xl border border-border bg-card p-4 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto]">
                <span className="min-w-0 break-words font-medium">{m.customer.fullName} <span className="font-mono text-xs font-normal text-muted-foreground">{m.customer.accountNumber}</span></span>
                <span><MoveBadge move={m} /></span>
                <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
                  {m.from.area ?? "Area not set"} <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-label="to" /> <span className="text-foreground">{m.area}</span>
                </span>
                <span className="text-sm text-muted-foreground">{showDay(m.moveDate)} · {feeText(m)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {meta && (meta.page > 1 || meta.hasMore) && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="num">{meta.total} in all</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}><ChevronLeft aria-hidden /> Previous</Button>
            <Button variant="outline" size="sm" disabled={!meta.hasMore} onClick={() => onPage(meta.page + 1)}>Next <ChevronRight aria-hidden /></Button>
          </div>
        </div>
      )}
    </div>
  );
}
