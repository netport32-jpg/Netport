import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Pencil, Trash2, Sparkles, Zap, EyeOff, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { VISIBILITY_LABEL, packageFacts, validityOf, validityShort } from "@/lib/packages";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { PackageEditor, type PackageEditorResult } from "@/components/admin/plans/PackageEditor";
import type { Plan } from "@/lib/types";

export default function AdminPlansPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canEdit = can("plans.manage");
  const { data: plans, isLoading } = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans });
  const [editing, setEditing] = useState<Plan | null>(null);
  const [open, setOpen] = useState(false);
  const [deleteId, setDeleteId] = useState<Plan | null>(null);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["admin", "plans"] });
    qc.invalidateQueries({ queryKey: ["plans"] });
  };

  const save = useMutation({
    mutationFn: async ({ payload, allowlist }: PackageEditorResult) => {
      const saved = editing ? await adminApi.updatePlan(editing.id, payload) : await adminApi.createPlan(payload);
      if (allowlist) await adminApi.setPlanAllowlist(saved.id, allowlist);
      return saved;
    },
    onSuccess: () => {
      toast({ title: editing ? "Package updated" : "Package created" });
      invalidate();
      setOpen(false);
      setEditing(null);
    },
    onError: (e) => toast({ title: "Couldn't save package", description: errorMessage(e), variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => adminApi.deletePlan(id),
    onSuccess: () => {
      toast({ title: "Package deleted" });
      invalidate();
      setDeleteId(null);
    },
    onError: (e) => toast({ title: "Couldn't delete", description: errorMessage(e), variant: "destructive" }),
  });

  const openEditor = (p: Plan | null) => {
    setEditing(p);
    setOpen(true);
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Packages</h1>
          <p className="text-sm text-muted-foreground">
            Speed, price, how long it lasts, data and who can buy it.
          </p>
        </div>
        {canEdit && (
          <Button onClick={() => openEditor(null)}>
            <Plus className="mr-1 h-4 w-4" /> New package
          </Button>
        )}
      </header>

      {!isLoading && (plans?.length ?? 0) === 0 ? (
        <EmptyState
          icon={Zap}
          title="No packages yet"
          description="Create a package so new customers can be assigned a speed and price."
          action={
            canEdit ? (
              <Button onClick={() => openEditor(null)}>
                <Plus className="mr-1 h-4 w-4" /> Create package
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {plans?.map((p) => (
            <article key={p.id} className="relative flex flex-col rounded-xl border border-border bg-card p-5 shadow-xs">
              {(p.badge || p.isPopular) && (
                <span className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-md bg-signal-soft px-2 py-0.5 text-[10px] font-bold uppercase text-warning">
                  <Sparkles className="h-3 w-3" /> {p.badge ?? "Popular"}
                </span>
              )}
              <div className="flex items-center gap-2">
                <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary-soft text-primary">
                  <Zap className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h3 className="truncate text-base font-semibold">{p.name}</h3>
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{p.kind ?? "pppoe"}</p>
                </div>
              </div>
              <ul className="mt-3 space-y-0.5 text-sm">
                {packageFacts(p).map((f) => (
                  <li key={f} className="num">{f}</li>
                ))}
              </ul>
              {p.description && <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{p.description}</p>}
              <div className="mt-auto pt-4">
                <p className="text-lg font-semibold">
                  <Money amount={p.price} />
                  <span className="text-xs font-normal text-muted-foreground"> / {validityShort(validityOf(p))}</span>
                </p>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    {p.visibility && p.visibility !== "public" ? <EyeOff className="h-3 w-3" /> : <Users className="h-3 w-3" />}
                    {VISIBILITY_LABEL[p.visibility ?? "public"]}
                  </span>
                  <span>· {p.isActive ? "On sale" : "Not on sale"}</span>
                  {p.serviceProfile && <span className="font-mono">· {p.serviceProfile}</span>}
                </p>
              </div>
              {canEdit && (
                <div className="mt-3 flex gap-2 border-t border-border pt-3">
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => openEditor(p)}>
                    <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger hover:bg-danger-soft"
                    onClick={() => setDeleteId(p)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${editing.name}` : "New package"}</DialogTitle>
          </DialogHeader>
          {open && <PackageEditor key={editing?.id ?? "new"} plan={editing} saving={save.isPending} onCancel={() => setOpen(false)} onSave={(r) => save.mutate(r)} />}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={(o) => !o && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteId?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Customers on it keep it until they change. Nobody new can buy it. This is audited.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteId && remove.mutate(deleteId.id)}
            >
              Delete package
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
