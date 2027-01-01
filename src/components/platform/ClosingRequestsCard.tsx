import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { closingApi, type ClosingRequest } from "@/lib/closing-api";
import { formatDate } from "@/lib/format";

/** ISPs whose owner asked to close. Hidden when there are none. Deleting stays a separate step below. */
export function ClosingRequestsCard({ canReopen }: { canReopen: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["plat", "closing"], queryFn: closingApi.list });
  const reopen = useMutation({
    mutationFn: (r: ClosingRequest) => closingApi.reopen(r.id),
    onSuccess: (_, r) => {
      toast({ title: `${r.tenantName} is open again` });
      void qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: (e) => toast({ title: "Couldn't open it again", description: errorMessage(e), variant: "destructive" }),
  });
  if (q.error) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-4 text-sm">
        <span className="text-danger">{errorMessage(q.error, "Couldn't load accounts being closed.")}</span>
        <Button size="sm" variant="outline" onClick={() => void q.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  const open = (q.data ?? []).filter((r) => r.status === "waiting" || r.status === "closed");
  if (!open.length) return null;
  return (
    <section className="rounded-xl border border-warning/40 bg-card shadow-xs" aria-labelledby="closing-title">
      <div className="border-b border-border px-5 py-3">
        <h2 id="closing-title" className="font-semibold">
          Accounts being closed
        </h2>
        <p className="text-xs text-muted-foreground">The owner asked for this. Nothing is deleted by itself: deleting a closed ISP is your own decision, once the law allows it.</p>
      </div>
      <ul className="divide-y divide-border">
        {open.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
            <div className="min-w-[14rem] flex-1">
              <p className="font-medium">
                {r.tenantName}{" "}
                <span className="font-normal text-muted-foreground">{r.status === "waiting" ? `closes ${formatDate(r.closesAt)}` : `closed ${formatDate(r.endedAt ?? r.closesAt)}, data download promised until ${formatDate(r.exportUntil)}`}</span>
              </p>
              <p className="break-words text-xs text-muted-foreground">
                Asked by {r.requestedBy} on {formatDate(r.requestedAt)} · {r.ownerPhone} · {r.ownerEmail}
                {r.reason ? ` · "${r.reason}"` : ""}
              </p>
            </div>
            {r.status === "closed" && canReopen && (
              <Button size="sm" variant="outline" disabled={reopen.isPending} onClick={() => reopen.mutate(r)}>
                Open again
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
