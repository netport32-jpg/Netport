import { useState } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Mail, Phone, Hash, CalendarDays, Pause, Play, Pencil,
  CreditCard, Wallet, Trash2, Banknote,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money } from "@/components/ui/money";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { CustomerPackagesPanel } from "@/components/admin/customers/CustomerPackagesPanel";
import { CustomerDevicesPanel } from "@/components/admin/customers/CustomerDevicesPanel";
import { CustomerFieldsCard } from "@/components/admin/customers/CustomFields";
import { MarketingConsentCard } from "@/components/admin/customers/MarketingConsentCard";
import { CustomerKycCard } from "@/components/admin/customers/CustomerKycCard";
import { PausePlanButton } from "@/components/admin/customers/PausePlanButton";
import { CustomerLocationCard } from "@/components/admin/customers/CustomerLocationCard";
import { CustomerUsageSection } from "@/components/admin/customers/CustomerUsageSection";
import { CustomerFieldWorkPanel } from "@/components/admin/customers/CustomerFieldWorkPanel";
import { ExtendButton } from "@/components/admin/customers/control/ExtendDialog";
import { PortalPasswordMenu } from "@/components/admin/customers/control/PortalPasswordMenu";
import { CredentialActions } from "@/components/admin/customers/control/CredentialActions";
import { CustomerSessionsPanel } from "@/components/admin/customers/control/CustomerSessionsPanel";
import { CustomerTimeline } from "@/components/admin/customers/control/CustomerTimeline";
import type { ServiceAccount } from "@/lib/router-types";
import type { PaymentProvider, SuspensionReason } from "@/lib/types";
import { SUSPENSION_LABELS, suspensionEffect } from "@/lib/suspension";

