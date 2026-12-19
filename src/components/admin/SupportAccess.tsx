import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, LifeBuoy } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { leaveSupportSession, supportApi, type SupportGrant, type SupportLevel } from "@/lib/s10-api";
import type { Session } from "@/lib/types";
import { SUPPORT_LEVELS } from "@/components/shared/support-levels";

const at = (iso: string) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });
const ACTIVE_KEY = ["support-access", "active"];

/** Shown to the support person, in the ISP's console, for as long as they are in it. */
export function SupportSessionBanner({ session }: { session: Session }) {
  const s = session.support!;
  const [leaving, setLeaving] = useState(false);
  return (
    <div className="sticky top-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-1 bg-warning px-4 py-2 text-sm text-warning-foreground">
      <Eye className="h-4 w-4 shrink-0" />
      <p className="flex-1">
        You're in <strong>{session.tenant?.name}</strong>'s console as NetPort support ({SUPPORT_LEVELS[s.level].short}) until {at(s.expiresAt)}. What you open is in their audit log.
      </p>
      <Button
        size="sm"
        variant="outline"
        className="h-7 bg-background text-foreground"
        disabled={leaving}
        onClick={() => {
          setLeaving(true);
          void leaveSupportSession(session.tenant?.id);
        }}
      >
        Leave
      </Button>
    </div>
  );
}

/** Shown to every staff member while NetPort support can look in. */
export function SupportActiveBanner({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ACTIVE_KEY, queryFn: supportApi.active, refetchInterval: 60_000, retry: false });
  const end = useMutation({
    mutationFn: supportApi.end,
    onSuccess: () => {
      toast.success("NetPort support can no longer open your console");
      void qc.invalidateQueries({ queryKey: ["support-access"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const g = data?.active;
  if (g) {
    return (
      <div className="flex flex-wrap items-center gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-sm text-warning">
        <Eye className="h-4 w-4 shrink-0" />
        <p className="flex-1">
          NetPort support can open this console until {at(g.expiresAt!)} ({SUPPORT_LEVELS[g.level].short}).
        </p>
        {canManage && (
          <Button size="sm" variant="outline" className="h-7" disabled={end.isPending} onClick={() => end.mutate(g.id)}>
            End now
          </Button>
        )}
      </div>
    );
  }
  if (data?.pendingRequests && canManage) {
    return (
      <div className="flex items-start gap-2 border-b border-primary/20 bg-primary-soft px-4 py-2 text-sm">
        <LifeBuoy className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <p>
          NetPort support is asking to open your console.{" "}
          <Link to="/admin/security#support-access" className="font-semibold text-primary underline underline-offset-2">
            Review the request
          </Link>
        </p>
      </div>
    );
  }
  return null;
}

const STATUS: Record<SupportGrant["status"], string> = { requested: "Waiting for you", active: "On now", ended: "Ended", declined: "Declined" };

/** Allow, approve or end support access (Sign-in & security). */
export function SupportAccessCard() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["support-access", "list"], queryFn: supportApi.list });
  const [hours, setHours] = useState("2");
  const [level, setLevel] = useState<SupportLevel>("view");
  const done = (msg: string) => ({
    onSuccess: () => {
      toast.success(msg);
      void qc.invalidateQueries({ queryKey: ["support-access"] });
    },
    onError: (e: unknown) => toast.error(errorMessage(e)),
  });
  const grant = useMutation({ mutationFn: () => supportApi.grant({ hours: Number(hours), level }), ...done("Support access is on") });
  const approve = useMutation({ mutationFn: (id: string) => supportApi.approve(id, { hours: Number(hours), level }), ...done("Support access is on") });
  const decline = useMutation({ mutationFn: supportApi.decline, ...done("Request declined") });
  const end = useMutation({ mutationFn: supportApi.end, ...done("Support access ended") });
  const busy = grant.isPending || approve.isPending || decline.isPending || end.isPending;

  const rows = list.data ?? [];
  const active = rows.find((g) => g.status === "active");
  const asks = rows.filter((g) => g.status === "requested");
  const past = rows.filter((g) => g.status === "ended" || g.status === "declined").slice(0, 10);

  return (
    <section id="support-access" className="scroll-mt-20 space-y-4 rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="support-title">
      <div>
        <h2 id="support-title" className="flex items-center gap-2 text-base font-semibold">
          <LifeBuoy className="h-5 w-5 text-primary" /> NetPort support access
        </h2>
        <p className="text-sm text-muted-foreground">Support can't see your console unless you allow it. They never see passwords or change settings, staff or money.</p>
      </div>

      {list.isLoading ? (
        <Skeleton className="h-20" />
      ) : list.isError ? (
        <p className="text-sm text-danger">{errorMessage(list.error)}</p>
      ) : active ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3">
          <div className="text-sm">
            <p className="font-medium">On until {at(active.expiresAt!)}</p>
            <p className="text-muted-foreground">
              {SUPPORT_LEVELS[active.level].label}
              {active.kind === "incident" ? " · opened by NetPort for an outage" : ""}
              {active.reason ? ` · ${active.reason}` : ""}
            </p>
          </div>
          <Button variant="outline" disabled={busy} onClick={() => end.mutate(active.id)}>
            End now
          </Button>
        </div>
      ) : (
        <>
          {asks.map((g) => (
            <p key={g.id} className="rounded-lg border border-primary/30 bg-primary-soft px-4 py-3 text-sm">
              <span className="font-medium">{g.requestedBy ?? "NetPort support"} is asking:</span> {g.reason}
            </p>
          ))}
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="support-level">What they can do</Label>
              <Select value={level} onValueChange={(v) => setLevel(v as SupportLevel)}>
                <SelectTrigger id="support-level" className="w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(SUPPORT_LEVELS) as SupportLevel[]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {SUPPORT_LEVELS[k].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="support-hours">For</Label>
              <Select value={hours} onValueChange={setHours}>
                <SelectTrigger id="support-hours" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["1", "2", "4", "8", "24"].map((h) => (
                    <SelectItem key={h} value={h}>
                      {h === "1" ? "1 hour" : `${h} hours`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {asks.length ? (
              <>
                <Button disabled={busy} onClick={() => approve.mutate(asks[0].id)}>
                  Allow
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => decline.mutate(asks[0].id)}>
                  Decline
                </Button>
              </>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => grant.mutate()}>
                Allow support access
              </Button>
            )}
          </div>
        </>
      )}

      {past.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {past.map((g) => (
            <li key={g.id} className="flex flex-wrap justify-between gap-x-4 px-4 py-2">
              <span>
                {at(g.startsAt ?? g.createdAt)} · {SUPPORT_LEVELS[g.level].short}
                {g.reason ? ` · ${g.reason}` : ""}
              </span>
              <span className="text-muted-foreground">
                {STATUS[g.status]}
                {g.status === "ended" ? (g.usedAt ? " · used" : " · never used") : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
