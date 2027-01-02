import { LEGAL_DOC_LIST } from "@/lib/isp-policy-drafts";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Bell, Truck, Wifi, Gift, Receipt, Loader2, Activity } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { StatusBadge } from "@/components/ui/status-badge";
import { ThemePreferenceControl } from "@/components/theme/ThemeToggle";
import { MyKraPin } from "@/components/tax/CustomerTaxCards";
import { SignedInDevices } from "@/components/security/SignedInDevices";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { CUSTOMER_PASSWORD_HINT, passwordProblem } from "@/pages/auth/shared";
import { changePassword, errorMessage, getMe, logout, updateMe } from "@/lib/api";
import { toast } from "@/hooks/use-toast";

export default function ProfilePage() {
  const session = useAuth((s) => s.session);
  const { branding, flag, legal } = useBranding();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState(session?.user.fullName ?? "");
  const [email, setEmail] = useState(session?.user.email ?? "");
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");

  useEffect(() => {
    if (!session) return;
    setFullName(session.user.fullName);
    setEmail(session.user.email);
  }, [session]);

  const save = useMutation({
    mutationFn: () => updateMe({ fullName: fullName.trim(), email: email.trim() }),
    onSuccess: () => toast({ title: "Profile saved" }),
    onError: (err) =>
      toast({ title: "Couldn't save", description: errorMessage(err), variant: "destructive" }),
  });

  // Offers are opt-in (§7.4): the switch shows the saved choice, never a default "on".
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: getMe, enabled: !!session });
  const consent = useMutation({
    mutationFn: (v: boolean) => updateMe({ marketingConsent: v }),
    onSuccess: (c) => {
      qc.setQueryData(["me"], c);
      toast({ title: c.marketingConsent ? "You'll hear about offers" : "No more offers. Service messages continue." });
    },
    onError: (err) => toast({ title: "Couldn't save", description: errorMessage(err), variant: "destructive" }),
  });

  const pwdMut = useMutation({
    mutationFn: () => changePassword(currentPwd, newPwd),
    onSuccess: () => {
      setCurrentPwd("");
      setNewPwd("");
      toast({ title: "Password updated" });
    },
    onError: (err) =>
      toast({ title: "Couldn't change password", description: errorMessage(err), variant: "destructive" }),
  });

  if (!session) return null;

  const onLogout = async () => {
    await logout();
    navigate("/auth/login", { replace: true });
  };


  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
        <p className="text-base text-muted-foreground">Your details, sign-in and preferences.</p>
      </header>

      <section className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="bg-primary p-5 text-primary-foreground">
          <div className="flex items-center gap-4">
            <div className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-primary-foreground/15 text-xl font-semibold">
              {session.user.fullName.charAt(0)}
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold">{session.user.fullName}</h2>
              <p className="font-mono text-sm text-primary-foreground/80">{session.user.accountNumber}</p>
              <div className="mt-2">
                <StatusBadge status={session.user.status} />
              </div>
            </div>
          </div>
        </div>

        <form
          className="space-y-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fullName">Full name</Label>
              <Input
                id="fullName"
                className="h-12 text-base"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                className="h-12 text-base"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="phone">Phone</Label>
              <Input id="phone" className="h-12 text-base" value={session.user.phone} disabled />
              <p className="text-xs text-muted-foreground">Ask support to change your phone number.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="account">Account number</Label>
              <Input id="account" className="h-12 font-mono text-base" value={session.user.accountNumber} disabled />
            </div>
          </div>
          <Button type="submit" size="lg" disabled={save.isPending}>
            {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Save changes
          </Button>
        </form>
      </section>

      <MyKraPin />

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold" id="offers-label">Offers by SMS and WhatsApp</h2>
            <p className="text-sm text-muted-foreground">
              Get messages about deals from {branding?.appName ?? "us"}. Receipts, reminders and outage notices always come. You can also reply STOP to any offer.
            </p>
          </div>
          <Switch
            aria-labelledby="offers-label"
            checked={!!me.data?.marketingConsent}
            disabled={!me.data || consent.isPending}
            onCheckedChange={(v) => consent.mutate(v)}
          />
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-lg font-semibold">Appearance</h2>
        <div className="mt-3">
          <ThemePreferenceControl />
        </div>
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5 shadow-xs">
        <div>
          <h2 className="text-lg font-semibold">Moving house?</h2>
          <p className="text-sm text-muted-foreground">Take your internet with you. Your paid days stay yours.</p>
        </div>
        <Button variant="outline" size="lg" asChild>
          <Link to="/app/moving"><Truck aria-hidden /> I'm moving</Link>
        </Button>
      </section>

      {/* Phones: the bottom bar has four tabs, so everything else lives here. Desktop has the sidebar. */}
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs md:hidden">
        <h2 className="text-lg font-semibold">More</h2>
        <ul className="mt-2 divide-y divide-border">
          {[
            { to: "/app/payments", icon: Receipt, label: "Payment history and receipts" },
            { to: "/app/usage", icon: Activity, label: "Data usage" },
            ...(flag("routerSelfService") ? [{ to: "/app/router", icon: Wifi, label: "My router and Wi-Fi password" }] : []),
            ...(flag("referrals") ? [{ to: "/app/referrals", icon: Gift, label: "Refer a friend" }] : []),
            { to: "/app/notifications", icon: Bell, label: "Notifications" },
          ].map(({ to, icon: Icon, label }) => (
            <li key={to}>
              <Link to={to} className="flex min-h-12 items-center gap-3 py-3 text-base font-medium transition-colors hover:text-primary">
                <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-lg font-semibold">Login password</h2>
        <p className="text-sm text-muted-foreground">Change the password you use to sign in.</p>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const problem = passwordProblem(newPwd);
            if (problem) {
              toast({ title: problem, variant: "destructive" });
              return;
            }
            pwdMut.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="current-pwd">Current password</Label>
            <Input
              id="current-pwd"
              type="password"
              autoComplete="current-password"
              className="h-12 text-base"
              value={currentPwd}
              onChange={(e) => setCurrentPwd(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-login-pwd">New password</Label>
            <Input
              id="new-login-pwd"
              type="password"
              autoComplete="new-password"
              className="h-12 text-base"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              required
              minLength={10}
            />
            <p className="text-xs text-muted-foreground">{CUSTOMER_PASSWORD_HINT}</p>
          </div>
          <Button type="submit" size="lg" variant="outline" disabled={pwdMut.isPending}>
            {pwdMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Update password
          </Button>
        </form>
      </section>

      <SignedInDevices />

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-lg font-semibold">Your data</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {branding?.appName ?? "Your provider"} keeps your details to run your internet service. You can ask for a copy, a correction, or for your account to be closed and your data deleted.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" asChild><Link to="/app/support">Ask about my data</Link></Button>
          {/* The ISP's own policy when it has written one; NetPort's notice otherwise. */}
          <Button variant="ghost" asChild><a href={legal?.hasPrivacy ? "/privacy" : "/legal/privacy"} target="_blank" rel="noreferrer">Privacy notice</a></Button>
          {LEGAL_DOC_LIST.filter((d) => d.key !== "privacy" && legal?.[d.has]).map((d) => <Button key={d.key} variant="ghost" asChild><a href={d.path} target="_blank" rel="noreferrer">{d.title}</a></Button>)}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-lg font-semibold">Session</h2>
        <p className="text-sm text-muted-foreground">Sign out from this device.</p>
        <Button variant="outline" size="lg" className="mt-4 text-danger hover:bg-danger-soft" onClick={onLogout}>
          <LogOut className="mr-2 h-4 w-4" /> Log out
        </Button>
      </section>
    </div>
  );
}
