import { useState } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus, ShieldCheck, Mail, Pause, Play, Send, Pencil, Fingerprint, KeyRound, HardHat } from "lucide-react";
import { StaffSecurityDialog } from "@/components/admin/settings/StaffSecurityDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { advancedApi } from "@/lib/advanced-api";
import { errorMessage } from "@/lib/api";
import { staffUserSchema, type StaffUserInput } from "@/lib/validators-advanced";
import type { StaffUser } from "@/lib/advanced-types";
import { toast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/format";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";

export default function AdminStaffPage() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<StaffUser | null>(null);
  const [editRoleIds, setEditRoleIds] = useState<string[]>([]);
  const [statusTarget, setStatusTarget] = useState<{ id: string; status: "active" | "suspended"; name: string } | null>(null);
  const { can, session } = useAdminPermissions();
  const [securityOf, setSecurityOf] = useState<StaffUser | null>(null);
  const canManage = can("staff.manage");

  const { data: staff } = useQuery({ queryKey: ["adv", "staff"], queryFn: advancedApi.listStaff });
  const { data: roles } = useQuery({ queryKey: ["adv", "roles"], queryFn: advancedApi.listRoles });

  const form = useForm<StaffUserInput>({
    resolver: zodResolver(staffUserSchema),
    defaultValues: { fullName: "", signIn: true, email: "", phone: "", department: "", roleIds: [] },
  });
  const signIn = form.watch("signIn");
  const [grantTarget, setGrantTarget] = useState<StaffUser | null>(null);
  const [grantEmail, setGrantEmail] = useState("");
  const [grantRoles, setGrantRoles] = useState<string[]>([]);
  const grant = useMutation({
    mutationFn: () => advancedApi.grantStaffAccess(grantTarget!.id, { email: grantEmail.trim(), roleIds: grantRoles }),
    onSuccess: () => {
      toast({ title: "Invitation sent", description: "They'll receive an email to set a password." });
      qc.invalidateQueries({ queryKey: ["adv", "staff"] });
      setGrantTarget(null);
    },
    onError: (e) => toast({ title: "Couldn't give access", description: errorMessage(e), variant: "destructive" }),
  });

  const openEdit = (s: StaffUser) => {
    setEditTarget(s);
    setEditRoleIds([...s.roleIds]);
  };

  const invite = useMutation({
    mutationFn: (input: StaffUserInput) =>
      advancedApi.inviteStaff({
        fullName: input.fullName,
        email: input.signIn ? input.email || null : null,
        phone: input.phone || null,
        department: input.department || null,
        roleIds: input.signIn ? input.roleIds : [],
      }),
    onSuccess: (s) => {
      toast(
        s.canSignIn === false
          ? { title: "Team member added", description: `Staff No. ${s.staffNumber ?? ""}. Customers can now find and rate them.` }
          : { title: "Invitation sent", description: "They'll receive an email to set a password." },
      );
      qc.invalidateQueries({ queryKey: ["adv", "staff"] });
      setOpen(false);
      form.reset();
    },
    onError: (e) => toast({ title: "Couldn't invite", description: errorMessage(e), variant: "destructive" }),
  });

  const setStatus = useMutation({
    mutationFn: (input: { id: string; status: "active" | "suspended" }) =>
      advancedApi.setStaffStatus(input.id, input.status),
    onSuccess: (_, v) => {
      toast({ title: v.status === "active" ? "Staff reactivated" : "Staff suspended", description: "Logged in audit." });
      qc.invalidateQueries({ queryKey: ["adv", "staff"] });
      setStatusTarget(null);
    },
    onError: (e) => toast({ title: "Couldn't update status", description: errorMessage(e), variant: "destructive" }),
  });

  const resend = useMutation({
    mutationFn: (id: string) => advancedApi.resendInvite(id),
    onSuccess: () => toast({ title: "Invite resent" }),
    onError: (e) => toast({ title: "Couldn't resend", description: errorMessage(e), variant: "destructive" }),
  });

  const updateRoles = useMutation({
    mutationFn: () => advancedApi.updateStaff(editTarget!.id, { roleIds: editRoleIds }),
    onSuccess: () => {
      toast({ title: "Roles updated", description: "Logged in the audit trail." });
      qc.invalidateQueries({ queryKey: ["adv", "staff"] });
      setEditTarget(null);
    },
    onError: (e) => toast({ title: "Couldn't update roles", description: errorMessage(e), variant: "destructive" }),
  });

  const roleNameById = (id: string) => roles?.find((r) => r.id === id)?.name ?? id;

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Staff</h1>
          <p className="text-sm text-muted-foreground">Invite teammates and assign roles. Owner cannot be suspended.</p>
        </div>
        {canManage && (
          <Button onClick={() => setOpen(true)}>
            <UserPlus className="mr-1 h-4 w-4" /> Add staff
          </Button>
        )}
      </header>

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Name</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Email</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Department</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Roles</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Last seen</TableHead>
              <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(staff ?? []).map((s) => (
              <TableRow key={s.id} className="h-11 hover:bg-accent/50">
                <TableCell className="font-medium">
                  {s.fullName}
                  {s.isOwner && (
                    <Badge variant="outline" className="ml-2 text-[10px]">
                      Owner
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {s.canSignIn === false ? (
                    <span className="inline-flex items-center gap-1"><HardHat className="h-3 w-3" /> Field member, no sign-in</span>
                  ) : (
                    s.email
                  )}
                </TableCell>
                <TableCell className="text-xs">
                  {s.department ?? "—"}
                  {s.staffNumber != null && <span className="block text-[11px] text-muted-foreground tabular-nums">Staff No. {s.staffNumber}</span>}
                  {s.reviewCode && <span className="block font-mono text-[11px] text-muted-foreground" title="Customers can find this person by name, staff number or this code to rate them">Review code {s.reviewCode}</span>}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {s.roleIds.map((r) => (
                      <Badge key={r} variant="secondary" className="gap-1 text-[10px]">
                        <ShieldCheck className="h-3 w-3" /> {roleNameById(r)}
                      </Badge>
                    ))}
                  </div>
                </TableCell>
                <TableCell>
                  {s.status === "invited" ? (
                    <Badge variant="outline" className="gap-1">
                      <Mail className="h-3 w-3" /> Invited
                    </Badge>
                  ) : (
                    <StatusBadge status={s.status} />
                  )}
                </TableCell>
                <TableCell className="text-xs num">
                  {s.lastSeenAt ? formatDate(s.lastSeenAt) : "—"}
                  {s.status === "active" && s.mfaEnrolled === false && (
                    <span className="block text-[11px] text-warning" title={s.mfaSetupBy ? `Required by ${formatDate(s.mfaSetupBy)}` : undefined}>
                      No two-step
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    {canManage && s.canSignIn === false && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => (setGrantTarget(s), setGrantEmail(""), setGrantRoles([]))}
                      >
                        <KeyRound className="mr-1 h-3 w-3" /> Give sign-in
                      </Button>
                    )}
                    {canManage && !s.isOwner && s.canSignIn !== false && (
                      <Button variant="ghost" size="sm" onClick={() => openEdit(s)}>
                        <Pencil className="mr-1 h-3 w-3" /> Roles
                      </Button>
                    )}
                    {canManage && s.status !== "invited" && s.canSignIn !== false && (
                      <Button variant="ghost" size="sm" onClick={() => setSecurityOf(s)}>
                        <Fingerprint className="mr-1 h-3 w-3" /> Sign-in
                      </Button>
                    )}
                    {canManage && s.status === "invited" && (
                      <Button variant="ghost" size="sm" onClick={() => resend.mutate(s.id)} disabled={resend.isPending}>
                        <Send className="mr-1 h-3 w-3" /> Resend
                      </Button>
                    )}
                    {canManage && !s.isOwner && s.status !== "invited" && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setStatusTarget({
                            id: s.id,
                            status: s.status === "active" ? "suspended" : "active",
                            name: s.fullName,
                          })
                        }
                      >
                        {s.status === "active" ? (
                          <>
                            <Pause className="mr-1 h-3 w-3" /> Suspend
                          </>
                        ) : (
                          <>
                            <Play className="mr-1 h-3 w-3" /> Reactivate
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {!(staff ?? []).length && (
              <TableRow>
                <TableCell colSpan={7} className="p-0">
                  <EmptyState
                    icon={UserPlus}
                    title="No staff yet"
                    description="Invite a CS agent or accountant to share the workload."
                    action={
                      canManage ? (
                        <Button onClick={() => setOpen(true)}>
                          <UserPlus className="mr-1 h-4 w-4" /> Invite staff
                        </Button>
                      ) : undefined
                    }
                  />
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {securityOf && <StaffSecurityDialog staff={securityOf} isSelf={securityOf.id === session?.user.id} onClose={() => setSecurityOf(null)} />}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{signIn ? "Invite staff member" : "Add field member"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={form.handleSubmit((d) => invite.mutate(d))} className="grid gap-3">
            <Controller
              control={form.control}
              name="signIn"
              render={({ field }) => (
                <div role="radiogroup" aria-label="Will they sign in?" className="grid grid-cols-2 gap-2">
                  {[
                    { v: true, t: "Uses the system", d: "Gets an email invite and a role" },
                    { v: false, t: "Field member", d: "Installer or technician who won't sign in" },
                  ].map((o) => (
                    <button
                      key={String(o.v)}
                      type="button"
                      role="radio"
                      aria-checked={field.value === o.v}
                      onClick={() => field.onChange(o.v)}
                      className={`rounded-lg border p-2.5 text-left text-xs ${field.value === o.v ? "border-primary bg-primary/5" : "border-border hover:bg-accent"}`}
                    >
                      <span className="block text-sm font-medium">{o.t}</span>
                      <span className="text-muted-foreground">{o.d}</span>
                    </button>
                  ))}
                </div>
              )}
            />
            {!signIn && (
              <p className="text-xs text-muted-foreground">
                They get a staff number customers can search to rate them, and you can assign them jobs. They don't use a paid seat. You can give them sign-in later.
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="fullName">Full name</Label>
              <Input id="fullName" {...form.register("fullName")} />
              {form.formState.errors.fullName && (
                <p className="text-xs text-danger">{form.formState.errors.fullName.message}</p>
              )}
            </div>
            {signIn && <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" {...form.register("email")} />
              {form.formState.errors.email && (
                <p className="text-xs text-danger">{form.formState.errors.email.message}</p>
              )}
            </div>}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="phone">Phone</Label>
                <Input id="phone" {...form.register("phone")} placeholder="0712 345 678" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="department">Department</Label>
                <Input id="department" placeholder="Customer Care" {...form.register("department")} />
              </div>
            </div>
            {signIn && <div className="space-y-1.5">
              <Label>Roles</Label>
              <Controller
                control={form.control}
                name="roleIds"
                render={({ field }) => (
                  <div className="flex flex-wrap gap-2">
                    {(roles ?? []).map((r) => {
                      const checked = field.value.includes(r.id);
                      return (
                        <button
                          type="button"
                          key={r.id}
                          onClick={() =>
                            field.onChange(
                              checked ? field.value.filter((x) => x !== r.id) : [...field.value, r.id],
                            )
                          }
                          className={`rounded-md border px-3 py-1 text-xs transition-colors ${
                            checked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-card hover:bg-accent"
                          }`}
                        >
                          {r.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              />
              {form.formState.errors.roleIds && (
                <p className="text-xs text-danger">{form.formState.errors.roleIds.message as string}</p>
              )}
            </div>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={invite.isPending}>
                {invite.isPending ? "Saving…" : signIn ? "Send invitation" : "Add member"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!grantTarget} onOpenChange={(o) => !o && setGrantTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Give sign-in to {grantTarget?.fullName}</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (grantEmail.trim() && grantRoles.length) grant.mutate();
            }}
          >
            <p className="text-xs text-muted-foreground">They keep their staff number and ratings. This uses a seat on your plan.</p>
            <div className="space-y-1.5">
              <Label htmlFor="grant-email">Email</Label>
              <Input id="grant-email" type="email" value={grantEmail} onChange={(e) => setGrantEmail(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label>Roles</Label>
              <div className="flex flex-wrap gap-2">
                {(roles ?? []).map((r) => {
                  const on = grantRoles.includes(r.id);
                  return (
                    <button
                      type="button"
                      key={r.id}
                      aria-pressed={on}
                      onClick={() => setGrantRoles((x) => (on ? x.filter((i) => i !== r.id) : [...x, r.id]))}
                      className={`rounded-md border px-3 py-1 text-xs ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-accent"}`}
                    >
                      {r.name}
                    </button>
                  );
                })}
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setGrantTarget(null)}>Cancel</Button>
              <Button type="submit" disabled={grant.isPending || !grantEmail.trim() || !grantRoles.length}>
                {grant.isPending ? "Sending…" : "Send invitation"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editTarget} onOpenChange={(o) => !o && setEditTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit roles — {editTarget?.fullName}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Reassign roles after hire. Owner roles cannot be changed. Written to the audit log.
            </p>
            <div className="flex flex-wrap gap-2">
              {(roles ?? []).map((r) => {
                const checked = editRoleIds.includes(r.id);
                return (
                  <button
                    type="button"
                    key={r.id}
                    onClick={() =>
                      setEditRoleIds((ids) =>
                        checked ? ids.filter((x) => x !== r.id) : [...ids, r.id],
                      )
                    }
                    className={`rounded-md border px-3 py-1 text-xs transition-colors ${
                      checked
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card hover:bg-accent"
                    }`}
                  >
                    {r.name}
                  </button>
                );
              })}
            </div>
            {editRoleIds.length === 0 && (
              <p className="text-xs text-danger">Pick at least one role.</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button
              disabled={updateRoles.isPending || editRoleIds.length === 0}
              onClick={() => updateRoles.mutate()}
            >
              {updateRoles.isPending ? "Saving…" : "Save roles"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!statusTarget} onOpenChange={(o) => !o && setStatusTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {statusTarget?.status === "suspended" ? "Suspend" : "Reactivate"} {statusTarget?.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {statusTarget?.status === "suspended"
                ? "They lose console access immediately. This is written to the audit log."
                : "They regain access with their existing roles. Audited."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={
                statusTarget?.status === "suspended"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              onClick={() => statusTarget && setStatus.mutate(statusTarget)}
            >
              Confirm
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
