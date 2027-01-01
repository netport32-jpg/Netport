import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { kesText, MESSAGES_KEY, messagesApi } from "@/lib/messages-api";
import { cn } from "@/lib/utils";
import { Pager } from "./Pager";

const REASON: Record<string, string> = {
  topup: "Added by NetPort",
  mpesa_topup: "Top-up",
  otp: "Sign-in code",
  password_reset: "Password reset",
  lifecycle: "Notice to a customer",
  broadcast: "Message you sent",
  marketing: "Offer",
  refund: "Given back: the message could not be sent",
  adjustment: "Correction by NetPort",
  conversion: "Balance changed from SMS to shillings",
};

/** Every amount in and out, with the balance after it. */
export function WalletEntries() {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: [...MESSAGES_KEY, "entries", page], queryFn: () => messagesApi.entries({ page, limit: 25 }), placeholderData: keepPreviousData });
  if (q.isLoading) return <Skeleton className="h-64 w-full rounded-xl" aria-label="Loading top-ups and charges" />;
  if (q.isError || !q.data) return <EmptyState title="Could not load this list" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />;
  if (q.data.data.length === 0) return <EmptyState icon={Wallet} title="Nothing yet" description="Top-ups and the cost of each message show here." />;
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label="Top-ups and charges">
        {q.data.data.map((e) => {
          const plus = e.direction === "credit";
          return (
            <li key={e.id} className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">{REASON[e.reason] ?? "Message"}</p>
                {e.note && e.note !== REASON[e.reason] && <p className="break-words text-sm text-muted-foreground">{e.note}</p>}
                <p className="text-xs text-muted-foreground">{formatDate(e.createdAt, { dateStyle: "medium", timeStyle: "short" })}{!plus && e.parts > 1 ? ` · as long as ${e.parts} SMS` : ""}</p>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <p className={cn("text-sm font-semibold", plus && "text-success")}>{plus ? "+" : "-"}{kesText(e.amountKes)}</p>
                {e.balanceAfterKes !== null && <p className="text-xs text-muted-foreground">Balance {kesText(e.balanceAfterKes)}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      <Pager meta={q.data.meta} onPage={setPage} />
    </div>
  );
}
