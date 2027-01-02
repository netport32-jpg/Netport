import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Mail, Phone, PlayCircle, Receipt, Users } from "lucide-react";
import { DemoBadge } from "@/components/shared/DemoBadge";
import { DemoIspCard } from "@/components/platform/DemoIspCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Money } from "@/components/ui/money";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { platformApi } from "@/lib/platform-api";
import { TenantDiagnosticsCard } from "./TenantDiagnosticsCard";
import type { PlatformBillingModel, Tenant, TenantPlanTier } from "@/lib/platform-types";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { BILLING_MODEL_LABELS, priceLine, TRIAL } from "@/config/pricing";
import { toast } from "@/hooks/use-toast";

const DEPLOYMENT_LABEL: Record<string, string> = {
  shared: "Shared database (standard)",
  hybrid: "Hybrid isolation",
  dedicated: "Dedicated database",
};

const PLAN_LABEL: Record<TenantPlanTier, string> = {
  starter: "NetPort",
  growth: "Growth",
  scale: "Scale",
  enterprise: "Enterprise",
};

const COLLECTION_MODE_LABEL: Record<NonNullable<Tenant["collectionMode"]>, string> = {
  instructions_only: "Instructions only",
  c2b_confirmation: "C2B confirmation",
  stk_live: "STK live",
};

const INSTRUMENT_LABEL: Record<NonNullable<Tenant["instrument"]>, string> = {
  paybill: "Paybill",
  till: "Till",
};

