import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Laptop, Loader2, LogOut, MoreHorizontal, ShieldCheck, ShieldAlert, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RecoveryCodesPanel } from "@/components/security/RecoveryCodesPanel";
import { TotpSetupPanel } from "@/components/security/TotpSetupPanel";
import { errorMessage, isApiError, refreshSession } from "@/lib/api";
import { describeDevice, passkeyAttestation, passkeyErrorMessage, passkeysSupported, securityApi, type MfaFactor } from "@/lib/security";
import { formatDate, relativeTime } from "@/lib/format";
import { useAuth } from "@/stores/auth";
import { SupportAccessCard } from "@/components/admin/SupportAccess";

const HOMES = [
  { value: "role", label: "Based on my role" },
  { value: "/admin", label: "Overview" },
  { value: "/admin/queue", label: "Find a customer (search and callbacks)" },
  { value: "/admin/finance", label: "Finance" },
  { value: "/admin/network", label: "Network" },
  { value: "/admin/campaigns", label: "Growth (campaigns)" },
  { value: "/admin/tickets", label: "Tickets" },
];

type Adding = null | { kind: "totp" | "passkey"; password?: string; stage: "password" | "setup" };

/** Two-step methods, recovery codes, signed-in devices and (staff) landing page (MASTER_PLAN §7.3). */
export default function AccountSecurityPage() {
  const session = useAuth((s) => s.session);
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: ["security", "mfa"], queryFn: securityApi.overview });
  const devices = useQuery({ queryKey: ["security", "sessions"], queryFn: securityApi.sessions });
  const [adding, setAdding] = useState<Adding>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<MfaFactor | null>(null);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["security"] });
    // The session payload carries mfaEnrolled for the banner.
    await refreshSession();
  };
  const added = async (r: { recoveryCodes: string[] | null }) => {
    setAdding(null);
    toast.success("Two-step method added");
    if (r.recoveryCodes) setCodes(r.recoveryCodes);
    await refresh();
  };

  const remove = useMutation({
    mutationFn: (f: MfaFactor) => securityApi.remove(f.id),
    onSuccess: () => {
      toast.success("Removed");
      void refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const regenerate = useMutation({
    mutationFn: securityApi.regenerateRecoveryCodes,
    onSuccess: (r) => {
      setCodes(r.recoveryCodes);
      void refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const endSession = useMutation({
    mutationFn: securityApi.endSession,
    onSuccess: () => {
      toast.success("Signed out on that device");
      void qc.invalidateQueries({ queryKey: ["security", "sessions"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const endOthers = useMutation({
    mutationFn: securityApi.endOtherSessions,
    onSuccess: (r) => {
      toast.success(r.revoked ? `Signed out of ${r.revoked} other device${r.revoked === 1 ? "" : "s"}` : "No other devices were signed in");
      void qc.invalidateQueries({ queryKey: ["security", "sessions"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setHome = useMutation({
    mutationFn: (v: string) => securityApi.setHomeRoute(v === "role" ? null : v),
    onSuccess: () => {
      toast.success("Saved. You'll land there next time you sign in.");
      void refreshSession();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const o = overview.data;
  const first = o && !o.enrolled;
  const startAdding = (kind: "totp" | "passkey") => setAdding({ kind, stage: first ? "password" : "setup" });

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Sign-in & security</h1>
        <p className="text-sm text-muted-foreground">{session?.user.email}</p>
      </header>

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="mfa-title">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="mfa-title" className="flex items-center gap-2 text-base font-semibold">
              {o?.enrolled ? <ShieldCheck className="h-5 w-5 text-success" /> : <ShieldAlert className="h-5 w-5 text-warning" />}
              Two-step sign-in {o ? (o.enrolled ? "is on" : "is off") : ""}
            </h2>
            <p className="text-sm text-muted-foreground">
              {o?.required ? "Required for your account because of what you can do." : "Protects your account even if someone learns your password."}
              {session?.security?.mfaSetupBy && !o?.enrolled && <> Set it up before {formatDate(session.security.mfaSetupBy)} or sign-in will ask you to.</>}
            </p>
          </div>
        </div>
        {overview.isLoading ? (
          <Skeleton className="h-24" />
        ) : overview.error ? (
          <p className="text-sm text-danger">{errorMessage(overview.error)}</p>
        ) : (
          <>
            {o!.factors.length > 0 && (
              <ul className="divide-y rounded-lg border">
                {o!.factors.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 px-4 py-3">
                    {f.kind === "passkey" ? <KeyRound className="h-5 w-5 text-muted-foreground" /> : <Smartphone className="h-5 w-5 text-muted-foreground" />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{f.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {f.kind === "passkey" ? "Passkey" : "Authenticator app"} · added {formatDate(f.createdAt)}
                        {f.lastUsedAt ? ` · used ${relativeTime(f.lastUsedAt)}` : ""}
                      </p>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" aria-label={`Options for ${f.label}`}>
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setRenaming(f)}>Rename</DropdownMenuItem>
                        <DropdownMenuItem className="text-danger" onSelect={() => remove.mutate(f)}>
                          Remove
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              {passkeysSupported() && (
                <Button variant="outline" onClick={() => startAdding("passkey")}>
                  <KeyRound className="mr-2 h-4 w-4" /> Add a passkey
                </Button>
              )}
              <Button variant="outline" onClick={() => startAdding("totp")}>
                <Smartphone className="mr-2 h-4 w-4" /> Add an authenticator app
              </Button>
            </div>
            {o!.enrolled && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <p className="text-sm">
                  <span className="font-medium">Recovery codes:</span>{" "}
                  <span className={o!.recoveryCodesLeft <= 2 ? "text-warning" : "text-muted-foreground"}>{o!.recoveryCodesLeft} left</span>
                </p>
                <Button variant="ghost" size="sm" disabled={regenerate.isPending} onClick={() => regenerate.mutate()}>
                  {regenerate.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Make new codes
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      {session?.role === "staff" && session.permissions.includes("settings.manage") && <SupportAccessCard />}

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="devices-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="devices-title" className="text-base font-semibold">
              Where you're signed in
            </h2>
            <p className="text-sm text-muted-foreground">Don't recognise one? Sign it out and change your password.</p>
          </div>
          <Button variant="outline" size="sm" disabled={endOthers.isPending || (devices.data?.length ?? 0) < 2} onClick={() => endOthers.mutate()}>
            <LogOut className="mr-2 h-4 w-4" /> Sign out everywhere else
          </Button>
        </div>
        {devices.isLoading ? (
          <Skeleton className="h-20" />
        ) : (
          <ul className="divide-y rounded-lg border">
            {(devices.data ?? []).map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-4 py-3">
                <Laptop className="h-5 w-5 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {describeDevice(d.userAgent)}
                    {d.current && <span className="ml-2 rounded bg-success-soft px-1.5 py-0.5 text-[11px] font-medium text-success">This device</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {d.ip ?? "Unknown IP"} · signed in {formatDate(d.signedInAt)} · active {relativeTime(d.lastUsedAt)}
                    {d.methods?.length ? ` · ${d.methods.join(" + ")}` : ""}
                  </p>
                </div>
                {!d.current && (
                  <Button variant="ghost" size="sm" disabled={endSession.isPending} onClick={() => endSession.mutate(d.id)}>
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {session?.role === "staff" && (
        <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="home-title">
          <h2 id="home-title" className="text-base font-semibold">
            Start page
          </h2>
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="home-route">Open this after signing in</Label>
            <Select defaultValue={session.security?.homeRoute ?? "role"} onValueChange={(v) => setHome.mutate(v)}>
              <SelectTrigger id="home-route">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HOMES.map((h) => (
                  <SelectItem key={h.value} value={h.value}>
                    {h.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </section>
      )}

      <Dialog open={!!adding} onOpenChange={(v) => !v && setAdding(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{adding?.kind === "passkey" ? "Add a passkey" : "Add an authenticator app"}</DialogTitle>
            {adding?.stage === "password" && <DialogDescription>Enter your password to turn on two-step sign-in.</DialogDescription>}
          </DialogHeader>
          {adding?.stage === "password" ? (
            <PasswordGate onSubmit={(password) => setAdding({ ...adding, password, stage: "setup" })} />
          ) : adding?.kind === "totp" ? (
            <TotpSetupPanel
              start={() => securityApi.startTotp(adding.password)}
              confirm={async (factorId, code) => added(await securityApi.confirmTotp(factorId, code))}
            />
          ) : adding?.kind === "passkey" ? (
            <PasskeyAdd password={adding.password} onAdded={added} />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!codes} onOpenChange={(v) => !v && setCodes(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Your recovery codes</DialogTitle>
          </DialogHeader>
          {codes && <RecoveryCodesPanel codes={codes} onDone={() => setCodes(null)} doneLabel="Done" />}
        </DialogContent>
      </Dialog>

      <RenameDialog factor={renaming} onClose={() => setRenaming(null)} onSaved={() => void refresh()} />
    </div>
  );
}

function PasswordGate({ onSubmit }: { onSubmit: (password: string) => void }) {
  const [pw, setPw] = useState("");
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (pw) onSubmit(pw);
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="gate-pw">Password</Label>
        <Input id="gate-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
      </div>
      <Button type="submit" className="w-full" disabled={!pw}>
        Continue
      </Button>
    </form>
  );
}

function PasskeyAdd({ password, onAdded }: { password?: string; onAdded: (r: { recoveryCodes: string[] | null }) => Promise<void> }) {
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const reg = await securityApi.passkeyOptions(password);
      const response = await passkeyAttestation(reg.options);
      await onAdded(await securityApi.addPasskey(reg.challengeId, response, label.trim() || undefined));
    } catch (e) {
      setError(isApiError(e) ? errorMessage(e) : passkeyErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Your browser will ask for your fingerprint, face, screen lock or security key.</p>
      <div className="space-y-1.5">
        <Label htmlFor="pk-label">Name (optional)</Label>
        <Input id="pk-label" placeholder="e.g. Office laptop" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button className="w-full" onClick={go} disabled={busy}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Create passkey
      </Button>
    </div>
  );
}

function RenameDialog({ factor, onClose, onSaved }: { factor: MfaFactor | null; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (factor) setLabel(factor.label);
  }, [factor]);
  const save = useMutation({
    mutationFn: () => securityApi.rename(factor!.id, label.trim()),
    onSuccess: () => {
      onSaved();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={!!factor} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Rename</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim()) save.mutate();
          }}
        >
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} autoFocus aria-label="Name" />
          <Button type="submit" className="w-full" disabled={!label.trim() || save.isPending}>
            Save
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
