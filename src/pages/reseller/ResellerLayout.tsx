import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Home, LogOut, Package, Receipt, ShoppingCart } from "lucide-react";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage, logout } from "@/lib/api";
import { resellerAppApi, type ResellerMe } from "@/lib/resale-api";
import { cn } from "@/lib/utils";

const NAV = [
  { to: "/reseller", label: "Home", icon: Home, end: true },
  { to: "/reseller/buy", label: "Buy", icon: ShoppingCart },
  { to: "/reseller/stock", label: "Stock", icon: Package },
  { to: "/reseller/activity", label: "Activity", icon: Receipt },
];

export const resellerMeKey = ["reseller", "me"] as const;
export const useResellerMe = () => useQuery({ queryKey: resellerMeKey, queryFn: resellerAppApi.me, staleTime: 15_000 });
export type { ResellerMe };

/** First sign-in: the SMS password must be replaced before anything else. */
function ChangePassword({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next.length < 10 || !/[a-zA-Z]/.test(next) || !/\d/.test(next)) return setError("Use at least 10 characters with letters and numbers.");
    if (next !== confirm) return setError("The two new passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      await resellerAppApi.changePassword(current, next);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-sm space-y-4 rounded-xl border bg-card p-6">
      <h1 className="text-lg font-semibold">Choose your own password</h1>
      <p className="text-sm text-muted-foreground">The password from the SMS works once. Pick one only you know.</p>
      <form className="space-y-3" onSubmit={submit} noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="cp-cur">Password from the SMS</Label>
          <Input id="cp-cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cp-new">New password</Label>
          <Input id="cp-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cp-conf">New password again</Label>
          <Input id="cp-conf" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Saving…" : "Save password"}</Button>
      </form>
    </div>
  );
}

/** The reseller's phone-first app (MASTER_PLAN §5.5). */
export function ResellerLayout() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useResellerMe();

  const signOut = async () => {
    await logout();
    qc.clear();
    navigate("/reseller/login", { replace: true });
  };

  return (
    <div className="min-h-screen bg-muted/30 pb-20">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b bg-card px-4">
        <BrandLogo showWordmark />
        <div className="flex items-center gap-2">
          <span className="hidden text-sm text-muted-foreground sm:inline">{me.data?.profile.name}</span>
          <Button variant="ghost" size="sm" onClick={() => void signOut()} aria-label="Sign out"><LogOut className="h-4 w-4" /></Button>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-5">
        {me.isLoading ? (
          <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>
        ) : me.isError ? (
          <p className="text-destructive">Couldn't load your account: {errorMessage(me.error)}</p>
        ) : me.data!.profile.passwordMustChange ? (
          <ChangePassword onDone={() => void qc.invalidateQueries({ queryKey: resellerMeKey })} />
        ) : (
          <Outlet />
        )}
      </main>
      {me.data && !me.data.profile.passwordMustChange && (
        <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-4 border-t bg-card" aria-label="Reseller">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) => cn("flex flex-col items-center gap-0.5 py-2 text-xs", isActive ? "text-primary font-medium" : "text-muted-foreground")}
            >
              <n.icon className="h-5 w-5" aria-hidden />
              {n.label}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}
