import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Wifi, WifiOff, KeyRound, ShieldCheck, Eye, EyeOff, Loader2, History,
  Cpu, Hash, Activity, Lock, AlertTriangle, Router,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ROUTER_CMD_LABEL, scoreWifiPassword } from "@/components/customer/helpers";
import { errorMessage, getMyRouter, isApiError, newIdempotencyKey } from "@/lib/api";
import { changeMyWifiPassword, getMyRouterCommand } from "@/lib/portal-api";
import { relativeTime } from "@/lib/format";
import { ConnectionCheckCard } from "@/components/customer/ConnectionCheckCard";
import { RouterActionsCard } from "@/components/customer/RouterActionsCard";
import { useBranding } from "@/hooks/use-branding";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { RouterCommand } from "@/lib/types";

const STRENGTH_COLORS = ["bg-danger", "bg-danger", "bg-warning", "bg-info", "bg-success"];
const TERMINAL_CMD = new Set(["applied", "failed", "skipped"]);
/** MikroTik REST usually finishes in ~1–2 min; TR-069 may sit in queued_at_device longer. */
const POLL_MS = 2_500;
const POLL_MAX_DEFAULT = 48; // ~2 min
const POLL_MAX_AT_DEVICE = 144; // ~6 min

export default function RouterPage() {
  const qc = useQueryClient();
  const { flag, features, isLoading: brandingLoading } = useBranding();
  const selfServiceOn = flag("routerSelfService");
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["my-router"],
    queryFn: getMyRouter,
    enabled: !brandingLoading && selfServiceOn,
  });

  const router = data?.router ?? null;
  const limits = data?.limits;
  const recentCommands = data?.recentCommands ?? [];

  const [pwd, setPwd] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [activeCmd, setActiveCmd] = useState<RouterCommand | null>(null);
  const pollRef = useRef<number | null>(null);

  const strength = useMemo(() => scoreWifiPassword(pwd), [pwd]);

  const issues: string[] = [];
  if (pwd.length > 0 && pwd.length < 8) issues.push("Use at least 8 characters.");
  if (pwd.length > 0 && !/[A-Z]/.test(pwd)) issues.push("Add an uppercase letter.");
  if (pwd.length > 0 && !/\d/.test(pwd)) issues.push("Add a number.");
  if (confirm.length > 0 && pwd !== confirm) issues.push("Passwords don't match.");

  const canSubmit =
    pwd.length >= 8 &&
    pwd === confirm &&
    /[A-Z]/.test(pwd) &&
    /\d/.test(pwd) &&
    !!router?.selfServiceSupported;

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  const startPolling = (cmdId: string) => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    let attempts = 0;
    pollRef.current = window.setInterval(async () => {
      attempts += 1;
      try {
        const cmd = await getMyRouterCommand(cmdId);
        setActiveCmd(cmd);
        const maxAttempts = cmd.status === "queued_at_device" ? POLL_MAX_AT_DEVICE : POLL_MAX_DEFAULT;
        if (TERMINAL_CMD.has(cmd.status) || attempts >= maxAttempts) {
          if (pollRef.current) window.clearInterval(pollRef.current);
          pollRef.current = null;
          qc.invalidateQueries({ queryKey: ["my-router"] });
          if (cmd.status === "applied") {
            toast({ title: "Wi-Fi password updated", description: "Reconnect your devices with the new password." });
            setPwd("");
            setConfirm("");
          } else if (cmd.status === "failed") {
            toast({
              title: "Couldn't apply password",
              description: cmd.error ?? "The router didn't accept the change. Try again later.",
              variant: "destructive",
            });
          } else if (!TERMINAL_CMD.has(cmd.status)) {
            toast({
              title: "Still updating your router",
              description:
                cmd.status === "queued_at_device"
                  ? "The change is waiting on the device. Check Recent commands in a few minutes — status will move to Applied or Failed."
                  : "We're still pushing the password. Check Recent commands shortly for Applied or Failed.",
            });
          }
        }
      } catch {
        if (attempts >= POLL_MAX_DEFAULT && pollRef.current) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
          toast({
            title: "Couldn't confirm the update",
            description: "Check Recent commands in a minute — the change may still apply.",
            variant: "destructive",
          });
        }
      }
    }, POLL_MS);
  };

  const change = useMutation({
    mutationFn: () => changeMyWifiPassword(pwd, newIdempotencyKey()),
    onSuccess: (cmd) => {
      setConfirmOpen(false);
      setActiveCmd(cmd);
      if (TERMINAL_CMD.has(cmd.status)) {
        qc.invalidateQueries({ queryKey: ["my-router"] });
        if (cmd.status === "applied") {
          toast({ title: "Wi-Fi password updated" });
          setPwd("");
          setConfirm("");
        } else if (cmd.status === "failed") {
          toast({
            title: "Couldn't change password",
            description: cmd.error ?? "Try again in a few minutes.",
            variant: "destructive",
          });
        }
      } else {
        toast({ title: "Change queued", description: "We're pushing the new password to your router." });
        startPolling(cmd.id);
      }
    },
    onError: (err) => {
      setConfirmOpen(false);
      if (isApiError(err) && (err.code === "ROUTER_SELF_SERVICE_DISABLED" || err.status === 422)) {
        toast({
          title: "Self-service unavailable",
          description: errorMessage(err, "Wi-Fi self-service is turned off. Contact support."),
          variant: "destructive",
        });
        return;
      }
      if (isApiError(err) && (err.status === 429 || err.code === "RATE_LIMITED" || /rate|limit|too many/i.test(err.message))) {
        toast({
          title: "Too many password changes",
          description: limits?.wifiChangesPerHour
            ? `You can change your Wi-Fi password up to ${limits.wifiChangesPerHour} times per hour. Try again later.`
            : "You've hit the change limit. Try again later.",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: "Couldn't change password",
        description: errorMessage(err, "Check your connection and try again."),
        variant: "destructive",
      });
    },
  });

  if (brandingLoading || isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (!selfServiceOn) {
    return (
      <div className="space-y-4">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">My router</h1>
        </header>
        <ConnectionCheckCard />
        <RouterActionsCard canReboot={false} managed={false} speedTestUrl={features?.speedTestUrl} />
        <EmptyState
          variant="page"
          icon={WifiOff}
          title="Wi-Fi self-service is off"
          description="Your ISP has turned off password changes from the app. Contact support if you need a new Wi-Fi password."
          action={
            <Button asChild size="lg" variant="outline">
              <Link to="/app/support">Contact support</Link>
            </Button>
          }
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">My router</h1>
        </header>
        <ConnectionCheckCard />
        <RouterActionsCard canReboot={false} managed={false} speedTestUrl={features?.speedTestUrl} />
        <Alert variant="destructive">
          <AlertTitle>Couldn't load your router</AlertTitle>
          <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>{errorMessage(error, "Check your connection and try again.")}</span>
            <Button size="lg" variant="outline" onClick={() => refetch()} disabled={isFetching}>
              {isFetching ? "Retrying…" : "Retry"}
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!router) {
    return (
      <div className="space-y-4">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">My router</h1>
          <p className="text-base text-muted-foreground">Change your Wi-Fi password from here.</p>
        </header>
        <ConnectionCheckCard />
        <RouterActionsCard canReboot={false} managed={false} speedTestUrl={features?.speedTestUrl} />
        <EmptyState
          variant="page"
          icon={Router}
          title="No router linked yet"
          description="Your ISP needs to assign a CPE to your account. Once they do, you can change your Wi-Fi password here yourself."
          action={
            <Button asChild size="lg" variant="outline">
              <Link to="/app/support">Contact support</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const online = router.status === "online";
  const wifiCmds = recentCommands.filter((c) => /wifi|password/i.test(c.action));

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">My router</h1>
        <p className="text-base text-muted-foreground">Change your Wi-Fi password and check device status.</p>
      </header>
      <ConnectionCheckCard />

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <StatusBadge status={router.status === "unknown" ? "offline" : router.status} label={router.status === "unknown" ? "Unknown" : undefined} />
            <h2 className="mt-3 text-xl font-semibold">{router.ssid || "Wi-Fi"}</h2>
            <p className="text-sm text-muted-foreground">
              {router.vendor}
              {router.model ? ` · ${router.model}` : ""}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-x-5 gap-y-2 text-xs text-muted-foreground">
            <DetailRow icon={online ? Wifi : WifiOff} label="Link" value={router.status} />
            {router.serial && <DetailRow icon={Hash} label="Serial" value={router.serial} mono />}
            {router.firmware && <DetailRow icon={Cpu} label="Firmware" value={router.firmware} />}
            <DetailRow icon={Activity} label="Last seen" value={router.lastSeenAt ? relativeTime(router.lastSeenAt) : "—"} />
            <DetailRow
              icon={Lock}
              label="Last change"
              value={router.lastPasswordChangeAt ? relativeTime(router.lastPasswordChangeAt) : "Never"}
            />
          </div>
        </div>
        {limits?.wifiChangesPerHour != null && (
          <p className="mt-4 text-xs text-muted-foreground">
            Limit: {limits.wifiChangesPerHour} Wi-Fi password change{limits.wifiChangesPerHour === 1 ? "" : "s"} per hour.
          </p>
        )}
      </section>

      <RouterActionsCard canReboot={flag("selfServiceReboot")} speedTestUrl={features?.speedTestUrl} managed={router.adapter !== "none"} />

      {activeCmd && !TERMINAL_CMD.has(activeCmd.status) && (
        <Alert variant="info">
          <Loader2 className="h-4 w-4 animate-spin" />
          <AlertTitle>{ROUTER_CMD_LABEL[activeCmd.status] ?? activeCmd.status}</AlertTitle>
          <AlertDescription>
            We're updating your router. Keep this page open — you'll see when it applies.
          </AlertDescription>
        </Alert>
      )}

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary-soft text-primary">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold">Change Wi-Fi password</h2>
            <p className="text-sm text-muted-foreground">Connected devices will need the new password.</p>
          </div>
        </div>

        {!router.selfServiceSupported ? (
          <Alert className="mt-5" variant="warning">
            <AlertTitle>Self-service not available</AlertTitle>
            <AlertDescription>
              This router isn't set up for password changes from the app. Ask your ISP for help.
            </AlertDescription>
          </Alert>
        ) : (
          <form
            className="mt-5 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSubmit) setConfirmOpen(true);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="new-pwd">New Wi-Fi password</Label>
              <div className="relative">
                <Input
                  id="new-pwd"
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  value={pwd}
                  onChange={(e) => setPwd(e.target.value)}
                  placeholder="At least 8 characters with a number and uppercase"
                  maxLength={64}
                  className="h-12 pr-12 text-base"
                />
                <button
                  type="button"
                  onClick={() => setShow((s) => !s)}
                  className="absolute right-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center text-muted-foreground hover:text-foreground"
                  aria-label={show ? "Hide password" : "Show password"}
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {pwd.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex gap-1">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={cn(
                        "h-1.5 flex-1 rounded-full bg-muted transition-colors",
                        i < strength.score && STRENGTH_COLORS[strength.score],
                      )}
                    />
                  ))}
                </div>
                <p className="text-xs font-medium text-muted-foreground">Strength: {strength.label}</p>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="confirm-pwd">Confirm new password</Label>
              <Input
                id="confirm-pwd"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                maxLength={64}
                className="h-12 text-base"
              />
            </div>

            {issues.length > 0 && (
              <ul className="space-y-1 rounded-lg bg-warning-soft p-3 text-sm text-warning" role="alert">
                {issues.map((i) => (
                  <li key={i}>• {i}</li>
                ))}
              </ul>
            )}

            <div className="flex items-start gap-2 rounded-lg bg-surface-sunken p-3 text-sm text-muted-foreground">
              <ShieldCheck className="h-4 w-4 shrink-0 text-success" />
              <span>We'll never ask for your Wi-Fi password over chat or phone.</span>
            </div>

            <Button type="submit" size="xl" className="w-full" disabled={!canSubmit || change.isPending}>
              {change.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Updating router…
                </>
              ) : (
                "Update Wi-Fi password"
              )}
            </Button>
          </form>
        )}
      </section>

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-lg font-semibold">Recent commands</h2>
          </div>
          <span className="text-xs text-muted-foreground num">{wifiCmds.length}</span>
        </div>
        {!wifiCmds.length ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No password changes yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {wifiCmds.slice(0, 8).map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 p-4 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold">Wi-Fi password change</p>
                  <p className="text-xs text-muted-foreground">
                    {relativeTime(h.createdAt)}
                    {h.error ? ` · ${h.error}` : ""}
                  </p>
                </div>
                <StatusBadge
                  status={h.status === "applied" ? "success" : h.status === "failed" ? "failed" : "pending"}
                  label={ROUTER_CMD_LABEL[h.status] ?? h.status}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-warning" />
              Update your Wi-Fi password?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Every device on <strong>{router.ssid ?? "your Wi-Fi"}</strong> will disconnect and need the new password.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={change.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => change.mutate()} disabled={change.isPending}>
              {change.isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Updating…
                </>
              ) : (
                "Yes, update now"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function DetailRow({
  icon: Icon,
  label,
  value,
  mono,
}: {
  icon: typeof Hash;
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{label}:</span>
      <span className={cn("font-medium text-foreground", mono && "font-mono")}>{value}</span>
    </div>
  );
}
