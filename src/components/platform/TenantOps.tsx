import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { FeatureList, LimitBars } from "@/components/admin/PlanLimits";
import { SUPPORT_LEVELS } from "@/components/shared/support-levels";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import {
  FEATURE_KEYS,
  FEATURE_LABELS,
  LIMIT_KEYS,
  LIMIT_LABELS,
  platformSupportApi,
  saasOpsApi,
  type EntitlementOverrides,
  type FeatureKey,
  type HealthLevel,
  type HealthReason,
  type LimitKey,
  type SupportLevel,
  type TenantUsage,
} from "@/lib/s10-api";
import { useAuth } from "@/stores/auth";

const at = (iso: string) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });
const HEALTH: Record<HealthLevel, { label: string; tone: "success" | "warning" | "danger" }> = {
  green: { label: "Healthy", tone: "success" },
  amber: { label: "Watch", tone: "warning" },
  red: { label: "Needs a call", tone: "danger" },
};
export const HealthBadge = ({ level }: { level: HealthLevel }) => <StatusBadge status="lead" label={HEALTH[level].label} tone={HEALTH[level].tone} />;
export const HealthReasons = ({ reasons }: { reasons: HealthReason[] }) => (
  <ul className="space-y-0.5 text-sm">
    {reasons.map((r) => (
      <li key={r.key} className={r.level === "red" ? "text-danger" : "text-muted-foreground"}>
        {r.message}
      </li>
    ))}
  </ul>
);

/** Health, limits, usage and support access for one ISP. */
export function TenantOps({ tenantId }: { tenantId: string }) {
  const q = useQuery({ queryKey: ["plat", "tenant-usage", tenantId], queryFn: () => saasOpsApi.tenantUsage(tenantId) });
  return (
    <div className="space-y-4">
      <SupportAccessPanel tenantId={tenantId} />
      {q.isLoading ? <Skeleton className="h-64 rounded-xl" /> : q.isError ? <p className="text-sm text-danger">{errorMessage(q.error)}</p> : <UsagePanels tenantId={tenantId} u={q.data!} />}
    </div>
  );
}

