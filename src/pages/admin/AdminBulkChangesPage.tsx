import { useId, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, ShieldCheck, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { CustomerFilterFields } from "@/components/admin/customers/CustomerFilterFields";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import {
  BULK_MAX,
  BULK_NEEDS,
  bulkApi,
  describeChange,
  type BulkAction,
  type BulkChange,
  type BulkItemStatus,
  type BulkParams,
  type BulkPreview,
  type BulkStatus,
  type BulkValues,
  type BulkWho,
  type CustomerFilters,
} from "@/lib/bulk-api";
import { formatCurrency, formatDate, relativeTime } from "@/lib/format";

const STATUS: Record<BulkStatus, { tone: StatusTone; label: string }> = {
  requested: { tone: "warning", label: "Waiting for approval" },
  approved: { tone: "info", label: "Starting" },
  applying: { tone: "info", label: "Working" },
  done: { tone: "success", label: "Done" },
  rejected: { tone: "danger", label: "Declined" },
  cancelled: { tone: "neutral", label: "Withdrawn" },
  undoing: { tone: "info", label: "Undoing" },
  undone: { tone: "neutral", label: "Undone" },
  expired: { tone: "neutral", label: "Nobody decided" },
};
const ITEM: Record<BulkItemStatus, { tone: StatusTone; label: string }> = {
  pending: { tone: "warning", label: "Waiting" },
  done: { tone: "success", label: "Changed" },
  skipped: { tone: "neutral", label: "Left out" },
  failed: { tone: "danger", label: "Failed" },
  undone: { tone: "neutral", label: "Undone" },
  kept: { tone: "warning", label: "Kept the change" },
};
const ACTIONS: { value: BulkAction; label: string }[] = [
  { value: "plan", label: "Change the package" },
  { value: "area", label: "Change the area" },
  { value: "expiry", label: "Change the expiry date" },
  { value: "suspend", label: "Suspend" },
  { value: "reactivate", label: "Reactivate" },
  { value: "message", label: "Send a message" },
];
const working = (s?: BulkStatus) => s === "approved" || s === "applying" || s === "undoing";
const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? "customer" : "customers"}`;

/** Changing many customers at once: the list, a new one, and one with its result per customer. */
export default function AdminBulkChangesPage() {
  const { id } = useParams<{ id?: string }>();
  return !id ? <ChangeList /> : id === "new" ? <NewChange /> : <ChangeDetail id={id} />;
}

function Back({ to, label }: { to: string; label: string }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden /> {label}
    </Link>
  );
}

function ChangeList() {
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ["admin", "bulk", page],
    queryFn: () => bulkApi.list(page),
    refetchInterval: (q) => (q.state.data?.data.some((c) => working(c.status)) ? 3_000 : 30_000),
  });
  const rows = list.data?.data;
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Change many customers</h1>
          <p className="text-sm text-muted-foreground">Up to {BULK_MAX} at once. You see every change before anything happens, and can undo it for 24 hours.</p>
        </div>
        <Button asChild>
          <Link to="/admin/customers/changes/new">Start a change</Link>
        </Button>
      </header>
      {list.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : list.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(list.error)}</p>
      ) : !rows?.length ? (
        <EmptyState title="No changes yet" description="Move a whole area to a new package, add days after an outage, or send a group a message." />
      ) : (
        <ul className="divide-y rounded-xl border bg-card shadow-xs">
          {rows.map((c) => (
            <li key={c.id}>
              <Link to={`/admin/customers/changes/${c.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-muted/40">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="break-words text-sm font-medium">{describeChange(c.params)}</p>
                  <p className="break-words text-xs text-muted-foreground">
                    {c.ref}, {people(c.changeCount)}, by {c.createdBy} {relativeTime(c.createdAt)}
                  </p>
                </div>
                <StatusBadge status={c.status} tone={STATUS[c.status].tone} label={STATUS[c.status].label} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.data && list.data.meta.total > list.data.meta.limit && (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <Button size="sm" variant="outline" disabled={!list.data.meta.hasMore} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
    </div>
  );
}

