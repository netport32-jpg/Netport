import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { platformApi } from "@/lib/platform-api";
import type { PlatformOwner, PlatformRole } from "@/lib/platform-types";
import { useAuth } from "@/stores/auth";

export const PLATFORM_ROLES: { id: PlatformRole; label: string; summary: string }[] = [
  { id: "owner", label: "Owner", summary: "Everything, including the team, prices, SMS providers and deleting ISPs." },
  { id: "finance", label: "Finance", summary: "Invoices, payments, custom pricing, SMS and AI credit grants. Cannot suspend or delete ISPs." },
  { id: "support", label: "Support", summary: "Support visits (when the ISP allows), grace extensions, status posts, answering ISP feedback. No money." },
  { id: "viewer", label: "Read-only", summary: "Sees dashboards, ISPs and reports. Changes nothing." },
];
const roleLabel = (r: PlatformRole) => PLATFORM_ROLES.find((x) => x.id === r)?.label ?? r;

/** Team & roles: who at NetPort can do what. Least privilege: invite people with the smallest role that fits. */
export default function PlatformTeamPage() {
  const qc = useQueryClient();
  const me = useAuth((s) => s.session);
  const isOwner = (me?.platformRole ?? "owner") === "owner";
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ["plat", "owners"], queryFn: platformApi.listOwners });
  const update = useMutation({
    mutationFn: (v: { id: string; role?: PlatformRole; status?: "active" | "disabled" }) => platformApi.updateOwner(v.id, { role: v.role, status: v.status }),
    onSuccess: () => {
      toast({ title: "Saved", description: "Recorded in the platform audit log." });
      void qc.invalidateQueries({ queryKey: ["plat", "owners"] });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Team & roles</h1>
          <p className="text-sm text-muted-foreground">Give each person the smallest role that fits their job. Everyone signs in with two-step verification.</p>
        </div>
        {isOwner && <InviteDialog />}
      </header>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {PLATFORM_ROLES.map((r) => (
          <div key={r.id} className="rounded-xl border border-border/60 bg-card p-3">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
              <ShieldCheck className="h-4 w-4 text-primary" /> {r.label}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{r.summary}</p>
          </div>
        ))}
      </section>

      {isLoading ? (
        <Skeleton className="h-40 w-full rounded-xl" />
      ) : isError ? (
        <EmptyState title="Couldn't load the team" description={errorMessage(error)} action={<Button onClick={() => refetch()}>Retry</Button>} />
      ) : !data?.length ? (
        <EmptyState title="No one yet" description="Invite a colleague." />
      ) : (
        <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-card">
          {data.map((o: PlatformOwner) => {
            const self = o.id === me?.user.id;
            return (
              <div key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {o.fullName} {self && <span className="text-xs text-muted-foreground">(you)</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {o.email} · {o.lastLoginAt ? `last sign-in ${formatDate(o.lastLoginAt)}` : "never signed in"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {isOwner && !self ? (
                    <Select value={o.role} onValueChange={(v) => update.mutate({ id: o.id, role: v as PlatformRole })}>
                      <SelectTrigger className="h-8 w-36">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PLATFORM_ROLES.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="text-sm text-muted-foreground">{roleLabel(o.role)}</span>
                  )}
                  <StatusBadge
                    status={o.status === "invited" ? "pending" : o.status === "disabled" ? "suspended" : "active"}
                    label={o.status === "invited" ? "Invited" : o.status === "disabled" ? "Disabled" : "Active"}
                  />
                  {isOwner && !self && o.status !== "invited" && (
                    <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => update.mutate({ id: o.id, status: o.status === "disabled" ? "active" : "disabled" })}>
                      {o.status === "disabled" ? "Turn access back on" : "Turn access off"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InviteDialog() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<{ fullName: string; email: string; role: PlatformRole }>({ fullName: "", email: "", role: "viewer" });
  const invite = useMutation({
    mutationFn: platformApi.inviteOwner,
    onSuccess: (o) => {
      toast({ title: "Invitation sent", description: `${o.email} will get an email to set a password.` });
      setOpen(false);
      setV({ fullName: "", email: "", role: "viewer" });
      void qc.invalidateQueries({ queryKey: ["plat", "owners"] });
    },
    onError: (e) => toast({ title: "Couldn't invite", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="mr-1 h-4 w-4" /> Invite someone
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite a team member</DialogTitle>
          <DialogDescription>They set a password and two-step sign-in from the emailed link. You can change their role later.</DialogDescription>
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
          <div className="grid gap-1.5">
            <Label>Role</Label>
            <Select value={v.role} onValueChange={(r) => setV({ ...v, role: r as PlatformRole })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PLATFORM_ROLES.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{PLATFORM_ROLES.find((r) => r.id === v.role)?.summary}</p>
          </div>
        </div>
        <DialogFooter>
          <Button disabled={invite.isPending || v.fullName.trim().length < 2 || !v.email} onClick={() => invite.mutate(v)}>
            {invite.isPending ? "Sending…" : "Send invitation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
