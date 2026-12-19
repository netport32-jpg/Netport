import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Building2, TrendingUp, AlertTriangle, Wallet, UserPlus, ArrowRight, ShieldCheck, Plus,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { OperatorChecklist } from "@/components/platform/OperatorChecklist";
import { platformApi } from "@/lib/platform-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/format";

export default function PlatformOverviewPage() {
  const [createHint, setCreateHint] = useState(false);
  const { data: m, isLoading, isError, error } = useQuery({ queryKey: ["plat", "metrics"], queryFn: platformApi.metrics });
  const { data: tenants, isLoading: tenantsLoading } = useQuery({
    queryKey: ["plat", "tenants", "all", ""],
    queryFn: () => platformApi.listTenants(),
  });

  const attention = (tenants ?? []).filter((t) => t.status === "past_due" || t.status === "suspended").slice(0, 5);
  const recent = (tenants ?? []).slice(0, 5);
  const isBootstrap = !tenantsLoading && (tenants?.length ?? 0) === 0;

  if (isError) {
    return <p className="text-sm text-destructive">{errorMessage(error)}</p>;
  }

  if (isLoading || !m) {
    return (
      <div className="grid gap-4 md:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
      </div>
    );
  }

  const stats = [
    { label: "MRR", value: <Money amount={m.mrrKes} className="text-2xl font-semibold" />, hint: <><Money amount={m.arrKes} /> ARR</> },
    { label: "Active tenants", value: <span className="num text-2xl font-semibold">{m.tenantsActive}</span>, hint: `${m.tenantsTotal} total · ${m.tenantsTrial} on trial` },
    { label: "Outstanding", value: <Money amount={m.outstandingKes} className="text-2xl font-semibold" />, hint: `${m.tenantsPastDue} past due · ${m.tenantsSuspended} suspended` },
    { label: "Collected this month", value: <Money amount={m.collectedThisMonthKes} className="text-2xl font-semibold" />, hint: `${m.newSignupsThisMonth} new signups · ${m.churnedThisMonth} churned` },
  ];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Platform overview</h1>
        <p className="text-sm text-muted-foreground">
          Monitor ISP tenants, recurring revenue in KES, and overdue accounts.
        </p>
      </header>

      {isBootstrap ? (
        <OperatorChecklist
          onCreateTenant={() => setCreateHint(true)}
          signupCount={m.newSignupsThisMonth}
        />
      ) : null}

      {createHint ? (
        <p className="text-sm text-muted-foreground">
          Open{" "}
          <Link to="/platform/tenants" className="font-medium text-primary underline-offset-2 hover:underline">
            Tenants
          </Link>{" "}
          and use <strong>New tenant</strong> to provision the first ISP.
        </p>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-xl border border-border/60 bg-card p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{s.label}</p>
              {s.label === "MRR" ? <Wallet className="h-4 w-4 text-muted-foreground" /> :
                s.label === "Active tenants" ? <Building2 className="h-4 w-4 text-muted-foreground" /> :
                s.label === "Outstanding" ? <AlertTriangle className="h-4 w-4 text-muted-foreground" /> :
                <TrendingUp className="h-4 w-4 text-muted-foreground" />}
            </div>
            <div className="mt-2">{s.value}</div>
            <p className="text-xs text-muted-foreground">{s.hint}</p>
          </div>
        ))}
      </section>

      {!isBootstrap ? (
        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-border/60 bg-card">
            <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
              <h2 className="text-sm font-semibold">Needs attention</h2>
              <Button asChild variant="ghost" size="sm">
                <Link to="/platform/billing">Open billing <ArrowRight className="ml-1 h-3.5 w-3.5" /></Link>
              </Button>
            </div>
            <div className="space-y-1 p-3">
              {attention.length === 0 ? (
                <p className="px-1 py-4 text-sm text-muted-foreground">No tenants are past due or suspended.</p>
              ) : attention.map((t) => (
                <Link
                  key={t.id}
                  to="/platform/tenants"
                  className="flex items-center justify-between rounded-lg px-3 py-2.5 hover:bg-accent/50"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium">{t.name}</p>
                    <p className="text-xs text-muted-foreground">{t.ownerEmail} · {t.country}</p>
                  </div>
                  <StatusBadge
                    status={t.status}
                    label={t.status === "suspended" ? "Suspended" : `${t.daysOverdue ?? 0}d overdue`}
                  />
                </Link>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-border/60 bg-card">
            <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <UserPlus className="h-4 w-4" /> Newest tenants
              </h2>
              <Button asChild variant="ghost" size="sm">
                <Link to="/platform/tenants">All tenants <ArrowRight className="ml-1 h-3.5 w-3.5" /></Link>
              </Button>
            </div>
            <div className="space-y-1 p-3">
              {recent.length === 0 ? (
                <EmptyState title="No tenants yet" description="Create an ISP or wait for signup." />
              ) : recent.map((t) => (
                <div key={t.id} className="flex items-center justify-between rounded-lg px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{t.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t.customerCount.toLocaleString("en-KE")} subscribers · joined {formatDate(t.createdAt)}
                    </p>
                  </div>
                  <StatusBadge status={t.planTier} label={t.planTier} tone="neutral" />
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <PlatformOwnersCard />
    </div>
  );
}

function PlatformOwnersCard() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ fullName: "", email: "" });
  const { data, isLoading } = useQuery({ queryKey: ["plat", "owners"], queryFn: platformApi.listOwners });
  const invite = useMutation({
    mutationFn: platformApi.inviteOwner,
    onSuccess: (o) => {
      toast({ title: "Invitation sent", description: `${o.email} will receive an email to set a password.` });
      setOpen(false);
      setV({ fullName: "", email: "" });
      qc.invalidateQueries({ queryKey: ["plat", "owners"] });
      qc.invalidateQueries({ queryKey: ["plat", "audit"] });
    },
    onError: (e) => toast({ title: "Could not invite owner", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="rounded-xl border border-border/60 bg-card">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="h-4 w-4" /> Platform owners
        </h2>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button variant="ghost" size="sm"><Plus className="mr-1 h-3.5 w-3.5" /> Invite owner</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Invite a platform owner</DialogTitle>
              <DialogDescription>They get full access to this console after accepting the emailed invitation.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label>Full name</Label>
                <Input value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label>Email</Label>
                <Input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
              </div>
            </div>
            <DialogFooter>
              <Button disabled={invite.isPending || v.fullName.trim().length < 2 || !v.email} onClick={() => invite.mutate(v)}>
                {invite.isPending ? "Sending…" : "Send invitation"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <div className="space-y-1 p-3">
        {isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : (data ?? []).length === 0 ? (
          <EmptyState title="No platform owners listed" description="Invite a colleague to share console access." />
        ) : (data ?? []).map((o) => (
          <div key={o.id} className="flex items-center justify-between rounded-lg px-3 py-2.5">
            <div className="min-w-0">
              <p className="truncate font-medium">{o.fullName}</p>
              <p className="text-xs text-muted-foreground">
                {o.email} · {o.lastLoginAt ? `last sign-in ${formatDate(o.lastLoginAt)}` : "never signed in"}
              </p>
            </div>
            <StatusBadge
              status={o.status === "invited" ? "pending" : o.status === "disabled" ? "suspended" : "active"}
              label={o.status === "invited" ? "Invited" : o.status === "disabled" ? "Disabled" : "Active"}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
