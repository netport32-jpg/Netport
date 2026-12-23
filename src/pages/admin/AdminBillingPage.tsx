import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Handshake, MessageSquare, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PayNetPort } from "@/components/admin/billing/PayNetPort";
import { PlanChooser } from "@/components/admin/billing/PlanChooser";
import { PayAheadCard } from "@/components/admin/billing/PayAheadCard";
import { useCheckoutReturn } from "@/components/admin/billing/useCheckoutReturn";
import { PlanLimitsCard } from "@/components/admin/PlanLimits";
import { adminApi } from "@/lib/admin-api";
import { errorMessage, isApiError } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAuth } from "@/stores/auth";
import { formatKes, priceLine } from "@/config/pricing";

const STATUS_LABEL: Record<string, string> = {
  trial: "Free trial",
  active: "Active",
  past_due: "Bill overdue",
  suspended: "Suspended",
  purge_scheduled: "Suspended",
};

/** Your NetPort account → Plan & billing: what the ISP pays NetPort, paid right here. */
export default function AdminBillingPage() {
  const qc = useQueryClient();
  const session = useAuth((s) => s.session);
  const defaultPhone = session?.user.phone?.replace(/^254/, "0") ?? "";
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ["admin", "saas-billing"], queryFn: adminApi.getSaasBilling });
  useCheckoutReturn();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "saas-billing"] });
    void qc.invalidateQueries({ queryKey: ["entitlements"] });
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }
  if (isError || !data) {
    const suspended = isApiError(error) && error.code === "TENANT_SUSPENDED";
    return (
      <EmptyState
        title={suspended ? "Workspace suspended" : "Could not load billing"}
        description={errorMessage(error)}
        action={<Button onClick={() => refetch()}>Retry</Button>}
      />
    );
  }

  const { tenant, receiving, openInvoice, invoices, sms, locked, creditKes } = data;
  const tone = tenant.status === "active" || tenant.status === "trial" ? "success" : tenant.status === "past_due" ? "warning" : "danger";
  const trialLeft = tenant.status === "trial" && tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date() ? tenant.trialEndsAt : null;

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Plan & billing</h1>
        <p className="text-sm text-muted-foreground">
          What you pay NetPort, paid here by M-Pesa, card or bank. Your customers' payments are separate and go straight to your own account.
        </p>
      </header>

      {locked && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Your workspace is paused until the bill below is paid</p>
            <p className="mt-1 text-danger/90">
              {tenant.suspendedReason ?? "Unpaid NetPort bill."}
              {tenant.scheduledPurgeAt ? ` Your data will be deleted on ${formatDate(tenant.scheduledPurgeAt)} unless it is paid. Paying stops that.` : ""}
            </p>
          </div>
        </div>
      )}

      {(tenant.customTerms || (tenant.customPriceActive && tenant.customPriceUntil)) && (
        <section className="flex items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm">
          <Handshake className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
          <div>
            <p className="font-semibold">Your agreement with NetPort{tenant.customPlanName ? `: ${tenant.customPlanName}` : ""}</p>
            {tenant.customTerms && <p className="mt-1 whitespace-pre-wrap">{tenant.customTerms}</p>}
            {tenant.customPriceActive && tenant.customPriceUntil && (
              <p className="mt-1 text-muted-foreground">The agreed price runs until {formatDate(tenant.customPriceUntil)}; after that your plan's standard price applies.</p>
            )}
          </div>
        </section>
      )}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Plan">
          <p className="text-lg font-semibold">{tenant.customPlanName ?? data.plan?.name ?? tenant.planTier}</p>
          {tenant.pendingPlanTier && <p className="text-xs text-muted-foreground">Changes to {tenant.pendingPlanTier} at the end of the period</p>}
        </Tile>
        <Tile label="Status">
          <StatusBadge status="lead" label={STATUS_LABEL[tenant.status] ?? tenant.status} tone={tone} />
          <p className="mt-1 text-xs text-muted-foreground">
            {trialLeft ? `Trial ends ${formatDate(trialLeft)}` : tenant.billingPeriodEnd ? `Paid through ${formatDate(tenant.billingPeriodEnd)}` : ""}
          </p>
        </Tile>
        <Tile label="This month so far">
          <p className="text-lg font-semibold tabular-nums">
            <Money amount={tenant.estimatedNextKes} />
          </p>
          <p className="text-xs text-muted-foreground">
            {tenant.billingModel === "active_plus_hotspot"
              ? `${tenant.homeSubscribers.toLocaleString("en-KE")} home customers, ${formatKes(tenant.hotspotKes)} hotspot sales`
              : `${tenant.activeSubscribers.toLocaleString("en-KE")} active customers`}
          </p>
        </Tile>
        <Tile label={creditKes > 0 ? "Paid in advance" : "SMS credits"}>
          {creditKes > 0 ? (
            <>
              <p className="text-lg font-semibold tabular-nums">
                <Money amount={creditKes} />
              </p>
              <p className="text-xs text-muted-foreground">Taken off your next bills</p>
            </>
          ) : (
            <>
              <p className="text-lg font-semibold tabular-nums">{sms.balanceSegments.toLocaleString("en-KE")}</p>
              <Link to="/admin/billing/sms" className="text-xs text-primary underline-offset-4 hover:underline">
                Top up
              </Link>
            </>
          )}
        </Tile>
      </section>

      {openInvoice && (
        <section aria-labelledby="pay-title" className="rounded-xl border-2 border-primary/60 bg-card p-5 shadow-xs">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="pay-title" className="flex items-center gap-2 text-base font-semibold">
                <Receipt className="h-4 w-4 text-primary" aria-hidden /> Pay your bill
              </h2>
              <p className="text-sm text-muted-foreground">
                {openInvoice.number} · due {formatDate(openInvoice.dueAt)}
                {openInvoice.status === "overdue" && <span className="font-medium text-danger"> · overdue</span>}
              </p>
            </div>
            <p className="text-2xl font-semibold tabular-nums">
              <Money amount={openInvoice.amountKes} />
            </p>
          </div>
          <PayNetPort
            key={openInvoice.id}
            amountKes={openInvoice.amountKes}
            receiving={receiving}
            accountHint={tenant.slug}
            defaultPhone={defaultPhone}
            checkout={() => adminApi.checkoutSaasInvoice(openInvoice.id)}
            stk={(phone) => adminApi.stkSaasInvoice(openInvoice.id, phone)}
            claim={(provider, reference) => adminApi.claimSaasInvoice(openInvoice.id, { provider, reference })}
            onPaid={refresh}
          />
        </section>
      )}

      {!locked && <PlanChooser data={data} defaultPhone={defaultPhone} />}

      <p className="text-sm text-muted-foreground">
        Your price: {priceLine({ billingModel: tenant.billingModel, pricePerMonth: tenant.billingRateKes, percentBps: tenant.billingPercentBps, minimumKes: tenant.billingMinimumKes })}
        {tenant.billingVolume && `. Customers above ${tenant.billingVolume.from.toLocaleString("en-KE")} cost ${formatKes(tenant.billingVolume.rateKes)} each`}. Billed on the 1st for the month before, excluding VAT.
      </p>

      {!locked && !openInvoice && <PayAheadCard data={data} defaultPhone={defaultPhone} onPaid={refresh} />}

      <PlanLimitsCard />

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-start gap-3">
          <MessageSquare className="mt-0.5 h-5 w-5 text-primary" aria-hidden />
          <div>
            <h2 className="font-semibold">SMS & AI credits</h2>
            <p className="text-sm text-muted-foreground">
              {sms.balanceSegments.toLocaleString("en-KE")} SMS left{sms.lowBalance ? ", running low" : ""}
              {data.ai.keyMode === "managed" ? `, ${formatKes(data.ai.balanceKes)} of AI assistant credit` : ""}. Top up by amount and pay the same way.
            </p>
          </div>
        </div>
        <Button asChild variant="outline">
          <Link to="/admin/billing/sms">Top up credits</Link>
        </Button>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="mb-3 text-base font-semibold">Bills and receipts</h2>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">No bills yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Number</TableHead>
                <TableHead>What for</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Paid</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="font-medium">{i.number}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {i.kind === "advance" ? "First month, paid in advance" : (i.notes ?? "Monthly bill")}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status="lead" label={i.status} tone={i.status === "paid" ? "success" : i.status === "overdue" ? "danger" : "info"} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Money amount={i.amountKes} />
                  </TableCell>
                  <TableCell>{i.paidAt ? formatDate(i.paidAt) : `Due ${formatDate(i.dueAt)}`}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}

function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="mt-1">{children}</div>
    </div>
  );
}
