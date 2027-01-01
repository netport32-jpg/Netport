import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ui/empty-state";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { controlApi, type Approval } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";

const kes = (n: number) => `KES ${n.toLocaleString("en-KE")}`;
/** "+3 days", "+KES 6,000" or "KES 6,000 off". */
const asked = (a: Approval) => (a.amountKes === null ? `+${a.duration}` : a.amountKes > 0 ? `+${kes(a.amountKes)} credit` : `${kes(-a.amountKes)} credit off`);

const REASONS: Record<string, string> = { goodwill: "Goodwill", outage: "Outage", promo: "Promotion", correction: "Correction" };

/** Maker-checker inbox (MASTER_PLAN §23): someone other than the requester decides. An owner who works alone may approve their own credit after confirming it is them; the server decides. */
export default function AdminApprovalsPage() {
  const { session, can } = useAdminPermissions();
  const [tab, setTab] = useState<"requested" | "all">("requested");
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["approvals", tab], queryFn: () => controlApi.approvals(tab), refetchInterval: 30_000 });
  const limit = useQuery({ queryKey: ["approvals", "credit-limit"], queryFn: controlApi.creditLimit, enabled: can("payments.approve") });
  const isOwner = !!limit.data?.canChange;
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["approvals"] });
    void qc.invalidateQueries({ queryKey: ["dashboard", "today"] });
    void qc.invalidateQueries({ queryKey: ["admin", "customer"] });
  };
  const decide = useMutation({
    mutationFn: ({ a, action }: { a: Approval; action: "approve" | "reject" | "cancel" }): Promise<{ status: Approval["status"] }> =>
      action === "approve" ? controlApi.approve(a.id) : action === "reject" ? controlApi.reject(a.id) : controlApi.cancelApproval(a.id),
    onSuccess: (r, v) => {
      toast.success(r.status === "approved" ? `Approved: ${asked(v.a)} for ${v.a.customerName ?? "the customer"}` : r.status === "rejected" ? "Request declined" : "Request withdrawn");
      done();
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      done();
    },
  });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Approvals</h1>
          <p className="text-sm text-muted-foreground">Extra time or credit above what one person may give alone. Someone else decides. Requests end after 3 days.</p>
        </div>
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList>
            <TabsTrigger value="requested">Waiting</TabsTrigger>
            <TabsTrigger value="all">History</TabsTrigger>
          </TabsList>
        </Tabs>
      </header>
      {can("payments.approve") && <CreditLimitCard />}
      {list.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : list.error ? (
        <div role="alert" className="space-y-3 text-sm">
          <p className="text-danger">{errorMessage(list.error)}</p>
          <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      ) : !list.data?.length ? (
        <EmptyState title={tab === "requested" ? "Nothing waiting" : "No requests yet"} description="When someone wants to give more time or credit than they may alone, it shows up here." />
      ) : (
        <ul className="divide-y rounded-xl border bg-card shadow-xs">
          {list.data.map((a) => {
            const mine = a.requestedById === session?.user.id;
            const busy = decide.isPending && decide.variables?.a.id === a.id;
            return (
              <li key={a.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <div className="min-w-[14rem] flex-1">
                  <p className="text-sm font-medium">
                    {asked(a)} for{" "}
                    {a.customerId ? (
                      <Link to={`/admin/customers/${a.customerId}`} className="hover:underline">
                        {a.customerName}
                      </Link>
                    ) : (
                      "a deleted customer"
                    )}{" "}
                    <span className="text-muted-foreground">({a.accountNumber})</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {a.kind === "credit" ? "Credit" : (REASONS[a.reason] ?? a.reason)}
                    {a.note ? ` · "${a.note}"` : ""} · asked by {mine ? "you" : (a.requestedBy ?? "someone")} {relativeTime(a.createdAt)}
                  </p>
                  {a.status !== "requested" && (
                    <p className="mt-1 text-xs">
                      <span className="font-medium capitalize">{a.status}</span>
                      {a.decidedBy ? ` by ${a.decidedBy}` : ""}
                      {a.decidedAt ? ` on ${formatDate(a.decidedAt)}` : ""}
                      {a.decisionNote ? ` · "${a.decisionNote}"` : ""}
                    </p>
                  )}
                </div>
                {a.status === "requested" &&
                  (mine ? (
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide.mutate({ a, action: "cancel" })}>
                        Withdraw
                      </Button>
                      {a.kind === "credit" && isOwner && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => decide.mutate({ a, action: "approve" })}>
                          Approve it myself
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => decide.mutate({ a, action: "reject" })}>
                        <X className="mr-1 h-4 w-4" /> Decline
                      </Button>
                      <Button size="sm" disabled={busy} onClick={() => decide.mutate({ a, action: "approve" })}>
                        {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />} Approve
                      </Button>
                    </div>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** How much credit one person may give or take off by hand in a day. The owner sets it. */
function CreditLimitCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["approvals", "credit-limit"], queryFn: controlApi.creditLimit });
  const [value, setValue] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (n: number) => controlApi.setCreditLimit(n),
    onSuccess: () => {
      toast.success("Saved");
      setValue(null);
      void qc.invalidateQueries({ queryKey: ["approvals", "credit-limit"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!q.data) return null;
  const n = Number(value);
  const ok = value !== null && value.trim() !== "" && Number.isInteger(n) && n >= 0 && n <= 1_000_000 && n !== q.data.limitKes;
  return (
    <section className="rounded-xl border bg-card p-4 text-sm shadow-xs" aria-label="Credit without a second person">
      <p>
        One person may add up to <strong>{kes(q.data.limitKes)}</strong> of credit a day alone, and take off as much. More waits here. You added {kes(q.data.givenTodayKes)} today.
      </p>
      {q.data.canChange && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && !save.isPending) save.mutate(n);
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="credit-limit-kes">New daily limit (KES, 0 means always ask)</Label>
            <Input id="credit-limit-kes" type="number" min={0} max={1000000} step={1} className="w-48" value={value ?? String(q.data.limitKes)} onChange={(e) => setValue(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" disabled={!ok || save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </form>
      )}
    </section>
  );
}