function NewChange() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  // The customers page hands over the people ticked there, or its filters.
  const given = useLocation().state as { ids?: string[]; filter?: CustomerFilters } | null;
  const [ids, setIds] = useState<string[] | null>(given?.ids?.length ? given.ids : null);
  const [filter, setFilter] = useState<CustomerFilters>(given?.filter ?? {});
  const [draft, setDraft] = useState<Draft>({ action: "", planId: "", when: "next_renewal", area: "", mode: "add", days: "", until: "", why: "", title: "", body: "", inApp: true, sms: false });
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState<{ who: BulkWho; params: BulkParams; requestKey: string; data: BulkPreview } | null>(null);

  const params = paramsOf(draft);
  const filtered = Object.values(filter).some(Boolean);
  const who: BulkWho | null = ids ? { ids } : filtered ? { filter } : null;
  const look = useMutation({
    mutationFn: async () => ({ who: who!, params: params!, requestKey: crypto.randomUUID(), data: await bulkApi.preview(who!, params!) }),
    onSuccess: setShown,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const confirm = useMutation({
    mutationFn: () => bulkApi.create({ who: shown!.who, params: shown!.params, fingerprint: shown!.data.fingerprint, requestKey: shown!.requestKey, reason: reason.trim() }),
    onSuccess: (c) => {
      toast.success(c.status === "requested" ? "Sent for approval. Nothing changes until someone approves it." : "Started. You can leave this page.");
      void qc.invalidateQueries({ queryKey: ["admin", "bulk"] });
      navigate(`/admin/customers/changes/${c.id}`, { replace: true });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      // Somebody changed meanwhile: show the list as it is now.
      if ((e as { code?: string }).code === "BULK_PREVIEW_OLD") look.mutate();
    },
  });

  if (shown) {
    const d = shown.data;
    return (
      <div className="space-y-5">
        <button type="button" onClick={() => setShown(null)} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Change something
        </button>
        <header>
          <h1 className="break-words text-2xl font-semibold tracking-tight">{describeChange({ ...shown.params, ...(shown.params.action === "plan" ? { planName: d.rows.find((r) => r.after)?.after?.plan ?? undefined } : {}) } as BulkParams)}</h1>
          <p className="text-sm text-muted-foreground">Nothing has changed yet. Check the list, then confirm.</p>
        </header>
        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs" aria-label="What will happen">
          <p className="text-sm">
            <strong>{people(d.change)}</strong> will change{d.skip ? `, ${d.skip.toLocaleString()} left out` : ""}.
            {d.moneyKes > 0 && <> This gives away about <strong>{formatCurrency(d.moneyKes)}</strong> of service.</>}
            {shown.params.action === "plan" && " Nobody is charged now, and their paid days stay."}
          </p>
          {d.sms && (
            <p className="text-sm">
              Each SMS counts as {d.sms.parts} {d.sms.parts === 1 ? "message" : "messages"}.
              {d.sms.costKes !== null && ` It costs about ${formatCurrency(d.sms.costKes)}. Your balance is ${formatCurrency(d.sms.balanceKes ?? 0)}.`}
              {d.sms.balanceWarning && <b className="text-warning"> {d.sms.balanceWarning}</b>}
            </p>
          )}
          {d.change > 0 && (
            <>
              <p className={`flex items-start gap-1.5 text-sm ${d.needsApproval ? "text-warning" : "text-muted-foreground"}`}>
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                {d.needsApproval
                  ? `Someone else must approve this, because it ${d.change > d.aloneUpTo ? `changes more than ${d.aloneUpTo} customers` : "gives away money"}.`
                  : "This starts as soon as you confirm."}
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="bulk-reason">Why are you doing this?</Label>
                <Input id="bulk-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="For example: the Home 5 package is ending" />
              </div>
              <Button onClick={() => confirm.mutate()} disabled={confirm.isPending || look.isPending || reason.trim().length < 3}>
                {confirm.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />}
                {d.needsApproval ? "Send for approval" : `Confirm for ${people(d.change)}`}
              </Button>
            </>
          )}
        </section>
        <CustomerRows action={shown.params.action} rows={d.rows.map((r) => ({ ...r, badge: r.skip ? ITEM.skipped : null, note: r.skip }))} />
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <Back to="/admin/customers/changes" label="All changes" />
      <h1 className="text-2xl font-semibold tracking-tight">Start a change</h1>
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">Who</h2>
        {ids ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <p>{people(ids.length)} you ticked</p>
            <Button size="sm" variant="outline" onClick={() => setIds(null)}>Use filters instead</Button>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Everyone who matches, up to {BULK_MAX}. To choose people one by one, tick them in <Link to="/admin/customers" className="text-primary underline-offset-4 hover:underline">All customers</Link>.
            </p>
            <CustomerFilterFields value={filter} onChange={setFilter} />
          </>
        )}
      </section>
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs">
        <h2 className="font-semibold">What</h2>
        <ActionFields draft={draft} set={(p) => setDraft((d) => ({ ...d, ...p }))} actions={ACTIONS.filter((a) => can(BULK_NEEDS[a.value]))} />
      </section>
      <div className="space-y-2">
        <Button onClick={() => look.mutate()} disabled={!who || !params || look.isPending}>
          {look.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />} See what will change
        </Button>
        {!who && <p className="text-sm text-muted-foreground">Choose at least one filter first.</p>}
      </div>
    </div>
  );
}

interface Draft {
  action: BulkAction | "";
  planId: string;
  when: "now" | "next_renewal";
  area: string;
  mode: "add" | "until";
  days: string;
  until: string;
  why: "non_payment" | "abuse" | "other" | "";
  title: string;
  body: string;
  inApp: boolean;
  sms: boolean;
}

/** The change as the server takes it, or null while something is missing. */
function paramsOf(d: Draft): BulkParams | null {
  switch (d.action) {
    case "plan":
      return d.planId ? { action: "plan", planId: d.planId, when: d.when } : null;
    case "area":
      return d.area.trim() ? { action: "area", area: d.area.trim() } : null;
    case "expiry": {
      if (d.mode === "until") return d.until ? { action: "expiry", mode: "until", until: new Date(`${d.until}T23:59:59+03:00`).toISOString() } : null;
      const days = Number(d.days);
      return Number.isInteger(days) && days >= 1 && days <= 366 ? { action: "expiry", mode: "add", days } : null;
    }
    case "suspend":
      return d.why ? { action: "suspend", why: d.why } : null;
    case "reactivate":
      return { action: "reactivate" };
    case "message":
      return d.title.trim().length >= 3 && d.body.trim().length >= 5 && (d.inApp || d.sms) ? { action: "message", title: d.title.trim(), body: d.body.trim(), inApp: d.inApp, sms: d.sms } : null;
    default:
      return null;
  }
}

function ActionFields({ draft: d, set, actions }: { draft: Draft; set: (p: Partial<Draft>) => void; actions: typeof ACTIONS }) {
  const id = useId();
  const { can } = useAdminPermissions();
  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans, enabled: d.action === "plan" && can("plans.view") });
  const areas = useQuery({ queryKey: ["admin", "customer-areas"], queryFn: bulkApi.areas, enabled: d.action === "area" && can("customers.view") });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor={`${id}-action`}>What should happen</Label>
        <Select value={d.action} onValueChange={(v) => set({ action: v as BulkAction })}>
          <SelectTrigger id={`${id}-action`}><SelectValue placeholder="Choose" /></SelectTrigger>
          <SelectContent>{actions.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {d.action === "plan" && (
        <>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${id}-plan`}>New package</Label>
            <Select value={d.planId} onValueChange={(v) => set({ planId: v })}>
              <SelectTrigger id={`${id}-plan`}><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{plans.data?.filter((p) => p.isActive !== false).map((p) => <SelectItem key={p.id} value={p.id}>{p.name}, {formatCurrency(p.price)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-when`}>When</Label>
            <Select value={d.when} onValueChange={(v) => set({ when: v as Draft["when"] })}>
              <SelectTrigger id={`${id}-when`}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="next_renewal">At their next renewal</SelectItem>
                <SelectItem value="now">Now, for the days left too</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">Nobody is charged now. They pay the new price when they next renew. Customers with no paid time left move straight away.</p>
        </>
      )}
      {d.action === "area" && (
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${id}-area`}>New area</Label>
          <Input id={`${id}-area`} list={`${id}-areas`} maxLength={120} value={d.area} onChange={(e) => set({ area: e.target.value })} />
          <datalist id={`${id}-areas`}>{areas.data?.map((a) => <option key={a.area} value={a.area} />)}</datalist>
        </div>
      )}
      {d.action === "expiry" && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-mode`}>How</Label>
            <Select value={d.mode} onValueChange={(v) => set({ mode: v as Draft["mode"] })}>
              <SelectTrigger id={`${id}-mode`}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="add">Add days</SelectItem>
                <SelectItem value="until">Move to one date</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-when2`}>{d.mode === "add" ? "Days to add" : "New expiry date"}</Label>
            {d.mode === "add" ? (
              <Input id={`${id}-when2`} type="number" min={1} max={366} value={d.days} onChange={(e) => set({ days: e.target.value })} />
            ) : (
              <Input id={`${id}-when2`} type="date" value={d.until} onChange={(e) => set({ until: e.target.value })} />
            )}
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">This only adds time. Nobody's date moves earlier. Customers who ran out are reconnected.</p>
        </>
      )}
      {d.action === "suspend" && (
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${id}-why`}>Why they are suspended</Label>
          <Select value={d.why} onValueChange={(v) => set({ why: v as Draft["why"] })}>
            <SelectTrigger id={`${id}-why`}><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="non_payment">Not paid: a payment reconnects them</SelectItem>
              <SelectItem value="abuse">Abuse: only staff reconnect them</SelectItem>
              <SelectItem value="other">Another reason: only staff reconnect them</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {d.action === "message" && (
        <>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${id}-title`}>Title</Label>
            <Input id={`${id}-title`} maxLength={80} value={d.title} onChange={(e) => set({ title: e.target.value })} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${id}-body`}>Message</Label>
            <Textarea id={`${id}-body`} maxLength={480} rows={4} value={d.body} onChange={(e) => set({ body: e.target.value })} />
          </div>
          <div className="flex flex-wrap gap-5 text-sm sm:col-span-2">
            <label className="flex items-center gap-2"><Checkbox checked={d.inApp} onCheckedChange={(v) => set({ inApp: v === true })} /> In the app</label>
            <label className="flex items-center gap-2"><Checkbox checked={d.sms} onCheckedChange={(v) => set({ sms: v === true })} /> By SMS</label>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">For service news only. Offers go through Send a message, which checks who agreed to get them. A message cannot be undone.</p>
        </>
      )}
    </div>
  );
}

