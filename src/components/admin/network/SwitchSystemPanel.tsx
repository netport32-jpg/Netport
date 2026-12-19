import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowRight, CheckCircle2, Globe, KeyRound, Loader2, Lock, Network, Plus, RotateCcw, Search, ShieldAlert, Timer, Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { discoveryApi, type Discovery, type DiscoveryDetail, type ForeignKind, type ImportSummary } from "@/lib/discovery-api";
import { routerApi } from "@/lib/router-api";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { CodeBlock } from "./CopyButton";

const QK = ["admin", "discoveries"] as const;
const FOREIGN_ICON: Record<ForeignKind, typeof Globe> = {
  radius: KeyRound, vpn: Lock, scheduler: Timer, script: Timer, walled_garden: Globe, hotspot_portal: Globe, router_user: ShieldAlert,
};
const STATUS_LABEL: Record<Discovery["status"], string> = {
  pending: "Waiting for router", receiving: "Uploading", ready: "Ready to review", failed: "Failed", imported: "Imported",
};
const tone = (s: Discovery["status"]): "danger" | "info" | "success" | "neutral" => (s === "failed" ? "danger" : s === "ready" ? "info" : s === "imported" ? "success" : "neutral");

/** Nairobi calendar date n days from now (yyyy-mm-dd). */
const nairobiDate = (days: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date(Date.now() + days * 86_400_000));

/**
 * "Switch from another system": run a read-only command on a router that another biller manages,
 * review what's there, import PPPoE users onto packages (passwords kept), then disable the old
 * system with a script that has a one-paste rollback.
 */