export default function AdminCustomerDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can, canAny } = useAdminPermissions();
  const canEdit = can("customers.edit");
  const canApprovePayments = can("payments.approve");
  const canManageNetwork = can("network.manage");
  const canExtend = can("customers.extend");
  const canSuspend = can("customers.suspend");
  const canReveal = can("credentials.reveal");
  const canSeePackages = can("plans.view");
  const canManagePlans = can("plans.manage");
  const [editOpen, setEditOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [planId, setPlanId] = useState("");
  const [creditAmount, setCreditAmount] = useState("");
  const [creditNote, setCreditNote] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payProvider, setPayProvider] = useState<PaymentProvider>("manual");
  const [payRef, setPayRef] = useState("");
  const [payNote, setPayNote] = useState("");
  const [suspendReason, setSuspendReason] = useState("");
  const [suspendWhy, setSuspendWhy] = useState<SuspensionReason | "">("");
  const [saConfirm, setSaConfirm] = useState<{ action: "suspend" | "restore"; sa: ServiceAccount } | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "customer", id],
    queryFn: () => adminApi.getCustomer(id),
    enabled: !!id,
  });

  const email = data?.customer.email;
  const { data: emailStatus } = useQuery({
    // By address, so a corrected one is checked again.
    queryKey: ["admin", "customer", id, "email-status", email],
    queryFn: () => adminApi.getEmailStatus(id),
    enabled: !!email,
  });

  const setStatus = useMutation({
    mutationFn: (input: { status: "active" | "suspended"; reason?: string; suspensionReason?: SuspensionReason }) =>
      adminApi.setCustomerStatus(id, input.status, input.reason, input.suspensionReason),
    onSuccess: (c) => {
      toast({
        title: c.status === "suspended" ? "Account suspended" : "Account activated",
        description: c.status === "suspended" ? suspensionEffect(c.suspension?.reason) : "The router is being told now.",
      });
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
      qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      setSuspendReason("");
      setSuspendWhy("");
    },
    onError: (e) => toast({ title: "Couldn't update status", description: errorMessage(e), variant: "destructive" }),
  });

  const saAccess = useMutation({
    mutationFn: ({ action, saId }: { action: "suspend" | "restore"; saId: string }) =>
      action === "suspend"
        ? adminApi.suspendServiceAccount(saId)
        : adminApi.restoreServiceAccount(saId),
    onSuccess: ({ serviceAccount, command }, vars) => {
      toast({
        title: vars.action === "suspend" ? "Service account suspend queued" : "Service account restore queued",
        description: `${serviceAccount.username} · command ${command.status}. Audited as service_account.${vars.action}.`,
      });
      setSaConfirm(null);
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
      qc.invalidateQueries({ queryKey: ["admin", "router-commands"] });
    },
    onError: (e) =>
      toast({ title: "Couldn't update service account", description: errorMessage(e), variant: "destructive" }),
  });

  const update = useMutation({
    mutationFn: (patch: {
      fullName: string;
      phone: string;
      email: string | null;
      address: string | null;
      area: string | null;
      notes: string | null;
    }) => adminApi.updateCustomer(id, patch),
    onSuccess: () => {
      toast({ title: "Customer updated" });
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
      setEditOpen(false);
    },
    onError: (e) => toast({ title: "Couldn't update", description: errorMessage(e), variant: "destructive" }),
  });

  const { data: plans } = useQuery({
    queryKey: ["admin", "plans"],
    queryFn: adminApi.listPlans,
    enabled: planOpen && can("plans.view"),
  });

  const { data: planQuote, error: planQuoteError, isFetching: quoting } = useQuery({
    queryKey: ["admin", "customer", id, "plan-quote", planId],
    queryFn: () => adminApi.quotePlanChange(id, planId),
    enabled: planOpen && !!planId,
    retry: false,
  });

  const cancelPlanChange = useMutation({
    mutationFn: () => adminApi.cancelPlanChange(id),
    onSuccess: (r) => {
      toast({
        title: "Booked plan change cancelled",
        description: r.refunded > 0 ? `KES ${r.refunded.toLocaleString("en-KE")} returned to the customer's credit.` : undefined,
      });
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
    },
    onError: (e) => toast({ title: "Couldn't cancel the change", description: errorMessage(e), variant: "destructive" }),
  });

  const changePlan = useMutation({
    mutationFn: () => adminApi.changePlan(id, planId),
    onSuccess: (inv) => {
      toast({
        title: inv.status === "paid" ? "Plan change applied" : "Invoice raised",
        description:
          inv.status === "paid"
            ? `${inv.number} was paid from the customer's credit.`
            : `${inv.number} · the change applies when it is paid.`,
      });
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
      qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      setPlanOpen(false);
      setPlanId("");
    },
    onError: (e) => toast({ title: "Couldn't change plan", description: errorMessage(e), variant: "destructive" }),
  });

  const adjustCredit = useMutation({
    mutationFn: () => adminApi.adjustCredit(id, Number(creditAmount), creditNote.trim()),
    onSuccess: (r) => {
      toast({
        title: "Credit adjusted",
        description: `Balance ${r.balance.toLocaleString("en-KE")} KES · ${r.settledInvoices.length} invoice(s) settled.`,
      });
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
      setCreditOpen(false);
      setCreditAmount("");
      setCreditNote("");
    },
    onError: (e) => toast({ title: "Couldn't adjust credit", description: errorMessage(e), variant: "destructive" }),
  });

  const recordPayment = useMutation({
    mutationFn: () =>
      adminApi.recordManualPayment({
        customerId: id,
        amount: Number(payAmount),
        provider: payProvider,
        reference: payRef.trim() || undefined,
        note: payNote.trim() || undefined,
      }),
    onSuccess: () => {
      toast({
        title: "Manual payment recorded",
        description: "Awaiting a second staff member to approve (maker-checker).",
      });
      qc.invalidateQueries({ queryKey: ["admin", "customer", id] });
      qc.invalidateQueries({ queryKey: ["admin", "payments"] });
      setPayOpen(false);
      setPayAmount("");
      setPayRef("");
      setPayNote("");
      setPayProvider("manual");
    },
    onError: (e) => toast({ title: "Couldn't record payment", description: errorMessage(e), variant: "destructive" }),
  });

  const removeCustomer = useMutation({
    mutationFn: () => adminApi.deleteCustomer(id),
    onSuccess: () => {
      toast({ title: "Customer deleted" });
      qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      navigate("/admin/customers");
    },
    onError: (e) => toast({ title: "Couldn't delete", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (error || !data) {
    return (
      <div className="rounded-xl border border-danger/40 bg-danger-soft p-6 text-sm text-danger">
        {error ? errorMessage(error) : "Customer not found."}
        <div className="mt-3">
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/customers">Back to customers</Link>
          </Button>
        </div>
      </div>
    );
  }

  const { customer, payments, subscription, credit, tickets, router, serviceAccounts, legacyPayments = [] } = data;
  const isActive = customer.status === "active";

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link to="/admin/customers">
          <ArrowLeft className="mr-1 h-4 w-4" /> All customers
        </Link>
      </Button>

      <section className="rounded-xl border border-border bg-card p-6 shadow-xs">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="flex items-start gap-4">
            <div className="grid h-14 w-14 place-items-center rounded-xl bg-primary text-xl font-bold text-primary-foreground">
              {customer.fullName.charAt(0)}
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">{customer.fullName}</h1>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <Hash className="h-3.5 w-3.5" /> {customer.accountNumber}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Phone className="h-3.5 w-3.5" /> {customer.phone}
                </span>
                {customer.email && (
                  <span className="inline-flex items-center gap-1.5">
                    <Mail className="h-3.5 w-3.5" /> {customer.email}
                  </span>
                )}
                {customer.email && emailStatus?.problem && (
                  <span className="basis-full text-destructive">{emailStatus.problem.message}</span>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays className="h-3.5 w-3.5" /> Joined {formatDate(customer.createdAt)}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusBadge status={customer.status} />
                {subscription && (
                  <span className="text-xs text-muted-foreground">
                    {subscription.plan?.name ?? "Plan"} · <StatusBadge status={subscription.status} /> · credit{" "}
                    <Money amount={credit} className="text-xs" />
                  </span>
                )}
                {subscription?.scheduledChange && (
                  <span className="inline-flex items-center gap-2 rounded-md bg-primary-soft px-2 py-1 text-xs">
                    Switches to <strong>{subscription.scheduledChange.plan.name}</strong> on{" "}
                    {formatDate(subscription.scheduledChange.effectiveAt)}
                    {canEdit && (
                      <button
                        type="button"
                        className="font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
                        disabled={cancelPlanChange.isPending}
                        onClick={() => cancelPlanChange.mutate()}
                      >
                        Cancel
                      </button>
                    )}
                  </span>
                )}
              </div>
              {customer.suspension && (
                <p className="mt-2 text-sm text-danger">
                  Suspended: {customer.suspension.reason ? SUSPENSION_LABELS[customer.suspension.reason] : "no reason recorded"}
                  {customer.suspension.at && ` since ${formatDate(customer.suspension.at)}`}
                  {customer.suspension.note && ` (${customer.suspension.note})`}. {suspensionEffect(customer.suspension.reason)}
                </p>
              )}
              {(customer.area || customer.address) && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {[customer.area, customer.address].filter(Boolean).join(" · ")}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {canEdit && (
              <Button variant="outline" onClick={() => setEditOpen(true)}>
                <Pencil className="mr-1 h-4 w-4" /> Edit
              </Button>
            )}
            {canEdit && (
              <Button
                variant="outline"
                onClick={() => {
                  setPlanId(subscription?.plan?.id ?? "");
                  setPlanOpen(true);
                }}
              >
                <CreditCard className="mr-1 h-4 w-4" /> Change plan
              </Button>
            )}
            {canEdit && canApprovePayments && (
              <Button variant="outline" onClick={() => setCreditOpen(true)}>
                <Wallet className="mr-1 h-4 w-4" /> Adjust credit
              </Button>
            )}
            {canApprovePayments && (
              <Button variant="outline" onClick={() => setPayOpen(true)}>
                <Banknote className="mr-1 h-4 w-4" /> Record payment
              </Button>
            )}
            {canExtend && <ExtendButton customerId={customer.id} expiresAt={subscription?.expiresAt ?? null} />}
            {canSuspend && <PausePlanButton customerId={customer.id} subscription={subscription ?? null} />}
            {canEdit && <PortalPasswordMenu customerId={customer.id} name={customer.fullName} />}
            {canSuspend && (isActive || customer.status === "suspended") && (
              <AlertDialog
                onOpenChange={(open) => {
                  if (!open) return;
                  setSuspendWhy(customer.suspension?.reason ?? "");
                  setSuspendReason(customer.suspension?.note ?? "");
                }}
              >
                <AlertDialogTrigger asChild>
                  <Button variant="outline" disabled={setStatus.isPending}>
                    <Pause className="mr-1 h-4 w-4" /> {isActive ? "Suspend" : "Change reason"}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {isActive ? `Suspend ${customer.accountNumber}?` : `Why is ${customer.accountNumber} suspended?`}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {isActive
                        ? "Their internet is switched off. The reason decides whether a payment switches it back on."
                        : "The reason decides whether a payment switches their internet back on."}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="suspend-why">Reason</Label>
                      <Select value={suspendWhy} onValueChange={(v) => setSuspendWhy(v as SuspensionReason)}>
                        <SelectTrigger id="suspend-why">
                          <SelectValue placeholder="Choose a reason" />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(SUSPENSION_LABELS).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {suspendWhy && <p className="text-xs text-muted-foreground">{suspensionEffect(suspendWhy)}</p>}
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="suspend-reason">Note for staff (optional)</Label>
                      <Input id="suspend-reason" maxLength={200} value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} />
                    </div>
                  </div>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      disabled={!suspendWhy}
                      onClick={() =>
                        suspendWhy &&
                        setStatus.mutate({
                          status: "suspended",
                          reason: suspendReason.trim() || undefined,
                          suspensionReason: suspendWhy,
                        })
                      }
                    >
                      {isActive ? "Suspend" : "Save"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            {canSuspend && customer.status === "suspended" && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button disabled={setStatus.isPending}>
                    <Play className="mr-1 h-4 w-4" /> Activate
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Activate {customer.accountNumber}?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Their internet is switched back on. If their paid time is over, money waiting on the account
                      is used for a new period first.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => setStatus.mutate({ status: "active" })}>
                      Activate
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            {canEdit && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="ghost" className="text-destructive hover:text-destructive">
                    <Trash2 className="mr-1 h-4 w-4" /> Delete
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete {customer.fullName}?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Soft-deletes the customer account {customer.accountNumber}. This cannot be undone from
                      the console. Audited.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      disabled={removeCustomer.isPending}
                      onClick={() => removeCustomer.mutate()}
                    >
                      {removeCustomer.isPending ? "Deleting…" : "Delete customer"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
        </div>
      </section>

      {(router || (serviceAccounts?.length ?? 0) > 0) && (
        <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <h2 className="mb-3 text-lg font-semibold">Network</h2>
          {router && (
            <p className="mb-3 text-sm">
              CPE <span className="font-mono">{router.ssid ?? router.managementIp}</span> ·{" "}
              <StatusBadge status={router.status === "unknown" ? "offline" : router.status} />
            </p>
          )}
          {(serviceAccounts ?? []).length > 0 && (
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Type</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Username</TableHead>
                    <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
                    {(canManageNetwork || canReveal) && (
                      <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Actions</TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {serviceAccounts.map((sa) => {
                    const saSuspended = sa.status === "suspended";
                    return (
                      <TableRow key={sa.id}>
                        <TableCell className="text-sm uppercase">{sa.type}</TableCell>
                        <TableCell className="font-mono text-xs">{sa.username}</TableCell>
                        <TableCell>
                          <StatusBadge
                            status={saSuspended ? "suspended" : sa.status === "active" ? "active" : "pending"}
                            label={sa.status}
                          />
                        </TableCell>
                        {(canManageNetwork || canReveal) && (
                          <TableCell className="space-x-1 whitespace-nowrap text-right">
                            <CredentialActions accountId={sa.id} username={sa.username} canReveal={canReveal} canChange={canManageNetwork} />
                            {!canManageNetwork ? null : saSuspended ? (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={saAccess.isPending}
                                onClick={() => setSaConfirm({ action: "restore", sa })}
                              >
                                <Play className="mr-1 h-3.5 w-3.5" /> Restore
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={saAccess.isPending}
                                onClick={() => setSaConfirm({ action: "suspend", sa })}
                              >
                                <Pause className="mr-1 h-3.5 w-3.5" /> Suspend
                              </Button>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      )}

      {(serviceAccounts?.length ?? 0) > 0 && <CustomerSessionsPanel customerId={customer.id} canKick={canManageNetwork} />}
      <CustomerUsageSection customerId={customer.id} accountNumber={customer.accountNumber} canSeeChats={can("inbox.view")} />

      <CustomerLocationCard
        customerId={customer.id}
        location={customer.location}
        mapNodeId={customer.mapNodeId}
        canEdit={(canEdit || canManageNetwork) && !customer.locationHidden}
        canSeeMap={can("network.view")}
        hidden={customer.locationHidden}
        area={customer.locationArea}
        requestedAt={customer.locationRequestedAt}
        canRequest={canAny(["customers.edit", "tickets.respond", "jobs.manage", "jobs.work", "network.manage"])}
      />
      <CustomerKycCard customerId={customer.id} kyc={customer.kyc} canEdit={canEdit} />
      <MarketingConsentCard customerId={customer.id} canEdit={canEdit} />
      <CustomerFieldsCard customerId={customer.id} values={customer.customFields ?? {}} externalRef={customer.externalRef} sourceSystem={customer.sourceSystem} canEdit={canEdit} />

      {canSeePackages && <CustomerPackagesPanel customerId={customer.id} tags={customer.tags ?? []} canEdit={canEdit} canManagePlans={canManagePlans} />}
      <CustomerDevicesPanel customerId={customer.id} canEdit={canEdit} />
      <CustomerFieldWorkPanel customerId={customer.id} />

      <AlertDialog open={!!saConfirm} onOpenChange={(o) => !o && setSaConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {saConfirm?.action === "suspend" ? "Suspend" : "Restore"} {saConfirm?.sa.username}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {saConfirm?.action === "suspend"
                ? "Queues a NAS command to disable this PPPoE/hotspot secret and kick the session. Written to the audit log as service_account.suspend."
                : "Queues a NAS command to re-enable this service account. Written to the audit log as service_account.restore."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saAccess.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={
                saConfirm?.action === "suspend"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : undefined
              }
              disabled={saAccess.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (!saConfirm) return;
                saAccess.mutate({ action: saConfirm.action, saId: saConfirm.sa.id });
              }}
            >
              {saAccess.isPending
                ? "Queuing…"
                : saConfirm?.action === "suspend"
                  ? "Suspend"
                  : "Restore"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <section>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Payment history</h2>
          {canApprovePayments && (
            <Button size="sm" variant="outline" onClick={() => setPayOpen(true)}>
              <Banknote className="mr-1 h-3.5 w-3.5" /> Record manual payment
            </Button>
          )}
        </div>
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Date</TableHead>
                <TableHead className="h-9 bg-surface-sunken text-xs font-medium">M-Pesa / ref</TableHead>
                <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Method</TableHead>
                <TableHead className="h-9 bg-surface-sunken text-xs font-medium">Status</TableHead>
                <TableHead className="h-9 bg-surface-sunken text-right text-xs font-medium">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                    No payments yet.
                  </TableCell>
                </TableRow>
              ) : (
                payments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="text-sm text-muted-foreground num">{formatDate(p.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{p.providerRef ?? p.claimedRef ?? "—"}</TableCell>
                    <TableCell className="text-sm capitalize text-muted-foreground">{p.method}</TableCell>
                    <TableCell>
                      <StatusBadge status={p.status === "success" ? "completed" : p.status} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Money amount={p.amountReceived ?? p.amount} className="font-semibold" />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        {legacyPayments.length > 0 && (
          <details className="mt-3 rounded-xl border border-border bg-card shadow-xs">
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
              Before NetPort: {legacyPayments.length} payment{legacyPayments.length === 1 ? "" : "s"} from {legacyPayments[0].sourceSystem === "spreadsheet" ? "the old system" : legacyPayments[0].sourceSystem}
              <span className="ml-2 text-xs font-normal text-muted-foreground">Read-only history; not counted in the balance.</span>
            </summary>
            <Table>
              <TableBody>
                {legacyPayments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="text-sm text-muted-foreground num">{formatDate(p.paidAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{p.reference ?? "—"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{[p.method, p.note].filter(Boolean).join(" · ") || "—"}</TableCell>
                    <TableCell className="text-right"><Money amount={p.amount} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        )}
      </section>

      <CustomerTimeline customerId={customer.id} />

      {tickets.length > 0 && (
        <section>
          <h2 className="mb-3 text-lg font-semibold">Recent tickets</h2>
          <ul className="space-y-2">
            {tickets.map((t) => (
              <li
                key={t.id}
                className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3 text-sm"
              >
                <span className="font-medium">{t.subject}</span>
                <StatusBadge status={t.status} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit customer</DialogTitle>
          </DialogHeader>
          <EditForm
            initial={{
              fullName: customer.fullName,
              phone: customer.phone,
              email: customer.email ?? "",
              address: customer.address ?? "",
              area: customer.area ?? "",
              notes: customer.notes ?? "",
            }}
            pending={update.isPending}
            onCancel={() => setEditOpen(false)}
            onSave={(patch) =>
              update.mutate({
                fullName: patch.fullName,
                phone: patch.phone,
                email: patch.email.trim() || null,
                address: patch.address.trim() || null,
                area: patch.area.trim() || null,
                notes: patch.notes.trim() || null,
              })
            }
          />
        </DialogContent>
      </Dialog>

      <Dialog open={planOpen} onOpenChange={setPlanOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change plan</DialogTitle>
            <DialogDescription>
              Upgrades switch now for the difference on the days left. Downgrades start when the current period ends,
              so nobody loses days they paid for.
              {subscription?.plan && (
                <> Current: <strong>{subscription.plan.name}</strong>.</>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label>New plan</Label>
            <Select value={planId} onValueChange={setPlanId}>
              <SelectTrigger>
                <SelectValue placeholder="Select plan" />
              </SelectTrigger>
              <SelectContent>
                {(plans ?? [])
                  .filter((p) => p.isActive)
                  .map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} · {p.speedMbps} Mbps · KES {p.price.toLocaleString("en-KE")}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {planId && planId !== subscription?.plan?.id && (
              <div className="rounded-lg bg-muted/60 p-3 text-sm" aria-live="polite">
                {quoting ? (
                  <span className="text-muted-foreground">Pricing…</span>
                ) : planQuoteError ? (
                  <span className="text-destructive">{errorMessage(planQuoteError)}</span>
                ) : planQuote ? (
                  <>
                    <p className="font-medium">
                      {planQuote.mode === "upgrade_now"
                        ? "Upgrade now"
                        : planQuote.mode === "scheduled"
                          ? `Booked for ${formatDate(planQuote.effectiveAt)}`
                          : "Starts now"}{" "}
                      · <Money amount={planQuote.amount} />
                    </p>
                    <p className="text-muted-foreground">
                      {planQuote.mode === "upgrade_now"
                        ? `Prorated for the days left. Expiry stays ${formatDate(planQuote.expiresAt)}.`
                        : `${planQuote.periodDays} days, until ${formatDate(planQuote.expiresAt)}.`}{" "}
                      {credit >= planQuote.amount ? "Paid from the customer's credit." : "An invoice is raised for the customer to pay."}
                    </p>
                  </>
                ) : null}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPlanOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!planId || !planQuote || changePlan.isPending || planId === subscription?.plan?.id}
              onClick={() => changePlan.mutate()}
            >
              {changePlan.isPending ? "Updating…" : "Change plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={creditOpen} onOpenChange={setCreditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Adjust credit</DialogTitle>
            <DialogDescription>
              Positive adds credit (goodwill / correction); negative debits. Applied to open invoices
              oldest-first. Requires payments.approve. Audited.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="credit-amt">Amount (KES)</Label>
              <Input
                id="credit-amt"
                type="number"
                step="1"
                value={creditAmount}
                onChange={(e) => setCreditAmount(e.target.value)}
                placeholder="e.g. 500 or -200"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="credit-note">Note</Label>
              <Textarea
                id="credit-note"
                rows={2}
                value={creditNote}
                onChange={(e) => setCreditNote(e.target.value)}
                placeholder="Reason for adjustment…"
                required
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCreditOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={
                adjustCredit.isPending ||
                !creditNote.trim() ||
                !Number.isFinite(Number(creditAmount)) ||
                Number(creditAmount) === 0
              }
              onClick={() => adjustCredit.mutate()}
            >
              {adjustCredit.isPending ? "Saving…" : "Adjust credit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record manual payment</DialogTitle>
            <DialogDescription>
              Cash / bank / desk payment for {customer.fullName}. Needs a different staff member to approve.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pay-amt">Amount (KES)</Label>
              <Input
                id="pay-amt"
                type="number"
                min={1}
                step="1"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>Provider</Label>
              <Select value={payProvider} onValueChange={(v) => setPayProvider(v as PaymentProvider)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">Cash / desk</SelectItem>
                  <SelectItem value="mpesa">M-Pesa (manual entry)</SelectItem>
                  <SelectItem value="bank">Bank transfer</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pay-ref">Reference (optional)</Label>
              <Input
                id="pay-ref"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="Receipt / bank ref"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pay-note">Note (optional)</Label>
              <Textarea
                id="pay-note"
                rows={2}
                value={payNote}
                onChange={(e) => setPayNote(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPayOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={recordPayment.isPending || !(Number(payAmount) > 0)}
              onClick={() => recordPayment.mutate()}
            >
              {recordPayment.isPending ? "Recording…" : "Record payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EditForm({
  initial,
  pending,
  onCancel,
  onSave,
}: {
  initial: {
    fullName: string;
    phone: string;
    email: string;
    address: string;
    area: string;
    notes: string;
  };
  pending: boolean;
  onCancel: () => void;
  onSave: (v: typeof initial) => void;
}) {
  const [form, setForm] = useState(initial);
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(form);
      }}
    >
      <div className="space-y-1.5">
        <Label>Full name</Label>
        <Input
          value={form.fullName}
          onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
          required
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>Phone</Label>
          <Input
            type="tel"
            value={form.phone}
            onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label>Email</Label>
          <Input
            type="email"
            value={form.email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>Address</Label>
          <Input value={form.address} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} />
        </div>
        <div className="space-y-1.5">
          <Label>Area</Label>
          <Input value={form.area} onChange={(e) => setForm((f) => ({ ...f, area: e.target.value }))} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label>Notes</Label>
        <Textarea rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
