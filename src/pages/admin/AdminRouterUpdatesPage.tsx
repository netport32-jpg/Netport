import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, CheckCircle2, Cpu, FileText, PauseCircle, PlayCircle, RefreshCw, Rocket, Settings2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";
import {
  ROLLOUT_ITEM_LABEL,
  ROLLOUT_STATUS_LABEL,
  UPDATE_STATUS_LABEL,
  updatesApi,
  type RolloutItemStatus,
  type RolloutStatus,
  type RouterOsChannel,
  type RouterUpdatePrefs,
  type RouterUpdateRow,
  type UpdateStatus,
} from "@/lib/operations-api";

const STATUS_TONE: Record<UpdateStatus, StatusTone> = {
  up_to_date: "success",
  update_available: "info",
  security_update: "danger",
  unsupported: "warning",
  unknown: "neutral",
};
const RUN_TONE: Record<RolloutStatus, StatusTone> = { scheduled: "neutral", running: "info", halted: "danger", done: "success", cancelled: "neutral" };
const ITEM_TONE: Record<RolloutItemStatus, StatusTone> = {
  pending: "neutral",
  installing: "info",
  rebooting: "info",
  firmware: "info",
  done: "success",
  failed: "danger",
  skipped: "neutral",
};
const CHANNELS: { value: RouterOsChannel; label: string; hint: string }[] = [
  { value: "long-term", label: "Long-term", hint: "Fewest changes. Best for core routers." },
  { value: "stable", label: "Stable", hint: "MikroTik's recommended channel." },
  { value: "testing", label: "Testing", hint: "Pre-release. Lab routers only." },
];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Router update centre (MASTER_PLAN §29.1): see which routers are behind (and which fixes are
 * security fixes), then roll out safely: canary first, batches inside the maintenance window,
 * each router checked back on the new version, and an automatic stop on the first failure.
 */
export default function AdminRouterUpdatesPage() {
  const { id } = useParams<{ id?: string }>();
  return id ? <RolloutDetail id={id} /> : <UpdateOverview />;
}

