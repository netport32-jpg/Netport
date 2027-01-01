import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, LogOut, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";
import { describeDevice, securityApi } from "@/lib/security";

const METHODS: Record<string, string> = { pwd: "password", google: "Google", totp: "authenticator app", passkey: "passkey", recovery: "recovery code" };

/** Every device this person is signed in on, for staff, the platform team and customers. */
export function SignedInDevices() {
  const qc = useQueryClient();
  const devices = useQuery({ queryKey: ["security", "sessions"], queryFn: securityApi.sessions });
  const reload = () => void qc.invalidateQueries({ queryKey: ["security", "sessions"] });
  const end = useMutation({
    mutationFn: securityApi.endSession,
    onSuccess: () => {
      toast.success("Signed out on that device");
      reload();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const endOthers = useMutation({
    mutationFn: securityApi.endOtherSessions,
    onSuccess: (r) => {
      toast.success(r.revoked ? `Signed out of ${r.revoked} other device${r.revoked === 1 ? "" : "s"}` : "No other devices were signed in");
      reload();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="devices-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="devices-title" className="text-base font-semibold">
            Where you're signed in
          </h2>
          <p className="text-sm text-muted-foreground">Don't recognise one? Sign it out and change your password.</p>
        </div>
        <Button variant="outline" size="sm" disabled={endOthers.isPending || (devices.data?.length ?? 0) < 2} onClick={() => endOthers.mutate()}>
          <LogOut className="mr-2 h-4 w-4" aria-hidden /> Sign out everywhere else
        </Button>
      </div>
      {devices.isLoading ? (
        <Skeleton className="h-20" />
      ) : devices.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-danger">
          <span>{errorMessage(devices.error)}</span>
          <Button variant="outline" size="sm" onClick={() => void devices.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <ul className="divide-y rounded-lg border">
          {(devices.data ?? []).map((d) => {
            const name = describeDevice(d.userAgent);
            const Icon = /Android|iOS/.test(name) ? Smartphone : Laptop;
            return (
              <li key={d.id} className="flex items-center gap-3 px-4 py-3">
                <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {name}
                    {d.current && <span className="ml-2 rounded bg-success-soft px-1.5 py-0.5 text-[11px] font-medium text-success">This device</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {d.ip ?? "Unknown IP"} · signed in {formatDate(d.signedInAt)} · active {relativeTime(d.lastUsedAt)}
                    {d.methods?.length ? ` · ${d.methods.map((m) => METHODS[m] ?? m).join(" + ")}` : ""}
                  </p>
                </div>
                {!d.current && (
                  <Button variant="ghost" size="sm" aria-label={`Sign out ${name}`} disabled={end.isPending} onClick={() => end.mutate(d.id)}>
                    Sign out
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
