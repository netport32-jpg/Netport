import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Gift, Plus, Settings2, ShieldCheck, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { smsCostText } from "@/lib/messages-api";
import { errorMessage, listPlans } from "@/lib/api";
import { formatCurrency, formatDate, relativeTime } from "@/lib/format";
import { routerApi } from "@/lib/router-api";
import {
  COMPENSATION_STATUS_LABEL,
  compensationApi,
  describeGrant,
  type CompensationGrant,
  type CompensationInput,
  type CompensationStatus,
  type OutageCreditPolicy,
} from "@/lib/operations-api";

const TONE: Record<CompensationStatus, StatusTone> = {
  draft: "neutral",
  requested: "warning",
  approved: "info",
  applying: "info",
  applied: "success",
  rejected: "danger",
  cancelled: "neutral",
};
type Filter = "open" | "requested" | "applied" | "all";

/**
 * Compensation (MASTER_PLAN §8.2 outage credits, §26 targeted compensation). Outages propose
 * credits by themselves; staff can also plan goodwill time or credit for a chosen group. Above the
 * ISP's limit, someone other than the planner approves.
 */
export default function AdminCompensationPage() {
  const { id } = useParams<{ id?: string }>();
  return id ? <RunDetail id={id} /> : <RunList />;
}

function RunList() {
  const { can } = useAdminPermissions();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>(can("compensation.approve") && !can("compensation.manage") ? "requested" : "open");
  const [planning, setPlanning] = useState(params.get("new") === "1");
  const [policy, setPolicy] = useState(false);
  const list = useQuery({
    queryKey: ["admin", "compensation", filter],
    queryFn: () => compensationApi.list(filter === "all" ? undefined : filter),
    refetchInterval: 30_000,
  });
  const rows = list.data?.data ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Compensation</h1>
          <p className="text-sm text-muted-foreground">Extra time or credit after an outage, or as goodwill. Each customer is compensated once per outage.</p>
        </div>
        <div className="flex gap-2">
          {can("settings.manage") && (
            <Button variant="outline" onClick={() => setPolicy(true)}>
              <Settings2 className="mr-1 h-4 w-4" /> Outage credit rules
            </Button>
          )}
          {can("compensation.manage") && (
            <Button onClick={() => setPlanning(true)}>
              <Plus className="mr-1 h-4 w-4" /> Compensate customers
            </Button>
          )}
        </div>
      </header>
      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
        <TabsList>
          <TabsTrigger value="open">Open</TabsTrigger>
          <TabsTrigger value="requested">Waiting for approval</TabsTrigger>
          <TabsTrigger value="applied">Applied</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>
      {list.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : list.isError ? (
        <p className="text-sm text-danger">{errorMessage(list.error)}</p>
      ) : rows.length === 0 ? (
        <EmptyState icon={Gift} title="Nothing here" description="When an outage is resolved, its proposed credit shows up here." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Run</TableHead>
                <TableHead>What</TableHead>
                <TableHead className="text-right">Customers</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} className="cursor-pointer">
                  <TableCell>
                    <Link to={`/admin/compensation/${r.id}`} className="font-medium hover:underline">
                      {r.title}
                    </Link>
                    <p className="font-mono text-xs text-muted-foreground">
                      {r.ref}
                      {r.incidentRef ? ` · ${r.incidentRef}` : ""}
                    </p>
                  </TableCell>
                  <TableCell className="text-sm">{describeGrant(r.grant)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.customerCount.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(r.totalValue)}</TableCell>
                  <TableCell>
                    <StatusBadge status={r.status} label={COMPENSATION_STATUS_LABEL[r.status]} tone={TONE[r.status]} />
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">{relativeTime(r.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {can("compensation.manage") && <PlanDialog open={planning} onOpenChange={setPlanning} incidentId={params.get("incidentId")} />}
      {can("settings.manage") && <PolicyDialog open={policy} onOpenChange={setPolicy} />}
    </div>
  );
}

type GrantKind = "days" | "hours" | "outage" | "credit";
const toGrant = (kind: GrantKind, amount: number, unit: "hour" | "day"): CompensationGrant =>
  kind === "credit"
    ? { kind: "credit", amount }
    : kind === "outage"
      ? { kind: "time", mode: "outage", unit }
      : { kind: "time", mode: "fixed", seconds: amount * (kind === "days" ? 86_400 : 3_600) };