const value = (a: BulkAction, v: BulkValues | null): string => {
  if (!v) return "";
  if (a === "plan") return v.plan ?? "No package";
  if (a === "area") return v.area || "No area";
  if (a === "expiry") return v.expiresAt ? formatDate(v.expiresAt) : "No date";
  return v.status ? v.status.charAt(0).toUpperCase() + v.status.slice(1) : "";
};

interface RowView {
  customerId: string;
  fullName: string;
  accountNumber: string;
  before: BulkValues;
  after: BulkValues | null;
  moneyKes: number;
  note: string | null;
  badge: { tone: StatusTone; label: string } | null;
}

function CustomerRows({ action, rows }: { action: BulkAction; rows: RowView[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 50);
  const money = rows.some((r) => r.moneyKes > 0);
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              {action !== "message" && <TableHead>Now, then after</TableHead>}
              {money && <TableHead className="text-right">Given away</TableHead>}
              <TableHead>Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => (
              <TableRow key={r.customerId}>
                <TableCell className="min-w-24 sm:min-w-36">
                  <Link to={`/admin/customers/${r.customerId}`} className="break-words text-sm font-medium hover:underline">{r.fullName}</Link>
                  <p className="font-mono text-xs text-muted-foreground">{r.accountNumber}</p>
                </TableCell>
                {action !== "message" && (
                  <TableCell className="min-w-24 break-words text-sm sm:min-w-36">
                    <span className="text-muted-foreground">{value(action, r.before)}</span>
                    {r.after && <><br /><span className="font-medium">{value(action, r.after)}</span></>}
                  </TableCell>
                )}
                {money && <TableCell className="num text-right text-sm">{r.moneyKes ? formatCurrency(r.moneyKes) : ""}</TableCell>}
                <TableCell className="min-w-24 text-sm sm:min-w-32">
                  {r.badge ? <StatusBadge status="bulk" tone={r.badge.tone} label={r.badge.label} /> : "Will change"}
                  {r.note && <p className="mt-1 text-xs text-muted-foreground">{r.note}</p>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {!all && rows.length > shown.length && <Button variant="outline" size="sm" onClick={() => setAll(true)}>Show all {rows.length.toLocaleString()}</Button>}
    </div>
  );
}

function ChangeDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const { can, session } = useAdminPermissions();
  const q = useQuery({ queryKey: ["admin", "bulk", "one", id], queryFn: () => bulkApi.get(id), refetchInterval: (x) => (working(x.state.data?.status) ? 2_000 : false) });
  const act = useMutation({
    mutationFn: (what: "approve" | "reject" | "cancel" | "undo") => bulkApi.act(id, what),
    onSuccess: (c) => {
      qc.setQueryData(["admin", "bulk", "one", id], c);
      void qc.invalidateQueries({ queryKey: ["admin", "bulk"] });
      void qc.invalidateQueries({ queryKey: ["admin", "customers"] });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      void q.refetch();
    },
  });
  if (q.isLoading) return <Skeleton className="h-64 rounded-xl" />;
  if (!q.data) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p className="text-danger">{errorMessage(q.error)}</p>
        <Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button>
      </div>
    );
  }
  const c = q.data;
  const mine = c.createdById === session?.user.id;
  const may = can(BULK_NEEDS[c.action]);
  return (
    <div className="space-y-5">
      <Back to="/admin/customers/changes" label="All changes" />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="break-words text-2xl font-semibold tracking-tight">{describeChange(c.params)}</h1>
          <p className="break-words text-sm text-muted-foreground">{c.ref}, by {mine ? "you" : c.createdBy} on {formatDate(c.createdAt)}: {c.reason}</p>
          {c.params.action === "message" && <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 text-sm">{c.params.body}</p>}
        </div>
        <StatusBadge status={c.status} tone={STATUS[c.status].tone} label={STATUS[c.status].label} />
      </header>
      <Progressing c={c} />
      {c.status === "requested" && (
        <section className="space-y-3 rounded-xl border bg-card p-4 text-sm shadow-xs" aria-label="Approval">
          <p>
            {people(c.changeCount)} will change.{c.moneyKes > 0 && ` This gives away about ${formatCurrency(c.moneyKes)} of service.`} {mine ? "Someone else decides. If you are the only person here, you can approve it yourself." : "Nothing changes until you approve it."}
          </p>
          <div className="flex flex-wrap gap-2">
            {may && <Button size="sm" disabled={act.isPending} onClick={() => act.mutate("approve")}>{mine ? "Approve it myself" : "Approve"}</Button>}
            {mine ? (
              <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("cancel")}>Withdraw</Button>
            ) : (
              may && <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("reject")}>Decline</Button>
            )}
          </div>
        </section>
      )}
      {c.undoUntil && may && c.counts.done > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 text-sm shadow-xs">
          <p className="min-w-0 flex-1 basis-64">You can undo this until {formatDate(c.undoUntil, { dateStyle: "medium", timeStyle: "short" })}. Customers who were changed again or paid since keep the change.</p>
          <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate("undo")}><Undo2 className="mr-1 h-4 w-4" aria-hidden /> Undo</Button>
        </section>
      )}
      <CustomerRows action={c.action} rows={c.items.map((i) => ({ ...i, badge: ITEM[i.status] }))} />
    </div>
  );
}

function Progressing({ c }: { c: BulkChange }) {
  const n = c.counts;
  const did = c.status === "undoing" ? n.undone + n.kept : n.done + n.failed;
  const of = did + (c.status === "undoing" ? n.done : n.pending);
  if (working(c.status)) {
    return (
      <div className="space-y-2" role="status">
        <p className="text-sm">{did.toLocaleString()} of {of.toLocaleString()}. This goes on by itself, so you can leave this page.</p>
        <Progress value={of ? (did / of) * 100 : 0} aria-label="Progress" />
      </div>
    );
  }
  const parts = [n.done && `${n.done} changed`, n.undone && `${n.undone} undone`, n.kept && `${n.kept} kept the change`, n.skipped && `${n.skipped} left out`, n.failed && `${n.failed} failed`].filter(Boolean);
  return (
    <div className="space-y-1 text-sm">
      {(c.status === "done" || c.status === "undone") && <p>{parts.join(", ")}.</p>}
      {c.decidedBy && <p className="text-muted-foreground">{c.status === "rejected" ? "Declined" : c.status === "cancelled" ? "Withdrawn" : "Approved"} by {c.decidedBy}{c.decisionNote ? `: ${c.decisionNote}` : ""}</p>}
    </div>
  );
}
