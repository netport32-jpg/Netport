import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Unplug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { controlApi, type CustomerSession } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";

const bytes = (n: number | null) => {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
};
const duration = (s: CustomerSession) => {
  const secs = s.sessionSeconds ?? Math.max(0, (new Date(s.stoppedAt ?? s.updatedAt).getTime() - new Date(s.startedAt).getTime()) / 1000);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};

/** Live and recent RADIUS sessions with a disconnect button (MASTER_PLAN §23). */
export function CustomerSessionsPanel({ customerId, canKick }: { customerId: string; canKick: boolean }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["customer-sessions", customerId], queryFn: () => controlApi.sessions(customerId), refetchInterval: 30_000 });
  const kick = useMutation({
    mutationFn: (s: CustomerSession) => controlApi.kick(customerId, s.id),
    onSuccess: (r) => {
      if (r.acked) toast.success("Disconnected. Their router will reconnect by itself.");
      else toast.warning("The router didn't confirm. It may already be offline.");
      void qc.invalidateQueries({ queryKey: ["customer-sessions", customerId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (list.isLoading) return <Skeleton className="h-24 rounded-xl" />;
  if (list.error) return <p className="text-sm text-danger">{errorMessage(list.error)}</p>;
  const rows = list.data ?? [];
  return (
    <section className="rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="sessions-title">
      <h2 id="sessions-title" className="mb-3 text-lg font-semibold">
        Connections
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No connections recorded yet.</p>
      ) : (
        <ul className="divide-y">
          {rows.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
              <span className="flex w-20 items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${s.live ? "bg-success" : "bg-muted-foreground/40"}`} aria-hidden />
                {s.live ? "Online" : "Ended"}
              </span>
              <span className="min-w-[12rem] flex-1">
                <span className="block font-mono text-xs">
                  {s.framedIp ?? "no IP"} · {s.mac ?? "no MAC"}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {s.nasName ?? "Router"} · from {formatDate(s.startedAt, { dateStyle: "medium", timeStyle: "short" })} · {duration(s)}
                  {!s.live && s.terminateCause ? ` · ${s.terminateCause.replace(/-/g, " ")}` : ""}
                </span>
              </span>
              <span className="text-xs text-muted-foreground">
                ↓ {bytes(s.outputBytes)} ↑ {bytes(s.inputBytes)}
                {s.live && ` · heard ${relativeTime(s.updatedAt)}`}
              </span>
              {canKick && s.live && (
                <Button size="sm" variant="outline" disabled={kick.isPending} onClick={() => kick.mutate(s)}>
                  {kick.isPending && kick.variables?.id === s.id ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Unplug className="mr-1 h-3.5 w-3.5" />}
                  Disconnect
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
