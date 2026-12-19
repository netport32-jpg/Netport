import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, Loader2, LogOut, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorMessage } from "@/lib/api";
import { describeDevice, type DeviceSession } from "@/lib/security";
import { formatDate, relativeTime } from "@/lib/format";
import type { StaffUser } from "@/lib/advanced-types";

/**
 * A teammate's signed-in devices and two-step status (MASTER_PLAN §7.3): sign them out
 * everywhere, or reset two-step when they've lost their phone. Both need a recent step-up.
 */
export function StaffSecurityDialog({ staff, isSelf, onClose }: { staff: StaffUser; isSelf: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const sessions = useQuery({
    queryKey: ["staff", staff.id, "sessions"],
    queryFn: async () => (await api.get<{ data: DeviceSession[] }>(`/staff/${staff.id}/sessions`)).data,
  });
  const done = (msg: string) => {
    toast.success(msg);
    void qc.invalidateQueries({ queryKey: ["staff", staff.id, "sessions"] });
    void qc.invalidateQueries({ queryKey: ["adv", "staff"] });
  };
  const revoke = useMutation({
    mutationFn: () => api.post(`/staff/${staff.id}/sessions/revoke`),
    onSuccess: () => done(`${staff.fullName} is signed out everywhere`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const reset = useMutation({
    mutationFn: () => api.post(`/staff/${staff.id}/mfa/reset`),
    onSuccess: () => done(`Two-step reset. ${staff.fullName} will set it up again at their next sign-in.`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canReset = !isSelf && !staff.isOwner && staff.mfaEnrolled;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{staff.fullName}: sign-in</DialogTitle>
          <DialogDescription>
            Two-step sign-in is {staff.mfaEnrolled ? "on" : "off"}
            {!staff.mfaEnrolled && staff.mfaSetupBy ? `; required by ${formatDate(staff.mfaSetupBy)}` : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {sessions.isLoading ? (
            <Skeleton className="h-16" />
          ) : sessions.error ? (
            <p className="text-sm text-danger">{errorMessage(sessions.error)}</p>
          ) : !sessions.data?.length ? (
            <p className="text-sm text-muted-foreground">Not signed in anywhere.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {sessions.data.map((d) => (
                <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
                  <Laptop className="h-4 w-4 text-muted-foreground" />
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium">{describeDevice(d.userAgent)}</p>
                    <p className="text-xs text-muted-foreground">
                      {d.ip ?? "Unknown IP"} · since {formatDate(d.signedInAt)} · active {relativeTime(d.lastUsedAt)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={revoke.isPending || !sessions.data?.length || isSelf} onClick={() => revoke.mutate()}>
              {revoke.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <LogOut className="mr-2 h-4 w-4" />}
              Sign out everywhere
            </Button>
            {canReset && (
              <Button variant="outline" className="text-danger" disabled={reset.isPending} onClick={() => reset.mutate()}>
                {reset.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldOff className="mr-2 h-4 w-4" />}
                Reset two-step
              </Button>
            )}
          </div>
          {isSelf && <p className="text-xs text-muted-foreground">For your own account, use Sign-in & security.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
