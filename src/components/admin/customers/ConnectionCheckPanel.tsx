import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { connectionCheckApi } from "@/lib/connection-check";
import { timeText } from "@/lib/visit-times";

/** The same answer the customer sees in the app, so that both talk about the same thing. */
export function ConnectionCheckPanel({ customerId }: { customerId: string }) {
  const q = useQuery({ queryKey: ["admin", "connection-check", customerId], queryFn: () => connectionCheckApi.forCustomer(customerId), refetchInterval: 60_000 });
  return (
    <section aria-label="Connection check" className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">What the customer sees when they ask "Why am I offline?"</p>
          {q.isLoading ? (
            <Skeleton className="mt-2 h-10 w-64 max-w-full" />
          ) : q.data ? (
            <>
              <p className="mt-1 font-medium">{q.data.title}</p>
              <p className="break-words text-sm text-muted-foreground">{q.data.finding}</p>
              <p className="mt-1 text-xs text-muted-foreground">Checked at {timeText(q.data.checkedAt)}</p>
            </>
          ) : (
            <p className="mt-1 text-sm text-danger">{errorMessage(q.error)}</p>
          )}
        </div>
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => q.refetch()} disabled={q.isFetching}>Check again</Button>
      </div>
    </section>
  );
}
