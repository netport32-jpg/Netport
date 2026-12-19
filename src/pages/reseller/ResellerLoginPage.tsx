import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { errorMessage, isApiError, rememberTenantSlug, resellerLogin } from "@/lib/api";
import { safeRedirect } from "@/components/auth/guards";
import { useAuth } from "@/stores/auth";

/** Reseller sign-in (MASTER_PLAN §5.5): phone + the password from their welcome SMS. */
export default function ResellerLoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const login = useAuth((s) => s.login);
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Local/dev links carry ?tenant=slug; on an ISP's own domain the host says which ISP.
  useEffect(() => {
    const t = new URLSearchParams(location.search).get("tenant")?.toLowerCase();
    if (t && /^[a-z0-9-]{2,40}$/.test(t)) rememberTenantSlug(t);
  }, [location.search]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phone.trim() || !password) return setError("Enter your phone number and password.");
    setBusy(true);
    setError(null);
    try {
      const session = await resellerLogin(phone.replace(/[\s-]/g, ""), password);
      login(session);
      navigate(safeRedirect(session.role, (location.state as { from?: string } | null)?.from), { replace: true });
    } catch (err) {
      setError(
        isApiError(err) && err.code === "TENANT_REQUIRED"
          ? "Open the sign-in link from your SMS, so we know which provider you sell for."
          : isApiError(err) && err.status === 429 && err.retryAfter
            ? `Too many attempts. Try again in ${Math.ceil(err.retryAfter / 60)} minute${err.retryAfter > 60 ? "s" : ""}.`
            : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="grid min-h-screen place-items-center bg-muted/40 px-4 py-10">
      <div className="w-full max-w-sm space-y-6 rounded-xl border bg-card p-6 shadow-sm">
        <div className="space-y-2 text-center">
          <BrandLogo className="mx-auto" />
          <h1 className="flex items-center justify-center gap-2 text-xl font-semibold"><Store className="h-5 w-5" aria-hidden /> Reseller sign-in</h1>
          <p className="text-sm text-muted-foreground">Sell Wi-Fi vouchers from your phone.</p>
        </div>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="rl-phone">Phone number</Label>
            <Input id="rl-phone" inputMode="tel" autoComplete="username" placeholder="0712 345 678" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rl-pass">Password</Label>
            <Input id="rl-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
        </form>
        <p className="text-center text-xs text-muted-foreground">Forgot your password? Ask your provider to send a new one.</p>
      </div>
    </main>
  );
}