const CREDENTIAL_STATUS_META: Record<
  NonNullable<Tenant["credentialStatus"]>,
  { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" }
> = {
  none: { label: "None", tone: "neutral" },
  inactive: { label: "Inactive", tone: "neutral" },
  platform_app: { label: "Platform app", tone: "info" },
  configured: { label: "Configured", tone: "success" },
  partial: { label: "Partial", tone: "warning" },
  missing: { label: "Missing", tone: "danger" },
};

function isCollectionConfigured(tenant: Tenant): boolean {
  return (
    tenant.collectionMode != null ||
    tenant.instrument != null ||
    (tenant.shortcodeLast4 != null && tenant.shortcodeLast4 !== "") ||
    (tenant.credentialStatus != null &&
      tenant.credentialStatus !== "none" &&
      tenant.credentialStatus !== "missing")
  );
}

type Props = {
  tenantId: string;
  onSuspend: (tenant: Tenant) => void;
  onReactivate: (tenant: Tenant) => void;
  onIssueInvoice?: (tenant: Tenant) => void;
};

export function TenantDetailPanel({ tenantId, onSuspend, onReactivate, onIssueInvoice }: Props) {
  const qc = useQueryClient();
  const { data: tenant, isLoading, isError, error } = useQuery({
    queryKey: ["plat", "tenant", tenantId],
    queryFn: () => platformApi.getTenant(tenantId),
  });
  const { data: users, isLoading: usersLoading } = useQuery({
    queryKey: ["plat", "tenant-users", tenantId],
    queryFn: () => platformApi.listTenantUsers(tenantId),
  });
  const { data: invoices, isLoading: invLoading } = useQuery({
    queryKey: ["plat", "invoices", "tenant", tenantId],
    queryFn: () => platformApi.listInvoices({ tenantId }),
  });

  const issueInvoice = useMutation({
    mutationFn: () => platformApi.createInvoice({ tenantId }),
    onSuccess: (i) => {
      toast({ title: "Invoice issued", description: `${i.number} · recorded in the audit log` });
      qc.invalidateQueries({ queryKey: ["plat", "invoices"] });
      qc.invalidateQueries({ queryKey: ["plat", "tenant", tenantId] });
      qc.invalidateQueries({ queryKey: ["plat", "audit"] });
      onIssueInvoice?.(tenant!);
    },
    onError: (e) => toast({ title: "Could not issue invoice", description: errorMessage(e), variant: "destructive" }),
  });
  const extendGrace = useMutation({
    mutationFn: () => platformApi.extendTenantGrace(tenantId, 14),
    onSuccess: (r) => {
      toast({
        title: "Grace extended",
        description: r?.scheduledPurgeAt ? `New purge date ${formatDate(r.scheduledPurgeAt)}` : "Purge postponed",
      });
      qc.invalidateQueries({ queryKey: ["plat", "tenant", tenantId] });
    },
    onError: (e) => toast({ title: "Could not extend grace", description: errorMessage(e), variant: "destructive" }),
  });
  const allowSecond = useMutation({
    mutationFn: () => platformApi.allowSecondIsp(tenantId),
    onSuccess: () => {
      toast({ title: "Second ISP allowed", description: "The owner gets an email with a link to open it." });
      qc.invalidateQueries({ queryKey: ["plat"] });
    },
    onError: (e) => toast({ title: "Could not allow it", description: errorMessage(e), variant: "destructive" }),
  });
  const cancelPurge = useMutation({
    mutationFn: () => platformApi.cancelTenantPurge(tenantId),
    onSuccess: () => {
      toast({ title: "Purge cancelled", description: "Tenant remains suspended until reactivated or paid." });
      qc.invalidateQueries({ queryKey: ["plat", "tenant", tenantId] });
    },
    onError: (e) => toast({ title: "Could not cancel purge", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading) {
    return (
      <div className="space-y-4 p-1">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (isError || !tenant) {
    return <p className="text-sm text-destructive">{errorMessage(error) || "Tenant not found."}</p>;
  }

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xl font-semibold tracking-tight">{tenant.name}</h2>
          <StatusBadge status={tenant.status} />
          {tenant.demoSince ? <DemoBadge /> : null}
          {tenant.daysOverdue ? (
            <StatusBadge status="past_due" label={`${tenant.daysOverdue}d overdue`} tone="danger" />
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          <span className="font-mono text-xs">{tenant.slug}</span>
          {" · "}
          {tenant.country}
          {tenant.trialEndsAt && tenant.status === "trial"
            ? ` · trial ends ${formatDate(tenant.trialEndsAt)}`
            : null}
        </p>
        {tenant.suspendedReason ? (
          <p className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
            Suspended: {tenant.suspendedReason}
          </p>
        ) : null}
        {tenant.secondIspWaiting || tenant.sameOwner?.length ? (
          <div className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
            {tenant.sameOwner?.length ? (
              <p>
                Same owner contact as{" "}
                {tenant.sameOwner.map((o, i) => (
                  <span key={o.id}>
                    {i > 0 ? ", " : null}
                    <Link to={`/platform/tenants/${o.id}`} className="font-medium underline underline-offset-2">{o.name}</Link> ({o.by})
                  </span>
                ))}
              </p>
            ) : null}
            {tenant.secondIspWaiting ? (
              <>
                <p>The owner&apos;s email already has an ISP, so this one stays closed until you allow it.</p>
                {!tenant.deletedAt && (
                  <Button size="sm" variant="outline" disabled={allowSecond.isPending} onClick={() => allowSecond.mutate()}>
                    Allow second ISP
                  </Button>
                )}
              </>
            ) : null}
          </div>
        ) : null}
        {tenant.scheduledPurgeAt ? (
          <p className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-2 text-sm text-danger">
            <strong>Data purge scheduled</strong> {formatDate(tenant.scheduledPurgeAt)}. Paying or extending grace
            cancels this. Purge is irreversible.
          </p>
        ) : null}
      </header>

      <DemoIspCard key={tenant.demoSince ?? "real"} tenant={tenant} />

      <dl className="grid gap-3 sm:grid-cols-2">
        <Field label="Plan">
          <span className="font-medium">{PLAN_LABEL[tenant.planTier] ?? tenant.planTier}</span>
        </Field>
        <Field label="SaaS billing">
          <div className="font-medium">
            {BILLING_MODEL_LABELS[tenant.billingModel ?? "flat_monthly"]}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {priceLine({ billingModel: tenant.billingModel ?? "flat_monthly", pricePerMonth: tenant.billingRateKes ?? 0, percentBps: tenant.billingPercentBps ?? 0 })}
            {tenant.billingOverrideActive ? " · agreed rate" : " · plan price"}
          </p>
        </Field>
        <Field label="MRR">
          <Money amount={tenant.mrrKes} className="font-semibold" />
          {(tenant.billingModel ?? "flat_monthly") === "percent_of_collections" ? (
            <p className="mt-0.5 text-xs text-muted-foreground">Percent fees show as 0 until the period closes.</p>
          ) : null}
        </Field>
        <Field label="Owner">
          <div className="font-medium">{tenant.ownerName}</div>
          <div className="mt-0.5 flex flex-col gap-0.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" />{tenant.ownerEmail}</span>
            <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" />{tenant.ownerPhone}</span>
          </div>
        </Field>
        <Field label="Subscribers">
          <span className="num font-semibold">{tenant.customerCount.toLocaleString("en-KE")}</span>
          <span className="text-muted-foreground"> end accounts</span>
        </Field>
        <Field label="Deployment">
          {DEPLOYMENT_LABEL[tenant.deployment] ?? tenant.deployment}
          <p className="mt-0.5 text-xs text-muted-foreground">
            Isolation mode only — no database URLs are shown or editable here.
          </p>
        </Field>
        <Field label="Collection">
          <CollectionSummary tenant={tenant} />
        </Field>
        <Field label="Next bill or payment due">{formatDate(tenant.nextInvoiceAt)}</Field>
        <Field label="Last payment">
          {tenant.lastPaymentAt ? formatDate(tenant.lastPaymentAt) : "None yet"}
        </Field>
        <SmsBalanceField tenantId={tenant.id} />
        {tenant.status === "trial" ? (
          <Field label="Trial terms" className="sm:col-span-2">
            {TRIAL.summary}
          </Field>
        ) : null}
        {tenant.notes ? (
          <Field label="Notes" className="sm:col-span-2">{tenant.notes}</Field>
        ) : null}
      </dl>

      <div className="flex flex-wrap gap-2">
        {(tenant.status === "suspended" || tenant.status === "past_due" || tenant.status === "purge_scheduled") ? (
          <Button size="sm" variant="outline" onClick={() => onReactivate(tenant)}>
            <PlayCircle className="mr-1 h-3.5 w-3.5" /> Reactivate
          </Button>
        ) : tenant.status !== "cancelled" ? (
          <Button size="sm" variant="outline" className="text-destructive" onClick={() => onSuspend(tenant)}>
            <Ban className="mr-1 h-3.5 w-3.5" /> Suspend
          </Button>
        ) : null}
        {tenant.status !== "cancelled" ? (
          <Button size="sm" variant="outline" disabled={issueInvoice.isPending} onClick={() => issueInvoice.mutate()}>
            <Receipt className="mr-1 h-3.5 w-3.5" /> {issueInvoice.isPending ? "Issuing…" : "Issue invoice"}
          </Button>
        ) : null}
        {(tenant.status === "suspended" || tenant.status === "purge_scheduled") && tenant.scheduledPurgeAt ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={extendGrace.isPending}
              onClick={() => extendGrace.mutate()}
            >
              {extendGrace.isPending ? "Extending…" : "Extend grace +14d"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={cancelPurge.isPending}
              onClick={() => cancelPurge.mutate()}
            >
              Cancel purge
            </Button>
          </>
        ) : null}
      </div>

      {tenant.status !== "cancelled" ? <BillingOverrideCard tenant={tenant} /> : null}

      <TenantDiagnosticsCard tenantId={tenant.id} tenantSlug={tenant.slug} />

      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <Users className="h-4 w-4" /> Staff users
        </h3>
        {usersLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !users?.length ? (
          <EmptyState title="No staff yet" description="The owner invitation may still be pending." />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border/60">
            <Table>
              <TableHeader>
                <TableRow className="h-9 bg-surface-sunken hover:bg-surface-sunken">
                  <TableHead className="text-xs font-medium">Name</TableHead>
                  <TableHead className="text-xs font-medium">Role</TableHead>
                  <TableHead className="text-xs font-medium">Status</TableHead>
                  <TableHead className="text-xs font-medium">Last active</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((u) => (
                  <TableRow key={u.id} className="h-11">
                    <TableCell className="text-sm">
                      <div className="font-medium">{u.fullName}</div>
                      <div className="text-xs text-muted-foreground">{u.email}</div>
                    </TableCell>
                    <TableCell><StatusBadge status={u.role === "owner" ? "active" : "lead"} label={u.role === "owner" ? "Owner" : "Staff"} /></TableCell>
                    <TableCell><StatusBadge status={u.status === "invited" ? "pending" : u.status} /></TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {u.lastActiveAt ? formatDate(u.lastActiveAt) : "Never"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <Receipt className="h-4 w-4" /> Platform invoices
        </h3>
        {invLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : !invoices?.length ? (
          <EmptyState title="No invoices yet" description="Issue an invoice when this ISP leaves trial or renews." />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border/60">
            <Table>
              <TableHeader>
                <TableRow className="h-9 bg-surface-sunken hover:bg-surface-sunken">
                  <TableHead className="text-xs font-medium">Number</TableHead>
                  <TableHead className="text-xs font-medium">Status</TableHead>
                  <TableHead className="text-xs font-medium">Due</TableHead>
                  <TableHead className="text-right text-xs font-medium">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map((i) => (
                  <TableRow key={i.id} className="h-11">
                    <TableCell className="font-mono text-xs">{i.number}</TableCell>
                    <TableCell>
                      <StatusBadge
                        status={i.status}
                        tone={i.status === "overdue" ? "danger" : i.status === "void" || i.status === "draft" ? "neutral" : undefined}
                        label={i.status === "open" ? "Open" : undefined}
                      />
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDate(i.dueAt)}</TableCell>
                    <TableCell className="text-right"><Money amount={i.amountKes} className="text-sm font-semibold" /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}

function SmsBalanceField({ tenantId }: { tenantId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["plat", "messaging", tenantId],
    queryFn: () => platformApi.getTenantMessaging(tenantId),
  });
  return (
    <Field label="Message balance">
      {isLoading ? (
        <Skeleton className="h-5 w-24" />
      ) : !data ? (
        <span className="text-muted-foreground">Not available</span>
      ) : (
        <>
          <Money amount={data.balanceKes} decimals className="font-semibold" />
          <p className={`mt-0.5 text-xs ${data.lowBalance ? "text-warning" : "text-muted-foreground"}`}>
            {data.lowBalance ? "Low: about" : "About"} {data.messagesLeft.toLocaleString("en-KE")} SMS at KES {data.priceKes.toFixed(2)}
          </p>
        </>
      )}
    </Field>
  );
}

function Field({
  label, children, className,
}: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-lg border border-border/60 bg-card px-3 py-2.5 ${className ?? ""}`}>
      <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm">{children}</dd>
    </div>
  );
}

function BillingOverrideCard({ tenant }: { tenant: Tenant }) {
  const qc = useQueryClient();
  const [model, setModel] = useState<PlatformBillingModel | "catalogue">(
    tenant.billingModelOverride ?? "catalogue",
  );
  const [rate, setRate] = useState(String(tenant.billingRateKesOverride ?? tenant.billingRateKes));
  const [pct, setPct] = useState(String((tenant.billingPercentBpsOverride ?? tenant.billingPercentBps) / 100));
  const [until, setUntil] = useState(tenant.billingOverrideUntil ? tenant.billingOverrideUntil.slice(0, 10) : "");
  const [planName, setPlanName] = useState(tenant.customPlanName ?? "");
  const [terms, setTerms] = useState(tenant.customTerms ?? "");
  // End of the chosen day in Nairobi (UTC+3), so the deal covers that whole day.
  const untilIso = until ? `${until}T23:59:59+03:00` : null;

  const save = useMutation({
    mutationFn: () =>
      model === "catalogue"
        ? platformApi.setBillingOverride(tenant.id, { billingModel: null, rateKes: null, percentBps: null, customPlanName: planName.trim() || null, customTerms: terms.trim() || null })
        : platformApi.setBillingOverride(tenant.id, {
            billingModel: model,
            rateKes: Number(rate) || 0,
            percentBps: Math.round((Number(pct) || 0) * 100),
            until: untilIso,
            customPlanName: planName.trim() || null,
            customTerms: terms.trim() || null,
          }),
    onSuccess: () => {
      toast({ title: "Price saved", description: "Recorded in the audit log." });
      qc.invalidateQueries({ queryKey: ["plat", "tenant", tenant.id] });
      qc.invalidateQueries({ queryKey: ["plat", "tenants"] });
    },
    onError: (e) => toast({ title: "Could not save override", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <section className="rounded-xl border border-border/60 bg-card p-4">
      <h3 className="text-sm font-semibold">Agreed price for this ISP</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Optional. For ISPs with more than 10,000 customers, or any deal you make. It replaces the standard price; the monthly minimum still applies.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label>Model</Label>
          <Select value={model} onValueChange={(v) => setModel(v as PlatformBillingModel | "catalogue")}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="catalogue">Use the plan's price</SelectItem>
              {(Object.keys(BILLING_MODEL_LABELS) as PlatformBillingModel[]).map((m) => (
                <SelectItem key={m} value={m}>{BILLING_MODEL_LABELS[m]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {model !== "catalogue" && model !== "percent_of_collections" ? (
          <div className="grid gap-1.5">
            <Label>{model === "flat_monthly" ? "KES a month" : model === "active_plus_hotspot" ? "KES per PPPoE customer" : "KES per active customer"}</Label>
            <Input type="number" min={0} value={rate} onChange={(e) => setRate(e.target.value)} />
          </div>
        ) : null}
        {model === "percent_of_collections" || model === "active_plus_hotspot" ? (
          <div className="grid gap-1.5">
            <Label>{model === "active_plus_hotspot" ? "% of hotspot sales" : "% of collections"}</Label>
            <Input type="number" min={0} max={100} step="0.1" value={pct} onChange={(e) => setPct(e.target.value)} />
          </div>
        ) : null}
      </div>
      {model !== "catalogue" && (
        <div className="mt-3 grid gap-1.5 sm:max-w-xs">
          <Label>Agreed price ends on (optional)</Label>
          <Input type="date" value={until} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setUntil(e.target.value)} />
          <p className="text-xs text-muted-foreground">From the next day the plan's standard price applies again, so a promotion never runs forever by accident.</p>
        </div>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label>Private plan name (optional)</Label>
          <Input value={planName} maxLength={60} placeholder="e.g. Safelink Enterprise" onChange={(e) => setPlanName(e.target.value)} />
        </div>
        <div className="grid gap-1.5 sm:col-span-2">
          <Label>The deal in plain words (optional)</Label>
          <Textarea value={terms} maxLength={1000} rows={3} placeholder="e.g. KES 4,000 a month flat until 31 March 2027, then the standard price. Includes onboarding." onChange={(e) => setTerms(e.target.value)} />
          <p className="text-xs text-muted-foreground">The ISP sees the name and these words on their billing page, so both sides read the same terms.</p>
        </div>
      </div>
      <Button size="sm" className="mt-3" disabled={save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? "Saving…" : "Save price"}
      </Button>
    </section>
  );
}

function CollectionSummary({ tenant }: { tenant: Tenant }) {
  if (!isCollectionConfigured(tenant)) {
    return <span className="text-muted-foreground">Collection not configured yet</span>;
  }

  const modeLabel = tenant.collectionMode
    ? COLLECTION_MODE_LABEL[tenant.collectionMode]
    : null;
  const instrumentLabel = tenant.instrument
    ? INSTRUMENT_LABEL[tenant.instrument]
    : null;
  const shortcode =
    tenant.shortcodeLast4 != null && tenant.shortcodeLast4 !== ""
      ? `••••${tenant.shortcodeLast4}`
      : null;
  const cred = tenant.credentialStatus
    ? CREDENTIAL_STATUS_META[tenant.credentialStatus]
    : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {modeLabel ? <span className="font-medium">{modeLabel}</span> : null}
        {instrumentLabel ? (
          <>
            {modeLabel ? <span className="text-muted-foreground">·</span> : null}
            <span>{instrumentLabel}</span>
          </>
        ) : null}
        {shortcode ? (
          <>
            {(modeLabel || instrumentLabel) ? (
              <span className="text-muted-foreground">·</span>
            ) : null}
            <span className="font-mono text-xs tabular-nums">{shortcode}</span>
          </>
        ) : null}
      </div>
      {cred ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Credentials</span>
          <StatusBadge status={tenant.credentialStatus!} label={cred.label} tone={cred.tone} />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Sanitized summary only — secrets are never shown here.
      </p>
    </div>
  );
}
