import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Plus, Search, Ban, PlayCircle, Trash2, RotateCcw, Download, Building2, UserPlus,
} from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { DemoBadge } from "@/components/shared/DemoBadge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { TenantDetailPanel } from "@/components/platform/TenantDetailPanel";
import { ClosingRequestsCard } from "@/components/platform/ClosingRequestsCard";
import { useAuth } from "@/stores/auth";
import { OperatorChecklist } from "@/components/platform/OperatorChecklist";
import { platformApi } from "@/lib/platform-api";
import type { CreateTenantInput, Tenant, TenantPlan, TenantPlanTier, TenantStatus } from "@/lib/platform-types";
import { downloadText, errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/format";
import { priceLine, TRIAL } from "@/config/pricing";
import { SITE } from "@/config/site";

const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

type StatusFilter = TenantStatus | "all" | "deleted";

export default function PlatformTenantsPage() {
  const qc = useQueryClient();
  const isOwner = (useAuth((s) => s.session?.platformRole) ?? "owner") === "owner";
  const [status, setStatus] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "suspend" | "delete" | "reactivate" | "restore"; tenant: Tenant; reason?: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "tenants", status, debouncedSearch],
    queryFn: async () => {
      const search = debouncedSearch || undefined;
      if (status !== "deleted") return platformApi.listTenants({ status: status === "all" ? undefined : status, search });
      return (await platformApi.listTenants({ includeDeleted: true, search })).filter((t) => t.deletedAt);
    },
  });
  const { data: plans = [] } = useQuery({ queryKey: ["plat", "plans"], queryFn: platformApi.listPlans, staleTime: 5 * 60_000 });
  const { data: metrics } = useQuery({ queryKey: ["plat", "metrics"], queryFn: platformApi.metrics, staleTime: 60_000 });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["plat", "tenants"] });
    qc.invalidateQueries({ queryKey: ["plat", "metrics"] });
    qc.invalidateQueries({ queryKey: ["plat", "audit"] });
    if (selectedId) qc.invalidateQueries({ queryKey: ["plat", "tenant", selectedId] });
  };

  const create = useMutation({
    mutationFn: platformApi.createTenant,
    onSuccess: (t) => {
      toast({
        title: "Tenant provisioned",
        description: `${t.name} is on trial. Invitation emailed to ${t.ownerEmail}. Recorded in the audit log.`,
      });
      setCreateOpen(false);
      invalidate();
      setSelectedId(t.id);
    },
    onError: fail("Could not create tenant"),
  });
  const suspend = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => platformApi.suspendTenant(id, reason),
    onSuccess: (t) => {
      toast({ title: "Tenant suspended", description: `${t.name} blocked. Action recorded in the audit log.` });
      invalidate();
      setConfirm(null);
    },
    onError: fail("Could not suspend tenant"),
  });
  const reactivate = useMutation({
    mutationFn: (id: string) => platformApi.reactivateTenant(id),
    onSuccess: (t) => {
      toast({ title: "Tenant reactivated", description: `${t.name} restored. Action recorded in the audit log.` });
      invalidate();
      setConfirm(null);
    },
    onError: fail("Could not reactivate tenant"),
  });
  const del = useMutation({
    mutationFn: (id: string) => platformApi.deleteTenant(id),
    onSuccess: () => {
      toast({ title: "ISP deleted", description: "Everyone is signed out. You can restore it for 30 days under the Deleted filter." });
      setSelectedId(null);
      invalidate();
      setConfirm(null);
    },
    onError: fail("Could not delete tenant"),
  });
  const restore = useMutation({
    mutationFn: (id: string) => platformApi.restoreTenant(id),
    onSuccess: (t) => {
      toast({ title: "ISP restored", description: `${t.name} can sign in again. Recorded in the audit log.` });
      invalidate();
      setConfirm(null);
    },
    onError: fail("Could not restore the ISP"),
  });
  const changePlan = useMutation({
    mutationFn: ({ id, tier }: { id: string; tier: TenantPlanTier }) => platformApi.changePlan(id, tier),
    onSuccess: (t) => {
      toast({ title: "Plan updated", description: `${t.name} is now on ${t.planTier}. Recorded in the audit log.` });
      invalidate();
    },
    onError: fail("Could not change plan"),
  });
  const exportCsv = useMutation({
    mutationFn: platformApi.exportTenantsCsv,
    onSuccess: (csv) => {
      downloadText(`tenants-${new Date().toISOString().slice(0, 10)}.csv`, csv);
      toast({ title: "Tenants exported" });
    },
    onError: fail("Could not export tenants"),
  });

  const busy = suspend.isPending || reactivate.isPending || del.isPending || restore.isPending;
  const isEmptyBootstrap = !isLoading && !isError && (data?.length ?? 0) === 0 && !debouncedSearch && status === "all";
  const filteredEmpty = !isLoading && !isError && (data?.length ?? 0) === 0 && !isEmptyBootstrap;

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Tenants (ISPs)</h1>
          <p className="text-sm text-muted-foreground">
            Provision and manage ISP workspaces.
            {metrics ? (
              <> {metrics.newSignupsThisMonth} signup{metrics.newSignupsThisMonth === 1 ? "" : "s"} this month · {metrics.tenantsTrial} on trial.</>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link to={SITE.routes.signup} target="_blank" rel="noreferrer">
              <UserPlus className="mr-1 h-4 w-4" /> Open signup
            </Link>
          </Button>
          <Button variant="outline" size="sm" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            <Download className="mr-1 h-4 w-4" /> Export CSV
          </Button>
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger asChild>
              <Button size="sm"><Plus className="mr-1 h-4 w-4" /> New tenant</Button>
            </DialogTrigger>
            <CreateTenantDialog plans={plans} onSubmit={(v) => create.mutate(v)} loading={create.isPending} />
          </Dialog>
        </div>
      </header>

      <ClosingRequestsCard canReopen={isOwner} />

      {isEmptyBootstrap ? (
        <OperatorChecklist
          onCreateTenant={() => setCreateOpen(true)}
          signupCount={metrics?.newSignupsThisMonth}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, slug, or owner email"
                className="pl-9"
              />
            </div>
            <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="trial">Trial</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="past_due">Past due</SelectItem>
                <SelectItem value="suspended">Suspended</SelectItem>
                <SelectItem value="deleted">Deleted</SelectItem>
              </SelectContent>
            </Select>
            {(debouncedSearch || status !== "all") && (
              <Button variant="ghost" size="sm" onClick={() => { setSearch(""); setStatus("all"); }}>
                Clear
              </Button>
            )}
          </div>

          <div className="overflow-hidden rounded-xl border border-border/60 bg-card">
            <Table>
              <TableHeader>
                <TableRow className="h-9 bg-surface-sunken hover:bg-surface-sunken">
                  <TableHead className="text-xs font-medium">Tenant</TableHead>
                  <TableHead className="text-xs font-medium">Owner</TableHead>
                  <TableHead className="text-xs font-medium">Plan</TableHead>
                  <TableHead className="text-right text-xs font-medium">Subscribers</TableHead>
                  <TableHead className="text-right text-xs font-medium">MRR</TableHead>
                  <TableHead className="text-xs font-medium">Status</TableHead>
                  <TableHead className="text-xs font-medium">Next invoice</TableHead>
                  <TableHead className="text-right text-xs font-medium">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <TableRow key={i}><TableCell colSpan={8}><Skeleton className="h-9 w-full" /></TableCell></TableRow>
                  ))
                ) : isError ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-8 text-center text-sm text-destructive">{errorMessage(error)}</TableCell>
                  </TableRow>
                ) : filteredEmpty ? (
                  <TableRow>
                    <TableCell colSpan={8} className="p-0">
                      <EmptyState
                        icon={Building2}
                        title="No tenants match"
                        description="Clear filters or create a new ISP workspace."
                        action={
                          <Button size="sm" variant="outline" onClick={() => { setSearch(""); setStatus("all"); }}>
                            Clear filters
                          </Button>
                        }
                      />
                    </TableCell>
                  </TableRow>
                ) : data?.map((t) => (
                  <TableRow
                    key={t.id}
                    className={t.deletedAt ? "h-11" : "h-11 cursor-pointer hover:bg-accent/50"}
                    onClick={() => !t.deletedAt && setSelectedId(t.id)}
                  >
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2 font-medium">{t.name}{t.demoSince ? <DemoBadge /> : null}</div>
                      <div className="font-mono text-xs text-muted-foreground">{t.slug} · {t.country}</div>
                    </TableCell>
                    <TableCell className="text-sm">
                      <div className="font-medium">{t.ownerName}</div>
                      <div className="text-xs text-muted-foreground">{t.ownerEmail}</div>
                    </TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Select
                        value={t.planTier}
                        disabled={changePlan.isPending || !!t.deletedAt}
                        onValueChange={(v) => changePlan.mutate({ id: t.id, tier: v as TenantPlanTier })}
                      >
                        <SelectTrigger className="h-8 w-36"><SelectValue>{plans.find((p) => p.id === t.planTier)?.name ?? t.planTier}</SelectValue></SelectTrigger>
                        <SelectContent>
                          {plans.map((p) => (
                            <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-right num text-sm">{t.customerCount.toLocaleString("en-KE")}</TableCell>
                    <TableCell className="text-right"><Money amount={t.mrrKes} className="text-sm font-semibold" /></TableCell>
                    <TableCell>
                      <StatusBadge status={t.status} title={t.suspendedReason} />
                      {t.secondIspWaiting ? <StatusBadge status="pending" label="Second ISP: needs your OK" tone="warning" /> : null}
                      {t.deletedAt && t.scheduledPurgeAt ? (
                        <div className="mt-0.5 whitespace-nowrap text-xs text-danger">Erased on {formatDate(t.scheduledPurgeAt)}</div>
                      ) : null}
                      {t.daysOverdue ? (
                        <div className="mt-0.5 text-[10px] text-danger">{t.daysOverdue}d overdue</div>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{t.deletedAt ? "" : formatDate(t.nextInvoiceAt)}</TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-end gap-0.5">
                        {t.status === "suspended" || t.status === "past_due" ? (
                          <Button size="sm" variant="ghost" className="text-success" title="Reactivate" onClick={() => setConfirm({ kind: "reactivate", tenant: t })}>
                            <PlayCircle className="h-3.5 w-3.5" />
                          </Button>
                        ) : t.status !== "cancelled" ? (
                          <Button size="sm" variant="ghost" className="text-destructive" title="Suspend" onClick={() => setConfirm({ kind: "suspend", tenant: t })}>
                            <Ban className="h-3.5 w-3.5" />
                          </Button>
                        ) : null}
                        {t.deletedAt ? (
                          <Button size="sm" variant="outline" onClick={() => setConfirm({ kind: "restore", tenant: t })}>
                            <RotateCcw className="mr-1 h-3.5 w-3.5" /> Restore
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" className="text-destructive" title="Delete" onClick={() => setConfirm({ kind: "delete", tenant: t })}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      <Sheet open={!!selectedId} onOpenChange={(o) => !o && setSelectedId(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>Tenant detail</SheetTitle>
            <SheetDescription>Plan, owner contact, deployment, and billing for this ISP.</SheetDescription>
          </SheetHeader>
          <div className="mt-4">
            {selectedId ? (
              <TenantDetailPanel
                tenantId={selectedId}
                onSuspend={(t) => setConfirm({ kind: "suspend", tenant: t })}
                onReactivate={(t) => setConfirm({ kind: "reactivate", tenant: t })}
              />
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "suspend" && `Suspend ${confirm.tenant.name}?`}
              {confirm?.kind === "reactivate" && `Reactivate ${confirm.tenant.name}?`}
              {confirm?.kind === "delete" && `Delete ${confirm.tenant.name}?`}
              {confirm?.kind === "restore" && `Restore ${confirm.tenant.name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "suspend" &&
                "End-customer services for this ISP will be blocked until reactivated. This will be recorded in the audit log."}
              {confirm?.kind === "reactivate" &&
                "Services resume immediately. Confirm outstanding invoices are settled. This will be recorded in the audit log."}
              {confirm?.kind === "delete" &&
                "Staff and customers are signed out now. You can restore it for 30 days. After that its customers, payments and settings can be erased for good. NetPort's own invoices for this ISP are kept for tax."}
              {confirm?.kind === "restore" &&
                "Staff and customers can sign in again straight away, and nothing is erased. If it has unpaid bills, it will be paused again by the usual rules."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirm?.kind === "suspend" && (
            <div className="space-y-2">
              <Label htmlFor="reason">Reason (logged to audit)</Label>
              <Textarea
                id="reason"
                placeholder="Non-payment, ToS violation, etc."
                maxLength={200}
                value={confirm.reason ?? ""}
                onChange={(e) => setConfirm({ ...confirm, reason: e.target.value })}
              />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                if (!confirm) return;
                if (confirm.kind === "suspend") {
                  const reason = confirm.reason?.trim() ?? "";
                  suspend.mutate({ id: confirm.tenant.id, reason: reason.length >= 3 ? reason : "Manual suspension" });
                }
                if (confirm.kind === "reactivate") reactivate.mutate(confirm.tenant.id);
                if (confirm.kind === "delete") del.mutate(confirm.tenant.id);
                if (confirm.kind === "restore") restore.mutate(confirm.tenant.id);
              }}
            >
              {confirm?.kind === "suspend" ? "Suspend" : confirm?.kind === "reactivate" ? "Reactivate" : confirm?.kind === "restore" ? "Restore" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function CreateTenantDialog({
  plans, onSubmit, loading,
}: { plans: TenantPlan[]; onSubmit: (v: CreateTenantInput) => void; loading: boolean }) {
  const [v, setV] = useState({
    name: "",
    slug: "",
    ownerName: "",
    ownerEmail: "",
    ownerPhone: "",
    country: "KE",
    planTier: "starter" as TenantPlanTier,
  });
  const slugFromName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const valid =
    v.name.trim().length >= 2 &&
    !!v.slug &&
    v.ownerName.trim().length >= 2 &&
    !!v.ownerEmail &&
    !!v.ownerPhone &&
    /^[A-Za-z]{2}$/.test(v.country);

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Provision new tenant</DialogTitle>
        <DialogDescription>
          Adds an ISP on a {TRIAL.days}-day trial (no customer limit) and emails the owner an invitation.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="grid gap-1.5">
          <Label>ISP name</Label>
          <Input
            value={v.name}
            onChange={(e) => setV({ ...v, name: e.target.value, slug: v.slug || slugFromName(e.target.value) })}
            placeholder="Westlands Fibre Ltd"
          />
        </div>
        <div className="grid gap-1.5">
          <Label>Slug</Label>
          <Input value={v.slug} onChange={(e) => setV({ ...v, slug: slugFromName(e.target.value) })} placeholder="westlands-fibre" />
          <p className="text-[11px] text-muted-foreground">
            Branding & tenant routes: <span className="font-mono">{v.slug || "your-slug"}</span>
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>Owner name</Label>
            <Input value={v.ownerName} onChange={(e) => setV({ ...v, ownerName: e.target.value })} placeholder="Jane Wanjiku" />
          </div>
          <div className="grid gap-1.5">
            <Label>Country (ISO)</Label>
            <Input maxLength={2} value={v.country} onChange={(e) => setV({ ...v, country: e.target.value.toUpperCase() })} placeholder="KE" />
          </div>
          <div className="grid gap-1.5">
            <Label>Owner email</Label>
            <Input type="email" value={v.ownerEmail} onChange={(e) => setV({ ...v, ownerEmail: e.target.value })} placeholder="owner@example.co.ke" />
          </div>
          <div className="grid gap-1.5">
            <Label>Owner phone</Label>
            <Input type="tel" inputMode="numeric" value={v.ownerPhone} onChange={(e) => setV({ ...v, ownerPhone: e.target.value })} placeholder="0712 345 678" />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label>Starting plan</Label>
          <Select value={v.planTier} onValueChange={(p) => setV({ ...v, planTier: p as TenantPlanTier })}>
            <SelectTrigger><SelectValue>{plans.find((p) => p.id === v.planTier)?.name ?? v.planTier}</SelectValue></SelectTrigger>
            <SelectContent>
              {plans.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name} · {priceLine(p)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <DialogFooter>
        <Button
          disabled={loading || !valid}
          onClick={() => onSubmit({ ...v, name: v.name.trim(), ownerName: v.ownerName.trim() })}
        >
          {loading ? "Provisioning…" : "Provision tenant"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