export function SwitchSystemPanel() {
  const qc = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);
  const [command, setCommand] = useState<{ id: string; text: string; expiresAt: string } | null>(null);
  const list = useQuery({ queryKey: QK, queryFn: discoveryApi.list });

  const start = useMutation({
    mutationFn: () => discoveryApi.create(),
    onSuccess: (r) => {
      setCommand({ id: r.discovery.id, text: r.command, expiresAt: r.expiresAt });
      setOpenId(r.discovery.id);
      qc.invalidateQueries({ queryKey: QK });
    },
    onError: (e) => toast({ title: "Couldn't start", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-border bg-card p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-2xl space-y-1">
            <h3 className="font-display text-lg font-semibold">Moving from another billing system?</h3>
            <p className="text-sm text-muted-foreground">
              Paste one command on the router. It only <strong className="text-foreground">reads</strong> the configuration and sends it here. Nothing on the
              router changes. You'll see what the old system installed, map its profiles to your packages and bring customers over with their
              current passwords, so nobody reconfigures anything.
            </p>
          </div>
          <Button onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />} Scan a router
          </Button>
        </div>
        <ol className="mt-4 grid gap-2 text-xs text-muted-foreground sm:grid-cols-4">
          {["Scan (read-only)", "Review what's there", "Import customers", "Switch over (reversible)"].map((s, i) => (
            <li key={s} className="flex items-center gap-2 rounded-lg bg-surface-sunken px-3 py-2">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">{i + 1}</span> {s}
            </li>
          ))}
        </ol>
      </div>

      {openId && <DiscoveryView id={openId} command={command?.id === openId ? command : null} onClose={() => setOpenId(null)} />}

      <div className="space-y-2">
        <h4 className="text-sm font-medium">Recent scans</h4>
        {list.isLoading ? (
          <Skeleton className="h-12 rounded-lg" />
        ) : !list.data?.length ? (
          <p className="text-sm text-muted-foreground">No scans yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {list.data.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                  onClick={() => setOpenId(d.id)}
                  aria-current={openId === d.id}
                >
                  <span className="text-muted-foreground">Started {relativeTime(d.createdAt)}</span>
                  <StatusBadge status={d.status} tone={tone(d.status)} label={STATUS_LABEL[d.status]} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function DiscoveryView({ id, command, onClose }: { id: string; command: { text: string; expiresAt: string } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: [...QK, id],
    queryFn: () => discoveryApi.get(id),
    // Live: poll while the router is uploading.
    refetchInterval: (q) => (["pending", "receiving"].includes(q.state.data?.discovery.status ?? "pending") ? 3000 : false),
  });
  const status = detail.data?.discovery.status;
  useEffect(() => {
    if (status && !["pending", "receiving"].includes(status)) qc.invalidateQueries({ queryKey: QK, exact: true });
  }, [status, qc]);

  if (detail.isLoading || !detail.data) return <Skeleton className="h-40 rounded-xl" />;
  const { discovery, report, plan } = detail.data;

  return (
    <section className="space-y-5 rounded-xl border border-border bg-card p-5" aria-live="polite">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-base font-semibold">
          {report?.router.identity ? `${report.router.identity}` : "Router scan"}
          {report?.router.version && <span className="ml-2 text-sm font-normal text-muted-foreground">RouterOS {report.router.version}{report.router.model ? ` · ${report.router.model}` : ""}</span>}
        </h3>
        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>

      {(discovery.status === "pending" || discovery.status === "receiving") && (
        <div className="space-y-3">
          {command && discovery.status === "pending" && !discovery.fetchedAt && (
            <>
              <p className="text-sm text-muted-foreground">Open the router in Winbox or WebFig → <strong className="text-foreground">New Terminal</strong>, paste this, press Enter. Needs RouterOS 7.13 or newer.</p>
              <CodeBlock title="Works once · expires in 30 minutes" text={command.text} />
            </>
          )}
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {discovery.status === "receiving" ? "Receiving the configuration…" : discovery.fetchedAt ? "Router is running the scan…" : "Waiting for the router…"}
          </p>
        </div>
      )}

      {discovery.status === "failed" && (
        <div className="flex gap-2 rounded-lg bg-danger/10 p-3 text-sm text-danger" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {discovery.error ?? "The scan failed."} Start a new scan to try again.
        </div>
      )}

      {report && plan && <Review id={id} detail={detail.data} />}
    </section>
  );
}

function Review({ id, detail }: { id: string; detail: DiscoveryDetail }) {
  const report = detail.report!;
  const plan = detail.plan!;
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat icon={ShieldAlert} label="From the other system" value={report.foreign.length} />
        <Stat icon={Users} label="PPPoE users" value={report.pppUsers.length} hint={report.hotspotUsers ? `+ ${report.hotspotUsers} hotspot users (not imported)` : undefined} />
        <Stat icon={Network} label="Profiles" value={report.profiles.length} />
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-medium">What the other system installed</h4>
        {report.foreign.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing found. This router looks unmanaged.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {report.foreign.map((f) => {
              const Icon = FOREIGN_ICON[f.kind];
              return (
                <li key={`${f.kind}:${f.detail}`} className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm">
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
                  <span><span className="font-medium">{f.label}</span><br /><span className="break-all text-muted-foreground">{f.detail}</span></span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ImportStep id={id} detail={detail} />

      <div className="space-y-3">
        <h4 className="text-sm font-medium">Switch over</h4>
        <p className="text-sm text-muted-foreground">
          After customers are imported and this router is connected to NetPort, paste this to <strong className="text-foreground">disable</strong> the old
          system. Nothing is deleted. If anything looks wrong, paste the rollback script and everything comes back.
        </p>
        {plan.cutover.warnings.map((w) => (
          <p key={w} className="flex gap-2 rounded-lg bg-warning/10 p-3 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /> {w}</p>
        ))}
        {plan.cutover.steps.some((s) => s.manual) && (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {plan.cutover.steps.filter((s) => s.manual).map((s) => <li key={s.detail}>• <span className="text-foreground">{s.label}:</span> {s.manual}</li>)}
          </ul>
        )}
        <div className="grid gap-3 lg:grid-cols-2">
          <CodeBlock title={<span className="flex items-center gap-1"><ArrowRight className="h-3.5 w-3.5" /> Cutover script</span>} text={plan.cutover.script} />
          <CodeBlock title={<span className="flex items-center gap-1"><RotateCcw className="h-3.5 w-3.5" /> Rollback script</span>} text={plan.cutover.rollback} />
        </div>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, label, value, hint }: { icon: typeof Globe; label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-lg bg-surface-sunken p-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="h-3.5 w-3.5" /> {label}</div>
      <div className="mt-1 font-display text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

interface Row { include: boolean; phone: string; fullName: string }

function ImportStep({ id, detail }: { id: string; detail: DiscoveryDetail }) {
  const qc = useQueryClient();
  const report = detail.report!;
  const plan = detail.plan!;
  const existing = useMemo(() => new Set(plan.existingUsernames), [plan.existingUsernames]);
  const nas = useQuery({ queryKey: ["admin", "nas"], queryFn: routerApi.listNas });

  const [nasId, setNasId] = useState<string>(detail.discovery.nasId ?? "");
  const [mapping, setMapping] = useState<Record<string, string>>(() =>
    Object.fromEntries(plan.profiles.filter((p) => p.suggestedPlanId).map((p) => [p.profile, p.suggestedPlanId!])),
  );
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(
      report.pppUsers.map((u) => [u.username, { include: !existing.has(u.username) && !!u.phoneGuess, phone: u.phoneGuess ? `0${u.phoneGuess.slice(3)}` : "", fullName: u.nameGuess ?? "" }]),
    ),
  );
  const [keepOnline, setKeepOnline] = useState(true);
  const [until, setUntil] = useState(nairobiDate(7));
  const [result, setResult] = useState<ImportSummary | null>(detail.discovery.importSummary);

  const createPlan = useMutation({
    mutationFn: (p: { profile: string; speedMbps: number; price: number }) =>
      adminApi.createPlan({ name: p.profile.slice(0, 40), speedMbps: p.speedMbps, price: p.price, billingCycleDays: 30 }),
    onSuccess: (created, p) => {
      setMapping((m) => ({ ...m, [p.profile]: created.id }));
      qc.invalidateQueries({ queryKey: [...QK, id] });
      toast({ title: `Package "${created.name}" created` });
    },
    onError: (e) => toast({ title: "Couldn't create package", description: errorMessage(e), variant: "destructive" }),
  });

  const selected = report.pppUsers.filter((u) => rows[u.username]?.include);
  const unmapped = [...new Set(selected.map((u) => u.profile ?? "default"))].filter((p) => !mapping[p]);
  const run = useMutation({
    mutationFn: () =>
      discoveryApi.import(id, {
        nasId: nasId || undefined,
        profiles: Object.entries(mapping).map(([profile, planId]) => ({ profile, planId })),
        users: selected.map((u) => ({ username: u.username, phone: rows[u.username].phone, fullName: rows[u.username].fullName || undefined })),
        serviceUntil: keepOnline ? until : null,
      }),
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: QK });
      toast({ title: `${r.created + r.linkedExisting} customers imported`, description: r.errors.length ? `${r.errors.length} need attention` : undefined });
    },
    onError: (e) => toast({ title: "Import failed", description: errorMessage(e), variant: "destructive" }),
  });
  const set = (u: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [u]: { ...r[u], ...patch } }));
  const errorsFor = new Map((result?.errors ?? []).map((e) => [e.username, e.message]));

  if (!report.pppUsers.length) return null;
  return (
    <div className="space-y-4">
      <h4 className="text-sm font-medium">Bring customers over</h4>

      <div className="space-y-2">
        <Label>Profiles → your packages</Label>
        <div className="divide-y divide-border rounded-lg border border-border">
          {report.profiles.filter((p) => p.users > 0).map((p) => (
            <ProfileRow
              key={p.name}
              profile={p}
              plans={plan.plans}
              value={mapping[p.name] ?? ""}
              onChange={(v) => setMapping((m) => ({ ...m, [p.name]: v }))}
              onCreate={(price) => createPlan.mutate({ profile: p.name, speedMbps: p.speedMbps ?? 1, price })}
              creating={createPlan.isPending && createPlan.variables?.profile === p.name}
            />
          ))}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="disc-nas">Router they connect through</Label>
          <Select value={nasId} onValueChange={setNasId}>
            <SelectTrigger id="disc-nas"><SelectValue placeholder="Choose a router" /></SelectTrigger>
            <SelectContent>{(nas.data ?? []).map((n) => <SelectItem key={n.id} value={n.id}>{n.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Checkbox id="disc-keep" checked={keepOnline} onCheckedChange={(v) => setKeepOnline(v === true)} />
            <Label htmlFor="disc-keep">Already paid the old system: keep them online until</Label>
          </div>
          <Input type="date" value={until} min={nairobiDate(1)} onChange={(e) => setUntil(e.target.value)} disabled={!keepOnline} aria-label="Keep online until" />
          <p className="text-xs text-muted-foreground">{keepOnline ? "After this date they renew through NetPort." : "Imported customers get an invoice and go online when they pay."}</p>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-10 px-3 py-2"><span className="sr-only">Import</span></th>
              <th className="px-3 py-2">Username</th>
              <th className="px-3 py-2">Profile</th>
              <th className="px-3 py-2">Phone</th>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Note</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {report.pppUsers.map((u) => {
              const r = rows[u.username];
              const done = existing.has(u.username);
              const err = errorsFor.get(u.username);
              return (
                <tr key={u.username} className={done ? "opacity-60" : undefined}>
                  <td className="px-3 py-2"><Checkbox checked={r.include} disabled={done} onCheckedChange={(v) => set(u.username, { include: v === true })} aria-label={`Import ${u.username}`} /></td>
                  <td className="px-3 py-2 font-mono text-xs">{u.username}</td>
                  <td className="px-3 py-2">{u.profile}</td>
                  <td className="px-3 py-2"><Input className="h-8 w-36" inputMode="tel" value={r.phone} placeholder="07…" onChange={(e) => set(u.username, { phone: e.target.value, include: !done && (r.include || !!e.target.value) })} aria-label={`Phone for ${u.username}`} /></td>
                  <td className="px-3 py-2"><Input className="h-8 w-44" value={r.fullName} placeholder={u.username} onChange={(e) => set(u.username, { fullName: e.target.value })} aria-label={`Name for ${u.username}`} /></td>
                  <td className="px-3 py-2 text-xs">
                    {done ? <span className="text-success">Already in NetPort</span> : err ? <span className="text-danger">{err}</span> : u.disabled ? <span className="text-muted-foreground">Disabled on old system</span> : <span className="text-muted-foreground" title={u.comment ?? undefined}>{u.comment?.slice(0, 40)}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => run.mutate()} disabled={run.isPending || !selected.length || !!unmapped.length || !nasId}>
          {run.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Users className="mr-2 h-4 w-4" />} Import {selected.length} customer{selected.length === 1 ? "" : "s"}
        </Button>
        <span className="text-xs text-muted-foreground">
          {!nasId ? "Choose a router." : unmapped.length ? `Choose a package for: ${unmapped.join(", ")}.` : "No SMS is sent. Tell customers when you're ready. Safe to run again."}
        </span>
      </div>
      {result && (
        <p className="flex items-center gap-2 text-sm">
          <CheckCircle2 className="h-4 w-4 text-success" /> {result.created} new, {result.linkedExisting} linked to existing customers, {result.skippedExisting} already imported
          {result.errors.length > 0 && <span className="text-danger">, {result.errors.length} need attention (see the table)</span>}.
        </p>
      )}
    </div>
  );
}

function ProfileRow({
  profile, plans, value, onChange, onCreate, creating,
}: {
  profile: { name: string; rateLimit: string | null; speedMbps: number | null; users: number };
  plans: { id: string; name: string; speedMbps: number; price: number }[];
  value: string;
  onChange: (v: string) => void;
  onCreate: (price: number) => void;
  creating: boolean;
}) {
  const [price, setPrice] = useState("");
  return (
    <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="text-sm">
        <span className="font-medium">{profile.name}</span>
        <span className="ml-2 text-muted-foreground">{profile.speedMbps ? `${profile.speedMbps} Mbps` : "no speed limit"} · {profile.users} user{profile.users === 1 ? "" : "s"}</span>
      </div>
      <div className="flex items-center gap-2">
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger className="h-8 w-56" aria-label={`Package for ${profile.name}`}><SelectValue placeholder="Choose a package" /></SelectTrigger>
          <SelectContent>{plans.map((p) => <SelectItem key={p.id} value={p.id}>{p.name} · {p.speedMbps} Mbps · KES {p.price}</SelectItem>)}</SelectContent>
        </Select>
        {!value && (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const n = Number(price);
              if (n >= 1) onCreate(n);
            }}
          >
            <Input className="h-8 w-24" inputMode="numeric" placeholder="KES" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ""))} aria-label={`Price for new ${profile.name} package`} />
            <Button type="submit" size="sm" variant="outline" className="h-8" disabled={creating || !price}>
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Create
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}