function UpdateOverview() {
  const { can } = useAdminPermissions();
  const overview = useQuery({ queryKey: ["admin", "router-updates"], queryFn: updatesApi.overview, refetchInterval: 60_000 });
  const runs = useQuery({ queryKey: ["admin", "router-update-runs"], queryFn: updatesApi.runs, refetchInterval: 30_000 });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [planning, setPlanning] = useState(false);
  const [settings, setSettings] = useState(false);
  const [changelog, setChangelog] = useState<{ channel: RouterOsChannel; version: string } | null>(null);
  const routers = overview.data?.routers ?? [];
  const updatable = (r: RouterUpdateRow) => (r.status === "update_available" || r.status === "security_update") && !r.inRollout;
  const canUpdate = can("network.updates");

  const toggle = (rid: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(rid);
      else next.delete(rid);
      return next;
    });
  const selectAll = () => setSelected(new Set(routers.filter(updatable).map((r) => r.id)));

  if (overview.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  if (overview.isError) return <p className="text-sm text-danger">{errorMessage(overview.error)}</p>;
  const o = overview.data!;
  const active = (runs.data ?? []).filter((r) => r.status === "scheduled" || r.status === "running" || r.status === "halted");

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Router updates</h1>
          <p className="text-sm text-muted-foreground">
            RouterOS versions against MikroTik's channels, checked every 6 hours. Updates go to one router first, then in batches inside your maintenance window.
          </p>
        </div>
        <div className="flex gap-2">
          {can("settings.manage") && (
            <Button variant="outline" onClick={() => setSettings(true)}>
              <Settings2 className="mr-1 h-4 w-4" /> Channel & window
            </Button>
          )}
          {canUpdate && (
            <Button disabled={selected.size === 0} onClick={() => setPlanning(true)}>
              <Rocket className="mr-1 h-4 w-4" /> Update {selected.size || ""} router{selected.size === 1 ? "" : "s"}
            </Button>
          )}
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Summary">
        <Tile label="Security updates" value={o.summary.securityUpdate} tone={o.summary.securityUpdate ? "danger" : "success"} icon={ShieldAlert} hint="Routers missing a fix MikroTik marked as security" />
        <Tile label="Updates available" value={o.summary.updateAvailable} tone="info" icon={RefreshCw} hint="Newer version on the router's channel" />
        <Tile label="Up to date" value={o.summary.upToDate} tone="success" icon={CheckCircle2} hint={`of ${o.summary.routers} routers`} />
        <Tile label="Need attention" value={o.summary.unsupported + o.summary.scriptOutdated} tone={o.summary.unsupported + o.summary.scriptOutdated ? "warning" : "neutral"} icon={AlertTriangle} hint="RouterOS 6, or an old setup script" />
      </section>

      <p className="text-xs text-muted-foreground">
        Latest:{" "}
        {CHANNELS.map((c, i) => (
          <span key={c.value}>
            {i > 0 && " · "}
            {c.label}{" "}
            {o.latest[c.value] ? (
              <button type="button" className="font-mono text-foreground underline-offset-2 hover:underline" onClick={() => setChangelog({ channel: c.value, version: o.latest[c.value]! })}>
                {o.latest[c.value]}
              </button>
            ) : (
              "—"
            )}
          </span>
        ))}
        . Your default channel: <strong>{CHANNELS.find((c) => c.value === o.prefs.channel)?.label ?? o.prefs.channel}</strong>, window {o.prefs.windowStart}–{o.prefs.windowEnd}.
      </p>

      {o.summary.scriptOutdated > 0 && (
        <div className="flex gap-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <p>
            {o.summary.scriptOutdated} router{o.summary.scriptOutdated === 1 ? " runs" : "s run"} an older NetPort setup script. Re-run the setup command from{" "}
            <Link to="/admin/routers" className="font-medium underline">Routers</Link> so NetPort can restart it after an update and report firmware and disk space.
          </p>
        </div>
      )}

      {active.length > 0 && (
        <section className="space-y-2" aria-label="Rollouts in progress">
          <h2 className="text-sm font-semibold">In progress</h2>
          <ul className="grid gap-2 md:grid-cols-2">
            {active.map((r) => (
              <li key={r.id}>
                <Link to={`/admin/router-updates/${r.id}`} className="block rounded-xl border border-border bg-card p-4 hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{r.ref}</span>
                    <StatusBadge status={r.status} label={ROLLOUT_STATUS_LABEL[r.status]} tone={RUN_TONE[r.status]} />
                    <span className="text-sm font-medium">→ {r.targetVersion}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {r.done ?? 0} of {r.total ?? 0} done{r.failed ? `, ${r.failed} failed` : ""}
                    {r.haltReason ? ` · ${r.haltReason}` : ""}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2" aria-label="Routers">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Routers</h2>
          {canUpdate && routers.some(updatable) && (
            <Button variant="ghost" size="sm" onClick={selectAll}>
              Select all that need an update
            </Button>
          )}
        </div>
        {routers.length === 0 ? (
          <EmptyState icon={Cpu} title="No routers yet" description="Add a router and its version shows up here after the first heartbeat." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  {canUpdate && <TableHead className="w-10"><span className="sr-only">Select</span></TableHead>}
                  <TableHead>Router</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden md:table-cell">Firmware</TableHead>
                  <TableHead className="hidden lg:table-cell">Disk free</TableHead>
                  <TableHead className="hidden md:table-cell">Last seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {routers.map((r) => (
                  <TableRow key={r.id} data-state={selected.has(r.id) ? "selected" : undefined}>
                    {canUpdate && (
                      <TableCell>
                        <Checkbox checked={selected.has(r.id)} disabled={!updatable(r)} onCheckedChange={(v) => toggle(r.id, v === true)} aria-label={`Select ${r.name}`} />
                      </TableCell>
                    )}
                    <TableCell>
                      <p className="font-medium">{r.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {[r.site, r.board, r.architecture].filter(Boolean).join(" · ") || "—"}
                      </p>
                    </TableCell>
                    <TableCell className="font-mono text-sm">
                      {r.version ?? "—"}
                      {r.latest && r.version && r.latest !== r.version && <span className="text-muted-foreground"> → {r.latest}</span>}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <StatusBadge status={r.status} label={UPDATE_STATUS_LABEL[r.status]} tone={STATUS_TONE[r.status]} />
                        {r.inRollout && (
                          <Link to={`/admin/router-updates/${r.inRollout.runId}`}>
                            <StatusBadge status={r.inRollout.status} label={`Rollout: ${ROLLOUT_ITEM_LABEL[r.inRollout.status]}`} tone="info" />
                          </Link>
                        )}
                        {!r.online && <StatusBadge status="offline" label="Offline" tone="warning" />}
                      </div>
                    </TableCell>
                    <TableCell className="hidden font-mono text-xs md:table-cell">
                      {r.firmwareCurrent ?? "—"}
                      {r.firmwareUpdate && <span className="text-warning"> → {r.firmwareUpgrade}</span>}
                    </TableCell>
                    <TableCell className="hidden text-sm lg:table-cell">{r.freeHddBytes != null ? `${Math.round(r.freeHddBytes / 1024 / 1024)} MB` : "—"}</TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground md:table-cell">{r.lastHeartbeatAt ? relativeTime(r.lastHeartbeatAt) : "Never"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {(runs.data ?? []).some((r) => r.status === "done" || r.status === "cancelled") && (
        <section className="space-y-2" aria-label="Past rollouts">
          <h2 className="text-sm font-semibold">Past rollouts</h2>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {(runs.data ?? [])
              .filter((r) => r.status === "done" || r.status === "cancelled")
              .map((r) => (
                <li key={r.id}>
                  <Link to={`/admin/router-updates/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-muted/50">
                    <span className="font-mono text-xs text-muted-foreground">{r.ref}</span>
                    <span>→ {r.targetVersion}</span>
                    <StatusBadge status={r.status} label={ROLLOUT_STATUS_LABEL[r.status]} tone={RUN_TONE[r.status]} />
                    <span className="text-muted-foreground">
                      {r.done} done{r.failed ? `, ${r.failed} failed` : ""}
                    </span>
                    <span className="ml-auto text-xs text-muted-foreground">{formatDate(r.createdAt, { dateStyle: "medium", timeStyle: "short" })}</span>
                  </Link>
                </li>
              ))}
          </ul>
        </section>
      )}

      <PlanRolloutDialog open={planning} onOpenChange={setPlanning} routers={routers.filter((r) => selected.has(r.id))} prefs={o.prefs} onDone={() => setSelected(new Set())} />
      <UpdatePrefsDialog open={settings} onOpenChange={setSettings} prefs={o.prefs} />
      <ChangelogDialog target={changelog} onClose={() => setChangelog(null)} />
    </div>
  );
}

function Tile({ label, value, hint, tone, icon: Icon }: { label: string; value: number; hint: string; tone: StatusTone; icon: typeof Cpu }) {
  const color = { success: "text-success", warning: "text-warning", danger: "text-danger", info: "text-info", neutral: "text-muted-foreground", primary: "text-primary" }[tone];
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{label}</p>
        <Icon className={`h-4 w-4 ${color}`} aria-hidden />
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function PlanRolloutDialog({ open, onOpenChange, routers, prefs, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; routers: RouterUpdateRow[]; prefs: RouterUpdatePrefs; onDone: () => void }) {
  const qc = useQueryClient();
  const [when, setWhen] = useState<"window" | "now">("window");
  const [channel, setChannel] = useState<RouterOsChannel>(prefs.channel);
  const [batch, setBatch] = useState(prefs.batchSize);
  const [canary, setCanary] = useState<string>("auto");
  const [firmware, setFirmware] = useState(true);
  const create = useMutation({
    mutationFn: () =>
      updatesApi.create({
        nasIds: routers.map((r) => r.id),
        channel,
        batchSize: batch,
        canaryNasId: canary === "auto" ? null : canary,
        upgradeFirmware: firmware,
        ...(when === "now" ? { windowStart: null, windowEnd: null } : {}),
      }),
    onSuccess: (run) => {
      void qc.invalidateQueries({ queryKey: ["admin", "router-updates"] });
      void qc.invalidateQueries({ queryKey: ["admin", "router-update-runs"] });
      const skipped = run.skipped?.length ? ` ${run.skipped.length} skipped: ${run.skipped.map((s) => `${s.name} (${s.reason})`).join("; ")}` : "";
      toast.success(`${run.ref} planned: ${run.items.length} router${run.items.length === 1 ? "" : "s"} to ${run.targetVersion}.${skipped}`);
      onDone();
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const security = routers.filter((r) => r.status === "security_update").length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Update {routers.length} router{routers.length === 1 ? "" : "s"}</DialogTitle>
          <DialogDescription>
            Each router saves a configuration export, downloads the new version and restarts. Customers on it drop for about two minutes.
            {security > 0 && ` ${security} of these ${security === 1 ? "is" : "are"} missing a security fix.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">When</legend>
            <RadioGroup value={when} onValueChange={(v) => setWhen(v as "window" | "now")}>
              <label className="flex items-start gap-3 rounded-lg border border-border p-3">
                <RadioGroupItem value="window" className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium">In the maintenance window ({prefs.windowStart}–{prefs.windowEnd})</span>
                  <span className="block text-xs text-muted-foreground">Recommended. Starts at the next window and pauses outside it.</span>
                </span>
              </label>
              <label className="flex items-start gap-3 rounded-lg border border-border p-3">
                <RadioGroupItem value="now" className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium">Now</span>
                  <span className="block text-xs text-muted-foreground">For an urgent security fix. Starts within a minute.</span>
                </span>
              </label>
            </RadioGroup>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ru-channel">Channel</Label>
              <Select value={channel} onValueChange={(v) => setChannel(v as RouterOsChannel)}>
                <SelectTrigger id="ru-channel"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((c) => (
                    <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{CHANNELS.find((c) => c.value === channel)?.hint}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ru-batch">Routers at a time</Label>
              <Input id="ru-batch" type="number" min={1} max={20} value={batch} onChange={(e) => setBatch(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} />
              <p className="text-xs text-muted-foreground">After the first one is back.</p>
            </div>
          </div>
          {routers.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="ru-canary">First router (canary)</Label>
              <Select value={canary} onValueChange={setCanary}>
                <SelectTrigger id="ru-canary"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">The one with the fewest customers</SelectItem>
                  {routers.map((r) => (
                    <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">The rest wait until it's back on the new version. Any failure stops the rollout.</p>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-sunken p-3">
            <div>
              <p className="text-sm font-semibold">Upgrade RouterBOARD firmware too</p>
              <p className="text-xs text-muted-foreground">One more restart. Skipped on CHR and when already current.</p>
            </div>
            <Switch checked={firmware} onCheckedChange={setFirmware} aria-label="Upgrade RouterBOARD firmware too" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending || routers.length === 0}>
            {create.isPending ? "Planning…" : when === "now" ? "Start now" : "Schedule"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UpdatePrefsDialog({ open, onOpenChange, prefs }: { open: boolean; onOpenChange: (o: boolean) => void; prefs: RouterUpdatePrefs }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(prefs);
  const valid = HHMM.test(draft.windowStart) && HHMM.test(draft.windowEnd) && draft.windowStart !== draft.windowEnd;
  const save = useMutation({
    mutationFn: () => updatesApi.setPrefs(draft),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "router-updates"] });
      toast.success("Saved");
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setDraft(prefs) : undefined, onOpenChange(o))}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Update defaults</DialogTitle>
          <DialogDescription>Used for new rollouts and for security alerts. Times are in your ISP's time zone.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="up-channel">Channel</Label>
            <Select value={draft.channel} onValueChange={(v) => setDraft({ ...draft, channel: v as RouterOsChannel })}>
              <SelectTrigger id="up-channel"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CHANNELS.map((c) => (
                  <SelectItem key={c.value} value={c.value}>{c.label} — {c.hint}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="up-start">Window starts</Label>
              <Input id="up-start" type="time" value={draft.windowStart} onChange={(e) => setDraft({ ...draft, windowStart: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="up-end">Window ends</Label>
              <Input id="up-end" type="time" value={draft.windowEnd} onChange={(e) => setDraft({ ...draft, windowEnd: e.target.value })} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="up-batch">Routers at a time</Label>
            <Input id="up-batch" type="number" min={1} max={20} value={draft.batchSize} onChange={(e) => setDraft({ ...draft, batchSize: Math.min(20, Math.max(1, Number(e.target.value) || 1)) })} />
          </div>
          {!valid && <p className="text-xs text-danger">Pick two different times.</p>}
        </div>
        <DialogFooter>
          <Button onClick={() => save.mutate()} disabled={!valid || save.isPending}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChangelogDialog({ target, onClose }: { target: { channel: RouterOsChannel; version: string } | null; onClose: () => void }) {
  const log = useQuery({
    queryKey: ["admin", "routeros-changelog", target?.channel, target?.version],
    queryFn: () => updatesApi.changelog(target!.channel, target!.version),
    enabled: !!target,
    staleTime: Infinity,
  });
  const lines = useMemo(() => (log.data?.changelog ?? "").split(/\r?\n/).filter((l) => l.trim()), [log.data]);
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileText className="h-4 w-4" aria-hidden /> RouterOS {target?.version}</DialogTitle>
          <DialogDescription>What changed, from MikroTik. Security lines are highlighted.</DialogDescription>
        </DialogHeader>
        {log.isLoading ? (
          <Skeleton className="h-40" />
        ) : lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No changelog stored for this version.</p>
        ) : (
          <ul className="space-y-1 font-mono text-xs">
            {lines.map((l, i) => (
              <li key={i} className={/security|CVE-/i.test(l) ? "rounded bg-danger-soft px-1 text-danger" : undefined}>{l}</li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RolloutDetail({ id }: { id: string }) {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const run = useQuery({
    queryKey: ["admin", "router-update-run", id],
    queryFn: () => updatesApi.run(id),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "running" || q.state.data.status === "scheduled") ? 10_000 : false),
  });
  const after = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "router-update-run", id] });
    void qc.invalidateQueries({ queryKey: ["admin", "router-update-runs"] });
    void qc.invalidateQueries({ queryKey: ["admin", "router-updates"] });
  };
  const cancel = useMutation({ mutationFn: () => updatesApi.cancel(id), onSuccess: after, onError: (e) => toast.error(errorMessage(e)) });
  const resume = useMutation({ mutationFn: () => updatesApi.resume(id), onSuccess: after, onError: (e) => toast.error(errorMessage(e)) });

  if (run.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  if (run.isError) return <p className="text-sm text-danger">{errorMessage(run.error)}</p>;
  const r = run.data!;
  const open = r.status === "scheduled" || r.status === "running" || r.status === "halted";

  return (
    <div className="space-y-6">
      <Link to="/admin/router-updates" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Router updates
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{r.ref}: RouterOS {r.targetVersion}</h1>
            <StatusBadge status={r.status} label={ROLLOUT_STATUS_LABEL[r.status]} tone={RUN_TONE[r.status]} size="md" />
          </div>
          <p className="text-sm text-muted-foreground">
            {r.channel} channel · {r.windowStart ? `window ${r.windowStart}–${r.windowEnd}` : "started straight away"} · {r.batchSize} at a time
            {r.upgradeFirmware ? " · with firmware" : ""}
            {r.createdBy ? ` · planned by ${r.createdBy}` : ""}
          </p>
        </div>
        {can("network.updates") && open && (
          <div className="flex gap-2">
            {r.status === "halted" && (
              <Button onClick={() => resume.mutate()} disabled={resume.isPending}>
                <PlayCircle className="mr-1 h-4 w-4" /> Continue with the rest
              </Button>
            )}
            <Button variant="outline" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
              <PauseCircle className="mr-1 h-4 w-4" /> Stop rollout
            </Button>
          </div>
        )}
      </header>

      {r.haltReason && (
        <div className={`flex gap-3 rounded-xl border p-4 text-sm ${r.status === "halted" ? "border-danger/40 bg-danger-soft" : "border-border bg-muted"}`} role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div>
            <p className="font-medium">{r.haltReason}</p>
            {r.status === "halted" && <p className="text-muted-foreground">Nothing else starts until someone looks. Check the router, then continue or stop.</p>}
          </div>
        </div>
      )}

      <ol className="space-y-2">
        {r.items.map((i) => (
          <li key={i.nasId} className="rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{i.name}</span>
              {i.canary && <StatusBadge status="canary" label="First (canary)" tone="primary" />}
              <StatusBadge status={i.status} label={ROLLOUT_ITEM_LABEL[i.status]} tone={ITEM_TONE[i.status]} />
              <span className="ml-auto font-mono text-xs text-muted-foreground">
                {i.fromVersion ?? "?"} → {i.toVersion}
                {i.firmwareTo ? ` · fw ${i.firmwareFrom} → ${i.firmwareTo}` : ""}
              </span>
            </div>
            {(i.step || i.error) && <p className={`mt-1 text-sm ${i.error ? "text-danger" : "text-muted-foreground"}`}>{i.error ?? i.step}</p>}
            {i.finishedAt && <p className="mt-1 text-xs text-muted-foreground">Finished {relativeTime(i.finishedAt)}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