function UsagePanels({ tenantId, u }: { tenantId: string; u: TenantUsage }) {
  const [editing, setEditing] = useState(false);
  const days = [...u.days].reverse().slice(0, 14);
  return (
    <>
      {u.health && (
        <section className="space-y-2 rounded-xl border border-border/60 bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            Health <HealthBadge level={u.health.level} />
          </h2>
          {u.health.reasons.length ? <HealthReasons reasons={u.health.reasons} /> : <p className="text-sm text-muted-foreground">Nothing needs attention.</p>}
        </section>
      )}

      <section className="space-y-5 rounded-xl border border-border/60 bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Limits and features</h2>
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            {u.overrides ? "Change exceptions" : "Add an exception"}
          </Button>
        </div>
        {u.overrides && (
          <p className="text-sm text-warning">
            This ISP has exceptions to its plan.{u.overrides.note ? ` ${u.overrides.note}` : ""}
          </p>
        )}
        <LimitBars e={u.entitlements} />
        <FeatureList e={u.entitlements} />
      </section>

      <section className="space-y-3 rounded-xl border border-border/60 bg-card p-5">
        <h2 className="text-base font-semibold">Last 14 days</h2>
        {days.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing recorded yet. Usage is saved every hour.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead className="text-right">Active</TableHead>
                <TableHead className="text-right">Collected (KES)</TableHead>
                <TableHead className="text-right">SMS</TableHead>
                <TableHead className="text-right">WhatsApp</TableHead>
                <TableHead className="text-right">Routers online</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map((d) => (
                <TableRow key={d.day} className="num">
                  <TableCell>{formatDate(d.day)}</TableCell>
                  <TableCell className="text-right">{d.activeSubscribers.toLocaleString("en-KE")}</TableCell>
                  <TableCell className="text-right">{(d.collectionsKes + d.hotspotRevenueKes).toLocaleString("en-KE")}</TableCell>
                  <TableCell className="text-right">{d.smsSegments.toLocaleString("en-KE")}</TableCell>
                  <TableCell className="text-right">{d.whatsappMessages.toLocaleString("en-KE")}</TableCell>
                  <TableCell className="text-right">
                    {d.routersOnline} of {d.routers}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">{editing && <OverridesForm tenantId={tenantId} current={u.overrides} onDone={() => setEditing(false)} />}</DialogContent>
      </Dialog>
    </>
  );
}

type LimitChoice = "plan" | "none" | "set";
type FeatureChoice = "plan" | "on" | "off";

/** Builds the request body; null when nothing differs from the plan. */
export function buildOverrides(
  limits: Record<LimitKey, { mode: LimitChoice; value: string }>,
  features: Record<FeatureKey, FeatureChoice>,
  note: string,
): EntitlementOverrides | null {
  const l = Object.fromEntries(LIMIT_KEYS.filter((k) => limits[k].mode !== "plan").map((k) => [k, limits[k].mode === "none" ? null : Number(limits[k].value)]));
  const f = Object.fromEntries(FEATURE_KEYS.filter((k) => features[k] !== "plan").map((k) => [k, features[k] === "on"]));
  const hasL = Object.keys(l).length > 0;
  const hasF = Object.keys(f).length > 0;
  if (!hasL && !hasF) return null;
  return { ...(hasL ? { limits: l } : {}), ...(hasF ? { features: f } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
}

function OverridesForm({ tenantId, current, onDone }: { tenantId: string; current: EntitlementOverrides | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [limits, setLimits] = useState(
    () =>
      Object.fromEntries(
        LIMIT_KEYS.map((k) => {
          const v = current?.limits?.[k];
          return [k, { mode: v === undefined ? "plan" : v === null ? "none" : "set", value: v == null ? "" : String(v) }];
        }),
      ) as Record<LimitKey, { mode: LimitChoice; value: string }>,
  );
  const [features, setFeatures] = useState(
    () => Object.fromEntries(FEATURE_KEYS.map((k) => [k, current?.features?.[k] === undefined ? "plan" : current.features[k] ? "on" : "off"])) as Record<FeatureKey, FeatureChoice>,
  );
  const [note, setNote] = useState(current?.note ?? "");
  const valid = LIMIT_KEYS.every((k) => limits[k].mode !== "set" || /^\d{1,8}$/.test(limits[k].value));
  const save = useMutation({
    mutationFn: () => saasOpsApi.setOverrides(tenantId, buildOverrides(limits, features, note)),
    onSuccess: () => {
      toast.success("Saved");
      void qc.invalidateQueries({ queryKey: ["plat", "tenant-usage", tenantId] });
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>Exceptions for this ISP</DialogTitle>
        <DialogDescription>Anything left on “Follow plan” changes when the plan changes.</DialogDescription>
      </DialogHeader>
      <div className="space-y-5">
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Limits</legend>
          {LIMIT_KEYS.map((k) => (
            <div key={k} className="grid grid-cols-[1fr_9rem_6rem] items-center gap-2">
              <Label htmlFor={`lim-${k}`} className="font-normal">
                {LIMIT_LABELS[k]}
              </Label>
              <Select value={limits[k].mode} onValueChange={(v) => setLimits((s) => ({ ...s, [k]: { ...s[k], mode: v as LimitChoice } }))}>
                <SelectTrigger id={`lim-${k}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="plan">Follow plan</SelectItem>
                  <SelectItem value="none">No limit</SelectItem>
                  <SelectItem value="set">Set to…</SelectItem>
                </SelectContent>
              </Select>
              {limits[k].mode === "set" ? (
                <Input inputMode="numeric" aria-label={`${LIMIT_LABELS[k]} limit`} value={limits[k].value} onChange={(e) => setLimits((s) => ({ ...s, [k]: { ...s[k], value: e.target.value.trim() } }))} />
              ) : (
                <span />
              )}
            </div>
          ))}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Features</legend>
          {FEATURE_KEYS.map((k) => (
            <div key={k} className="grid grid-cols-[1fr_9rem] items-center gap-2">
              <Label htmlFor={`feat-${k}`} className="font-normal">
                {FEATURE_LABELS[k]}
              </Label>
              <Select value={features[k]} onValueChange={(v) => setFeatures((s) => ({ ...s, [k]: v as FeatureChoice }))}>
                <SelectTrigger id={`feat-${k}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="plan">Follow plan</SelectItem>
                  <SelectItem value="on">Include</SelectItem>
                  <SelectItem value="off">Leave out</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ))}
        </fieldset>
        <div className="space-y-1.5">
          <Label htmlFor="ov-note">Why (only NetPort sees this)</Label>
          <Input id="ov-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
      </DialogFooter>
    </>
  );
}

// ---------------------------------------------------------------- support access

const SUPPORT_STATUS = { requested: "Waiting for the ISP", active: "On now", ended: "Ended", declined: "Declined" } as const;

function SupportAccessPanel({ tenantId }: { tenantId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["plat", "support", tenantId];
  const q = useQuery({ queryKey: key, queryFn: () => platformSupportApi.list(tenantId), refetchInterval: 30_000 });
  const [asking, setAsking] = useState<null | "ask" | "incident">(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const open = useMutation({
    mutationFn: platformSupportApi.openSession,
    onSuccess: (session) => {
      // Nothing cached as the platform owner may show up in the ISP's console, or the other way round.
      qc.clear();
      useAuth.getState().login(session);
      navigate("/admin");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const end = useMutation({ mutationFn: platformSupportApi.end, onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });

  const rows = q.data ?? [];
  const active = rows.find((g) => g.status === "active");
  const waiting = rows.find((g) => g.status === "requested");
  const past = rows.filter((g) => g.status === "ended" || g.status === "declined").slice(0, 5);
  return (
    <section className="space-y-3 rounded-xl border border-border/60 bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Support access</h2>
        {active ? (
          <div className="flex gap-2">
            <Button size="sm" disabled={open.isPending} onClick={() => open.mutate(active.id)}>
              Open their console
            </Button>
            <Button size="sm" variant="outline" disabled={end.isPending} onClick={() => end.mutate(active.id)}>
              End access
            </Button>
          </div>
        ) : (
          <div className="flex gap-2">
            {!waiting && (
              <Button size="sm" variant="outline" onClick={() => setAsking("ask")}>
                Ask for access
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setAsking("incident")}>
              Outage: open now
            </Button>
          </div>
        )}
      </div>
      {q.isError && <p className="text-sm text-danger">{errorMessage(q.error)}</p>}
      <p className="text-sm text-muted-foreground">
        {active
          ? `On until ${at(active.expiresAt!)} (${SUPPORT_LEVELS[active.level].short}). Everything you open is in the ISP's audit log.`
          : waiting
            ? `Asked on ${at(waiting.createdAt)}. The owner can allow it under Sign-in & security.`
            : "Their owner must allow it first."}
      </p>
      {past.length > 0 && (
        <ul className="divide-y text-sm">
          {past.map((g) => (
            <li key={g.id} className="flex flex-wrap justify-between gap-x-4 py-1.5">
              <span>
                {at(g.startsAt ?? g.createdAt)}
                {g.reason ? ` · ${g.reason}` : ""}
              </span>
              <span className="text-muted-foreground">{SUPPORT_STATUS[g.status]}</span>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent>
          {asking && (
            <AskForm
              tenantId={tenantId}
              incident={asking === "incident"}
              onDone={() => {
                setAsking(null);
                refresh();
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function AskForm({ tenantId, incident, onDone }: { tenantId: string; incident: boolean; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [level, setLevel] = useState<SupportLevel>("view");
  const send = useMutation({
    mutationFn: () => (incident ? platformSupportApi.incident : platformSupportApi.request)({ tenantId, reason: reason.trim(), level }),
    onSuccess: () => {
      toast.success(incident ? "Access is on. The ISP has been told." : "Request sent to the ISP's owner");
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{incident ? "Open access during an outage" : "Ask for access"}</DialogTitle>
        <DialogDescription>
          {incident ? "Only when their service is down and you can't reach them. The owner gets an email straight away and can end it." : "The owner gets an email with your reason."}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="ask-reason">What do you need to look at?</Label>
          <Textarea id="ask-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ask-level">Access</Label>
          <Select value={level} onValueChange={(v) => setLevel(v as SupportLevel)}>
            <SelectTrigger id="ask-level">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(SUPPORT_LEVELS) as SupportLevel[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {SUPPORT_LEVELS[k].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <DialogFooter>
        <Button disabled={reason.trim().length < 10 || send.isPending} onClick={() => send.mutate()}>
          {incident ? "Open access" : "Send request"}
        </Button>
      </DialogFooter>
    </>
  );
}
