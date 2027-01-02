import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Truck } from "lucide-react";
import { isOpenMove, MY_MOVE_KEY, myMoveApi } from "@/lib/moves-api";
import { moveHeadline } from "./move-words";

/** On the home screen only while a move is open. */
export function MoveCard() {
  const { data } = useQuery({ queryKey: MY_MOVE_KEY, queryFn: myMoveApi.get, staleTime: 30_000 });
  const m = data?.move;
  if (!m || !isOpenMove(m)) return null;
  const act = m.status === "offered" || (m.status === "accepted" && !!m.invoiceId);
  return (
    <Link to="/app/moving" className={`flex items-center gap-3 rounded-xl border p-4 transition-colors hover:bg-accent ${act ? "border-primary bg-primary-soft" : "border-border bg-card"}`}>
      <Truck className="h-5 w-5 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 text-sm">
        <span className="block font-semibold">{moveHeadline(m)}</span>
        <span className="block truncate text-muted-foreground">Moving to {m.area}</span>
      </span>
      <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}