function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function PlanDialog({ open, onOpenChange, incidentId }: { open: boolean; onOpenChange: (o: boolean) => void; incidentId: string | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: listPlans, enabled: open });
  const sites = useQuery({ queryKey: ["admin", "sites"], queryFn: routerApi.listSites, enabled: open });
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<GrantKind>(incidentId ? "outage" : "days");
  const [amount, setAmount] = useState(1);
  const [unit, setUnit] = useState<"hour" | "day">("day");
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [onlineOnly, setOnlineOnly] = useState(!!incidentId);
  const [minTenure, setMinTenure] = useState<number | "">("");
  const [message, setMessage] = useState("");
  const [sms, setSms] = useState(false);
  const [note, setNote] = useState("");

  const input: CompensationInput = useMemo(
    () => ({
      incidentId: incidentId ?? null,
      grant: toGrant(kind, amount, unit),
      filters: {
        planIds: planIds.length ? planIds : undefined,
        siteIds: siteIds.length ? siteIds : undefined,
        onlineWithinMinutes: incidentId && onlineOnly ? 60 : null,
        minTenureDays: minTenure === "" ? null : minTenure,
      },
      message: message.trim().length >= 10 ? message.trim() : null,
      notifyInApp: true,
      notifySms: sms,
    }),
    [incidentId, kind, amount, unit, planIds, siteIds, onlineOnly, minTenure, message, sms],
  );
  const debounced = useDebounced(input);
  const valid = kind === "outage" || (kind === "credit" ? amount >= 1 && amount <= 100_000 : amount >= 1);
  const preview = useQuery({
    queryKey: ["admin", "compensation-preview", debounced],
    queryFn: () => compensationApi.preview(debounced),
    enabled: open && valid,
    retry: false,
  });
  const create = useMutation({
    mutationFn: async () => {
      const run = await compensationApi.create({ ...input, title: title.trim(), note: note.trim() || null });
      return compensationApi.request(run.id);
    },
    onSuccess: (run) => {
      void qc.invalidateQueries({ queryKey: ["admin", "compensation"] });
      toast.success(run.status === "requested" ? `${run.ref} is waiting for approval` : `${run.ref} approved and being applied`);
      onOpenChange(false);
      navigate(`/admin/compensation/${run.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = (list: string[], set: (x: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const p = preview.data;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Compensate customers</DialogTitle>
          <DialogDescription>Choose who and what. The preview updates as you go; nothing is given until it's approved.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-[1fr_240px]">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="cmp-title">Name</Label>
              <Input id="cmp-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder="e.g. Sorry for Saturday's fibre cut" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cmp-kind">Give</Label>
                <Select value={kind} onValueChange={(v) => setKind(v as GrantKind)}>
                  <SelectTrigger id="cmp-kind"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="days">Extra days</SelectItem>
                    <SelectItem value="hours">Extra hours</SelectItem>
                    {incidentId && <SelectItem value="outage">The outage length</SelectItem>}
                    <SelectItem value="credit">Account credit (KES)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {kind === "outage" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="cmp-unit">Rounded up to the</Label>
                  <Select value={unit} onValueChange={(v) => setUnit(v as "hour" | "day")}>
                    <SelectTrigger id="cmp-unit"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="hour">Hour</SelectItem>
                      <SelectItem value="day">Day</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="cmp-amount">{kind === "credit" ? "Amount (KES)" : kind === "days" ? "Days" : "Hours"}</Label>
                  <Input id="cmp-amount" type="number" min={1} max={kind === "credit" ? 100_000 : kind === "days" ? 90 : 2160} value={amount} onChange={(e) => setAmount(Math.max(1, Number(e.target.value) || 1))} />
                </div>
              )}
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold">Who</legend>
              <p className="text-xs text-muted-foreground">Active customers{incidentId ? " affected by the outage" : ""}. Leave a group empty to include everyone.</p>
              {incidentId && (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={onlineOnly} onCheckedChange={(v) => setOnlineOnly(v === true)} /> Only people who were online in the hour before it started
                </label>
              )}
              {(plans.data ?? []).length > 0 && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Packages">
                  {(plans.data ?? []).map((pl) => (
                    <button
                      key={pl.id}
                      type="button"
                      aria-pressed={planIds.includes(pl.id)}
                      onClick={() => toggle(planIds, setPlanIds, pl.id)}
                      className={`rounded-full border px-3 py-1 text-xs ${planIds.includes(pl.id) ? "border-primary bg-primary-soft text-primary" : "border-border"}`}
                    >
                      {pl.name}
                    </button>
                  ))}
                </div>
              )}
              {(sites.data ?? []).length > 0 && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Sites">
                  {(sites.data ?? []).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      aria-pressed={siteIds.includes(s.id)}
                      onClick={() => toggle(siteIds, setSiteIds, s.id)}
                      className={`rounded-full border px-3 py-1 text-xs ${siteIds.includes(s.id) ? "border-primary bg-primary-soft text-primary" : "border-border"}`}
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2">
                <Label htmlFor="cmp-tenure" className="text-sm font-normal">Customers for at least</Label>
                <Input id="cmp-tenure" type="number" min={1} className="w-20" value={minTenure} onChange={(e) => setMinTenure(e.target.value ? Math.max(1, Number(e.target.value)) : "")} />
                <span className="text-sm text-muted-foreground">days</span>
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor="cmp-msg">Message to customers</Label>
              <Textarea id="cmp-msg" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={320} placeholder={p?.message ?? "The standard message is used if left empty"} />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={sms} onCheckedChange={(v) => setSms(v === true)} /> Also by SMS (in the app either way)
              </label>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cmp-note">Note for the approver</Label>
              <Input id="cmp-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
            </div>
          </div>

          <aside className="space-y-3 rounded-xl border border-border bg-surface-sunken p-4 md:sticky md:top-0 md:self-start" aria-live="polite">
            <h3 className="text-sm font-semibold">Preview</h3>
            {!valid ? (
              <p className="text-sm text-muted-foreground">Enter an amount.</p>
            ) : preview.isError ? (
              <p className="text-sm text-danger">{errorMessage(preview.error)}</p>
            ) : !p ? (
              <Skeleton className="h-32" />
            ) : (
              <>
                <div>
                  <p className="text-3xl font-semibold tabular-nums">{p.customers.toLocaleString()}</p>
                  <p className="text-xs text-muted-foreground">{p.customers === 1 ? "customer" : "customers"}{p.alreadyCompensated ? `, ${p.alreadyCompensated} already compensated for this outage` : ""}</p>
                </div>
                <div>
                  <p className="text-lg font-semibold tabular-nums">{formatCurrency(p.totalValue)}</p>
                  <p className="text-xs text-muted-foreground">{p.duration ? `${p.duration} each, ` : ""}value at their package price</p>
                </div>
                {p.sms && <p className="text-xs text-muted-foreground">{smsCostText(p.sms.recipients, p.sms.segmentsPerMessage, p.sms.costKes, p.sms.balanceKes)}{p.sms.balanceWarning && <b className="text-warning"> {p.sms.balanceWarning}</b>}</p>}
                <p className={`flex items-start gap-1 text-xs ${p.needsApproval ? "text-warning" : "text-success"}`}>
                  <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                  {p.needsApproval ? `Over ${formatCurrency(p.approvalAbove)}: someone else approves it` : "Within your limit: applied straight away"}
                </p>
                {p.sample.length > 0 && (
                  <ul className="space-y-0.5 border-t border-border pt-2 text-xs text-muted-foreground">
                    {p.sample.slice(0, 6).map((c) => (
                      <li key={c.customerId} className="flex justify-between gap-2">
                        <span className="truncate">{c.fullName}</span>
                        <span className="tabular-nums">{formatCurrency(c.value)}</span>
                      </li>
                    ))}
                    {p.customers > 6 && <li>and {(p.customers - 6).toLocaleString()} more</li>}
                  </ul>
                )}
              </>
            )}
          </aside>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending || title.trim().length < 3 || !p || p.customers === 0}>
            {p?.needsApproval ? "Send for approval" : "Compensate"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PolicyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const policy = useQuery({ queryKey: ["admin", "outage-credit-policy"], queryFn: compensationApi.policy, enabled: open });
  const save = useMutation({
    mutationFn: (patch: Partial<OutageCreditPolicy>) => compensationApi.setPolicy(patch),
    onSuccess: (p) => qc.setQueryData(["admin", "outage-credit-policy"], p),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const p = policy.data;
  const flag = (key: "enabled" | "onlyOnline" | "autoApply" | "notify", label: string, hint: string) =>
    p && (
      <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-sunken p-3">
        <div>
          <p className="text-sm font-semibold">{label}</p>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        <Switch checked={p[key]} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ [key]: v })} aria-label={label} />
      </div>
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Outage credit rules</DialogTitle>
          <DialogDescription>When an outage is resolved, NetPort proposes a credit using these rules. Changes save as you make them.</DialogDescription>
        </DialogHeader>
        {!p ? (
          <Skeleton className="h-64" />
        ) : (
          <div className="space-y-3">
            {flag("enabled", "Propose outage credits", "Not for outages marked force majeure.")}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="pol-min">Outages longer than (hours)</Label>
                <Input id="pol-min" type="number" min={0.5} max={72} step={0.5} defaultValue={p.minHours} onBlur={(e) => Number(e.target.value) !== p.minHours && save.mutate({ minHours: Number(e.target.value) })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pol-unit">Credit rounded up to the</Label>
                <Select value={p.unit} onValueChange={(v) => save.mutate({ unit: v as "hour" | "day" })}>
                  <SelectTrigger id="pol-unit"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hour">Hour</SelectItem>
                    <SelectItem value="day">Day</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {flag("onlyOnline", "Only people who were online", `Connected in the ${p.onlineWindowMinutes} minutes before it started.`)}
            <div className="space-y-1.5">
              <Label htmlFor="pol-limit">Needs approval above (KES)</Label>
              <Input id="pol-limit" type="number" min={0} defaultValue={p.approvalAbove} onBlur={(e) => Number(e.target.value) !== p.approvalAbove && save.mutate({ approvalAbove: Math.max(0, Math.round(Number(e.target.value))) })} />
            </div>
            {flag("autoApply", "Apply automatically within the limit", "Otherwise every proposal waits for a person.")}
            {flag("notify", "Tell customers", "In the app, when the time is added.")}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RunDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const { can, session } = useAdminPermissions();
  const run = useQuery({
    queryKey: ["admin", "compensation-run", id],
    queryFn: () => compensationApi.get(id),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "approved" || q.state.data.status === "applying") ? 5_000 : false),
  });
  const [page, setPage] = useState(1);
  const people = useQuery({ queryKey: ["admin", "compensation-customers", id, page, run.data?.status], queryFn: () => compensationApi.customers(id, page), enabled: !!run.data });
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const after = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "compensation-run", id] });
    void qc.invalidateQueries({ queryKey: ["admin", "compensation"] });
  };
  const request = useMutation({ mutationFn: () => compensationApi.request(id), onSuccess: after, onError: (e) => toast.error(errorMessage(e)) });
  const cancel = useMutation({ mutationFn: () => compensationApi.cancel(id), onSuccess: after, onError: (e) => toast.error(errorMessage(e)) });

  if (run.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  if (run.isError) return <p className="text-sm text-danger">{errorMessage(run.error)}</p>;
  const r = run.data!;
  const me = session?.user?.id;
  const ownRun = r.createdById === me || r.requestedById === me;
  const totalPages = people.data ? Math.max(1, Math.ceil(people.data.meta.total / people.data.meta.limit)) : 1;

  return (
    <div className="space-y-6">
      <Link to="/admin/compensation" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Compensation
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">{r.ref}</span>
            <StatusBadge status={r.status} label={COMPENSATION_STATUS_LABEL[r.status]} tone={TONE[r.status]} size="md" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{r.title}</h1>
          <p className="text-sm text-muted-foreground">
            {describeGrant(r.grant)}
            {r.incidentRef && r.incidentId && (
              <>
                {" · "}
                <Link to={`/admin/incidents/${r.incidentId}`} className="underline">{r.incidentRef}</Link>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {r.status === "draft" && can("compensation.manage") && (
            <Button onClick={() => request.mutate()} disabled={request.isPending}>Send for approval</Button>
          )}
          {r.status === "requested" && can("compensation.approve") && (
            <>
              <Button onClick={() => setDecision("approve")} disabled={ownRun} title={ownRun ? "Someone other than the planner approves" : undefined}>Approve</Button>
              <Button variant="outline" onClick={() => setDecision("reject")} disabled={ownRun}>Reject</Button>
            </>
          )}
          {(r.status === "draft" || r.status === "requested") && can("compensation.manage") && (
            <Button variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending}>Cancel</Button>
          )}
        </div>
      </header>
      {r.status === "requested" && ownRun && can("compensation.approve") && (
        <p className="text-sm text-muted-foreground">You planned this one, so someone else approves it.</p>
      )}

      <section className="grid gap-3 sm:grid-cols-4" aria-label="Totals">
        {[
          ["Customers", r.customerCount.toLocaleString()],
          ["Value", formatCurrency(r.totalValue)],
          ["Applied", r.appliedCount.toLocaleString()],
          ["Skipped", r.skippedCount.toLocaleString()],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-border bg-card p-4">
            <p className="text-sm text-muted-foreground">{k}</p>
            <p className="text-xl font-semibold tabular-nums">{v}</p>
          </div>
        ))}
      </section>

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">Planned by</dt><dd>{r.createdBy ?? "—"} · {formatDate(r.createdAt, { dateStyle: "medium", timeStyle: "short" })}</dd></div>
        <div><dt className="text-muted-foreground">Asked for by</dt><dd>{r.requestedBy ?? "—"}</dd></div>
        <div><dt className="text-muted-foreground">Decided by</dt><dd>{r.decidedBy ?? "—"}{r.decisionNote ? ` — “${r.decisionNote}”` : ""}</dd></div>
        <div><dt className="text-muted-foreground">Customers told</dt><dd>{[r.notifyInApp && "in the app", r.notifySms && "by SMS"].filter(Boolean).join(" and ") || "No"}</dd></div>
        {r.note && <div className="sm:col-span-2"><dt className="text-muted-foreground">Note</dt><dd>{r.note}</dd></div>}
        {r.message && <div className="sm:col-span-2"><dt className="text-muted-foreground">Message</dt><dd className="whitespace-pre-wrap">{r.message}</dd></div>}
      </dl>

      <section className="space-y-2" aria-label="Customers">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Users className="h-4 w-4" aria-hidden /> Customers</h2>
        {people.isLoading ? (
          <Skeleton className="h-40" />
        ) : (people.data?.data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">{r.status === "draft" ? "The list is fixed when it's sent for approval." : "Nobody."}</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-xl border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead className="text-right">Value</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {people.data!.data.map((g) => (
                    <TableRow key={g.customerId}>
                      <TableCell>
                        <Link to={`/admin/customers/${g.customerId}`} className="hover:underline">{g.fullName}</Link>
                        <p className="text-xs text-muted-foreground">{g.accountNumber}</p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatCurrency(g.value)}</TableCell>
                      <TableCell>
                        <StatusBadge status={g.status} label={g.status === "applied" ? "Given" : g.status === "skipped" ? `Skipped${g.skipReason ? `: ${g.skipReason}` : ""}` : "Pending"} tone={g.status === "applied" ? "success" : g.status === "skipped" ? "neutral" : "info"} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-end gap-2 text-sm">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                <span>{page} / {totalPages}</span>
                <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            )}
          </>
        )}
      </section>
      <DecideDialog id={id} decision={decision} onClose={() => setDecision(null)} onDone={after} totalValue={r.totalValue} customers={r.customerCount} />
    </div>
  );
}

function DecideDialog({ id, decision, onClose, onDone, totalValue, customers }: { id: string; decision: "approve" | "reject" | null; onClose: () => void; onDone: () => void; totalValue: number; customers: number }) {
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: () => compensationApi.decide(id, decision === "approve", note.trim()),
    onSuccess: (r) => {
      toast.success(decision === "approve" ? `${r.ref} approved; applying now` : `${r.ref} rejected`);
      onDone();
      onClose();
      setNote("");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={!!decision} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{decision === "approve" ? "Approve compensation" : "Reject compensation"}</DialogTitle>
          <DialogDescription>
            {decision === "approve" ? `${customers.toLocaleString()} customers, ${formatCurrency(totalValue)} in total. It's applied straight away.` : "Nothing is given. The planner sees your note."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="dec-note">Note{decision === "reject" ? "" : " (optional)"}</Label>
          <Textarea id="dec-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </div>
        <DialogFooter>
          <Button variant={decision === "reject" ? "destructive" : "default"} onClick={() => decide.mutate()} disabled={decide.isPending || (decision === "reject" && !note.trim())}>
            {decision === "approve" ? "Approve" : "Reject"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
