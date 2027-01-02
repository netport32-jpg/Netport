import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RoleLimitsEditor } from "@/components/admin/settings/RoleLimitsEditor";
import { Copy, Save, Trash2, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { advancedApi } from "@/lib/advanced-api";
import { errorMessage } from "@/lib/api";
import { IMPLIED_PERMISSIONS, MODULE_LABELS, PERMISSIONS_BY_MODULE, type PermissionCode, type PermissionModule } from "@/lib/rbac";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import type { StaffRole } from "@/lib/advanced-types";

export default function AdminRolesPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const { data: roles } = useQuery({ queryKey: ["adv", "roles"], queryFn: advancedApi.listRoles });

  const offered = useQuery({ queryKey: ["adv", "permissions"], queryFn: advancedApi.permissionCodes });
  /** Tax invoices are listed only once NetPort opened them for this ISP. */
  const inModule = (mod: PermissionModule) => PERMISSIONS_BY_MODULE[mod].filter((p) => !p.code.startsWith("tax.") || offered.data?.includes(p.code));
  const offeredCount = (Object.keys(PERMISSIONS_BY_MODULE) as PermissionModule[]).reduce((a, m) => a + inModule(m).length, 0);

  const [activeId, setActiveId] = useState<string | null>(null);
  const active = roles?.find((r) => r.id === activeId) ?? roles?.[0];
  const [draft, setDraft] = useState<Set<PermissionCode> | null>(null);
  const [cloneOpen, setCloneOpen] = useState<StaffRole | null>(null);
  const [cloneName, setCloneName] = useState("");
  const [cloneDescription, setCloneDescription] = useState("");
  const [cloneError, setCloneError] = useState<string | null>(null);

  const nameTaken = useMemo(() => {
    const t = cloneName.trim().toLowerCase();
    if (!t) return false;
    return (roles ?? []).some((r) => r.name.toLowerCase() === t);
  }, [cloneName, roles]);

  const current = useMemo<Set<PermissionCode>>(() => {
    if (draft) return draft;
    return new Set((active?.permissions ?? []) as PermissionCode[]);
  }, [draft, active]);

  const dirty = useMemo(() => {
    if (!active || !draft) return false;
    if (draft.size !== active.permissions.length) return true;
    return active.permissions.some((p) => !draft.has(p as PermissionCode));
  }, [active, draft]);

  const update = useMutation({
    mutationFn: (input: { id: string; permissions: PermissionCode[] }) =>
      advancedApi.updateRolePermissions(input.id, input.permissions),
    onSuccess: () => {
      toast({ title: "Permissions updated" });
      qc.invalidateQueries({ queryKey: ["adv", "roles"] });
      setDraft(null);
    },
  });

  const clone = useMutation({
    mutationFn: (input: { sourceRoleId: string; name: string; description?: string }) =>
      advancedApi.cloneRole(input.sourceRoleId, input.name, input.description),
    onSuccess: (r) => {
      toast({ title: `Created "${r.name}"`, description: "You can now edit its permissions below." });
      qc.invalidateQueries({ queryKey: ["adv", "roles"] });
      setCloneOpen(null);
      setCloneName("");
      setCloneDescription("");
      setCloneError(null);
      setActiveId(r.id);
    },
    onError: (err: unknown) => setCloneError(errorMessage(err)),
  });

  const del = useMutation({
    mutationFn: (id: string) => advancedApi.deleteRole(id),
    onSuccess: () => {
      toast({ title: "Role deleted" });
      qc.invalidateQueries({ queryKey: ["adv", "roles"] });
      setActiveId(null);
    },
    onError: (err: { message?: string }) => toast({ title: err?.message ?? "Couldn't delete", variant: "destructive" }),
  });

  const togglePerm = (p: PermissionCode) => {
    const next = new Set(current);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setDraft(next);
  };

  const toggleModule = (mod: PermissionModule, on: boolean) => {
    const next = new Set(current);
    inModule(mod).forEach((p) => (on ? next.add(p.code) : next.delete(p.code)));
    setDraft(next);
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight">Roles & permissions</h1>
        <p className="text-sm text-muted-foreground">5 preset bundles. Clone any to create a custom role.</p>
      </header>

      <div className="grid gap-4 md:grid-cols-[260px_1fr]">
        {/* Roles list */}
        <aside className="space-y-1 rounded-2xl border border-border/60 bg-card p-2">
          {(roles ?? []).map((r) => (
            <button
              key={r.id}
              onClick={() => { setActiveId(r.id); setDraft(null); }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors ${active?.id === r.id ? "bg-primary/10 text-primary" : "hover:bg-muted"
                }`}
            >
              <span className="flex items-center gap-2 truncate">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span className="truncate">{r.name}</span>
              </span>
              {r.isPreset ? (
                <Badge variant="outline" className="shrink-0 text-[9px]">Preset</Badge>
              ) : (
                <Badge variant="secondary" className="shrink-0 text-[9px]">Custom</Badge>
              )}
            </button>
          ))}
        </aside>

        {/* Editor */}
        {active && (
          <section className="rounded-2xl border border-border/60 bg-card p-5">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold">{active.name}</h2>
                <p className="text-xs text-muted-foreground">{active.description}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  {current.size} of {offeredCount} permissions
                </p>
              </div>
              <div className="flex items-center gap-2">
                {can("roles.manage") && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => { setCloneOpen(active); setCloneName(`${active.name} (copy)`); setCloneDescription(""); setCloneError(null); }}>
                      <Copy className="mr-1 h-3.5 w-3.5" /> Clone
                    </Button>
                    {!active.isPreset && (
                      <Button variant="outline" size="sm" onClick={() => del.mutate(active.id)}>
                        <Trash2 className="mr-1 h-3.5 w-3.5 text-destructive" /> Delete
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={!dirty || update.isPending}
                      onClick={() => update.mutate({ id: active.id, permissions: Array.from(current) })}
                    >
                      <Save className="mr-1 h-3.5 w-3.5" /> Save
                    </Button>
                  </>
                )}
              </div>
            </header>

            {active.slug !== "super_admin" && active.permissions.includes("customers.extend") && (
              <RoleLimitsEditor role={active} canEdit={can("roles.manage")} />
            )}

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {(Object.keys(PERMISSIONS_BY_MODULE) as PermissionModule[]).map((mod) => {
                const perms = inModule(mod);
                const allOn = perms.every((p) => current.has(p.code));
                const someOn = perms.some((p) => current.has(p.code));
                return (
                  <div key={mod} className="rounded-xl border border-border/60 bg-background p-4">
                    <div className="flex items-center justify-between border-b border-border/60 pb-2">
                      <h3 className="font-display text-sm font-bold">{MODULE_LABELS[mod]}</h3>
                      <button
                        type="button"
                        disabled={!can("roles.manage")}
                        onClick={() => toggleModule(mod, !allOn)}
                        className="text-[11px] font-medium text-primary hover:underline disabled:opacity-50"
                      >
                        {allOn ? "Clear" : someOn ? "Select all" : "Select all"}
                      </button>
                    </div>
                    <ul className="mt-2 space-y-2">
                      {perms.map((p) => {
                        // Held through a wider permission (e.g. "See all customers" includes "Find a customer").
                        const via = (Object.keys(IMPLIED_PERMISSIONS) as PermissionCode[]).find(
                          (k) => current.has(k) && IMPLIED_PERMISSIONS[k]?.includes(p.code),
                        );
                        return (
                        <li key={p.code} className="flex items-start gap-2">
                          <Checkbox
                            id={p.code}
                            checked={current.has(p.code) || !!via}
                            disabled={!can("roles.manage") || !!via}
                            onCheckedChange={() => togglePerm(p.code)}
                            className="mt-0.5"
                          />
                          <label htmlFor={p.code} className="flex-1 cursor-pointer text-xs">
                            <span className="font-medium">{p.label}</span>
                            <span className="block text-[10px] text-muted-foreground">{p.description}</span>
                            <span className="mt-0.5 inline-block rounded bg-muted px-1 py-0.5 font-mono text-[9px] text-muted-foreground">
                              {p.code}
                            </span>
                            {via && <span className="ml-1 text-[10px] text-muted-foreground">included</span>}
                          </label>
                        </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <Dialog
        open={!!cloneOpen}
        onOpenChange={(o) => {
          if (!o) {
            setCloneOpen(null);
            setCloneName("");
            setCloneDescription("");
            setCloneError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clone "{cloneOpen?.name}"</DialogTitle>
            <DialogDescription>
              Permissions will be copied from the preset and become fully editable on the new role.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="clone-name">New role name</Label>
              <Input
                id="clone-name"
                autoFocus
                placeholder='e.g. "Senior Customer Service"'
                value={cloneName}
                onChange={(e) => { setCloneName(e.target.value); setCloneError(null); }}
                aria-invalid={nameTaken}
              />
              {nameTaken && (
                <p className="text-xs text-destructive">A role with this name already exists.</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="clone-desc">Description <span className="text-muted-foreground">(optional)</span></Label>
              <Textarea
                id="clone-desc"
                rows={2}
                placeholder={`Custom — based on ${cloneOpen?.name ?? "preset"}`}
                value={cloneDescription}
                onChange={(e) => setCloneDescription(e.target.value)}
                maxLength={200}
              />
            </div>
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Sparkles className="h-3 w-3" /> {cloneOpen?.permissions.length ?? 0} permissions will be copied over.
            </p>
            {cloneError && <p className="text-xs text-destructive">{cloneError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCloneOpen(null)}>Cancel</Button>
            <Button
              disabled={!cloneName.trim() || nameTaken || clone.isPending}
              onClick={() =>
                cloneOpen && clone.mutate({
                  sourceRoleId: cloneOpen.id,
                  name: cloneName.trim(),
                  description: cloneDescription.trim() || undefined,
                })
              }
            >
              {clone.isPending ? "Creating…" : "Create role"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
