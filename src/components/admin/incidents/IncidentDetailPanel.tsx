import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BellRing, Hammer, HeartHandshake, Megaphone, Router as RouterIcon, Ticket, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { smsCostText } from "@/lib/messages-api";
import { errorMessage } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";
import { incidentsApi, NEXT_STATUS, SIGNAL_LABEL, type IncidentDetail, type IncidentEvent, type IncidentPatch, type IncidentStatus } from "@/lib/incidents-api";
import { IncidentStatusBadge, SeverityBadge } from "./badges";

const ACTION_LABEL: Record<IncidentStatus, string> = {
  suspected: "Back to checking",
  confirmed: "Confirm outage",
  mitigating: "Fix in progress",
  resolved: "Mark resolved",
};

const EVENT_LABEL: Record<string, string> = {
  detected: "Detected",
  confirmed: "Confirmed",
  status_changed: "Status changed",
  update: "Customer message updated",
  eta_set: "ETA set",
  scope_changed: "More routers affected",
  paged: "Technician paged",
  notified: "Customers told",
  tickets_linked: "Tickets joined",
  resolved: "Resolved",
  reopened: "Came back",
};

/** `datetime-local` wants local "YYYY-MM-DDTHH:mm". */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" });

function eventText(e: IncidentEvent): string | null {
  if (e.type === "status_changed" && e.data) return `${String(e.data.from)} → ${String(e.data.to)}`;
  if (e.type === "eta_set" && e.body && !Number.isNaN(Date.parse(e.body))) return `Fixed by ${formatDate(e.body, { dateStyle: "medium", timeStyle: "short" })}`;
  if (e.type === "notified" && e.data) return `${String(e.data.recipients)} customer(s)${e.data.resolved ? ", it's fixed" : ""}`;
  return e.body;
}

export function IncidentDetailPanel({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canAct = can("network.incidents");
  const q = useQuery({ queryKey: ["admin", "incident", id], queryFn: () => incidentsApi.detail(id), refetchInterval: 30_000 });
  const [notifyOpen, setNotifyOpen] = useState(false);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "incident", id] });
    void qc.invalidateQueries({ queryKey: ["admin", "incidents"] });
  };
  const update = useMutation({
    mutationFn: (patch: IncidentPatch) => incidentsApi.update(id, patch),
    onSuccess: (_, patch) => {
      refresh();
      toast.success(patch.status === "resolved" ? "Resolved. Customers who were told will hear it's fixed." : "Saved");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const page = useMutation({
    mutationFn: () => incidentsApi.page(id),
    onSuccess: (r) => {
      refresh();
      if (r.paged) toast.success(`Paged ${r.paged} technician(s)`);
      else toast.warning("Nobody to page: set an on-call technician for this site in Settings & on-call.");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  if (q.isError || !q.data) return <p className="text-sm text-danger">{errorMessage(q.error)}</p>;
  const i = q.data;
  const open = i.status !== "resolved";

  return (
    <article className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-xs">
      <Button variant="ghost" size="sm" className="-ml-2 lg:hidden" onClick={onBack}>
        <ArrowLeft className="mr-1 h-4 w-4" /> All outages
      </Button>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">{i.ref}</span>
          <IncidentStatusBadge status={i.status} />
          {i.customerImpact && <SeverityBadge severity={i.severity} />}
        </div>
        <h2 className="text-xl font-semibold leading-tight">{i.title}</h2>
        <p className="text-sm text-muted-foreground">
          {SIGNAL_LABEL[i.signal]}
          {i.siteName ? ` at ${i.siteName}` : ""} · started {time(i.startedAt)} ({relativeTime(i.startedAt)})
          {i.resolvedAt ? ` · resolved ${time(i.resolvedAt)}${i.resolvedBy === "system" ? " automatically" : ""}` : ""}
        </p>
      </header>

      <dl className="grid grid-cols-3 gap-3 text-sm">
        <Stat icon={Users} label="Customers affected" value={i.customerImpact ? String(i.affectedCount) : "None"} />
        <Stat icon={RouterIcon} label="Routers" value={String(i.routers.length)} />
        <Stat icon={Ticket} label="Tickets joined" value={String(i.linkedTickets)} />
      </dl>

      {canAct && open && (
        <div className="flex flex-wrap gap-2">
          {NEXT_STATUS[i.status].map((s) => (
            <Button key={s} variant={s === "resolved" ? "outline" : "default"} disabled={update.isPending} onClick={() => update.mutate({ status: s })}>
              {ACTION_LABEL[s]}
            </Button>
          ))}
          {i.customerImpact && i.status !== "suspected" && (
            <Button variant="outline" onClick={() => setNotifyOpen(true)}>
              <Megaphone className="mr-1 h-4 w-4" /> Tell affected customers
            </Button>
          )}
          <Button variant="outline" disabled={page.isPending} onClick={() => page.mutate()}>
            <BellRing className="mr-1 h-4 w-4" /> Page on-call
          </Button>
        </div>
      )}
      {(can("jobs.manage") || (!open && i.customerImpact && can("compensation.manage"))) && (
        <div className="flex flex-wrap gap-2 text-sm">
          {can("jobs.manage") && open && (
            <Button variant="ghost" size="sm" asChild>
              <Link to={`/admin/jobs?new=1&type=repair&incidentId=${i.id}`}>
                <Hammer className="mr-1 h-4 w-4" /> Send a technician
              </Link>
            </Button>
          )}
          {!open && i.customerImpact && can("compensation.manage") && (
            <Button variant="ghost" size="sm" asChild>
              <Link to={`/admin/compensation?new=1&incidentId=${i.id}`}>
                <HeartHandshake className="mr-1 h-4 w-4" /> Compensate affected customers
              </Link>
            </Button>
          )}
        </div>
      )}
      {i.status === "suspected" && (
        <p className="rounded-lg border border-warning bg-warning-soft px-3 py-2 text-sm">
          Customers don't see anything yet. It confirms itself if the problem lasts 4 minutes, or confirm it now if you know it's real.
        </p>
      )}

      {open && i.customerImpact && <CustomerMessageEditor incident={i} canAct={canAct} saving={update.isPending} onSave={(p) => update.mutate(p)} />}
      {!open && <ResolutionNotes incident={i} canAct={canAct} saving={update.isPending} onSave={(p) => update.mutate(p)} />}

      {i.routers.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold">Routers</h3>
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {i.routers.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span>{r.name}</span>
                <span className="text-xs text-muted-foreground">{r.lastHeartbeatAt ? `last heard ${relativeTime(r.lastHeartbeatAt)}` : "never heard from"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {i.customerImpact && i.affectedCount > 0 && <AffectedList id={i.id} />}

      <section>
        <h3 className="mb-2 text-sm font-semibold">Timeline</h3>
        <ol className="relative space-y-3 border-l border-border pl-4">
          {i.events.map((e) => (
            <li key={e.id} className="text-sm">
              <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full border-2 border-card bg-primary" aria-hidden />
              <p>
                <span className="font-medium">{EVENT_LABEL[e.type] ?? e.type}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {time(e.createdAt)} · {e.actorName ?? "Staff"}
                </span>
              </p>
              {eventText(e) && <p className="text-muted-foreground">{eventText(e)}</p>}
            </li>
          ))}
        </ol>
      </section>

      <NotifyDialog incident={i} open={notifyOpen} onOpenChange={setNotifyOpen} onSent={refresh} />
    </article>
  );
}

function Stat({ icon: Icon, label, value }: { icon: typeof Users; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface-sunken p-3">
      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
        <Icon className="h-3 w-3" aria-hidden /> {label}
      </dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function CustomerMessageEditor({ incident: i, canAct, saving, onSave }: { incident: IncidentDetail; canAct: boolean; saving: boolean; onSave: (p: IncidentPatch) => void }) {
  const [message, setMessage] = useState(i.publicMessage ?? "");
  const [eta, setEta] = useState(toLocalInput(i.eta));
  useEffect(() => {
    setMessage(i.publicMessage ?? "");
    setEta(toLocalInput(i.eta));
  }, [i.publicMessage, i.eta]);
  const dirty = message.trim() !== (i.publicMessage ?? "") || eta !== toLocalInput(i.eta);
  return (
    <section className="space-y-3 rounded-lg border border-border p-4">
      <div>
        <h3 className="text-sm font-semibold">What customers see</h3>
        <p className="text-xs text-muted-foreground">Shown in the app and on the Wi-Fi login page while the outage is confirmed. Leave blank to use the standard message.</p>
      </div>
      <Textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder={i.defaultPublicMessage}
        rows={3}
        maxLength={320}
        disabled={!canAct}
        aria-label="Message for customers"
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="inc-eta">Expected fix time</Label>
          <Input id="inc-eta" type="datetime-local" value={eta} onChange={(e) => setEta(e.target.value)} disabled={!canAct} className="w-56" />
        </div>
        {canAct && (
          <Button
            disabled={!dirty || saving}
            onClick={() => onSave({ publicMessage: message.trim() || null, eta: eta ? new Date(eta).toISOString() : null })}
          >
            Save
          </Button>
        )}
      </div>
    </section>
  );
}

function ResolutionNotes({ incident: i, canAct, saving, onSave }: { incident: IncidentDetail; canAct: boolean; saving: boolean; onSave: (p: IncidentPatch) => void }) {
  const [cause, setCause] = useState(i.rootCause ?? "");
  const [force, setForce] = useState(i.forceMajeure);
  useEffect(() => {
    setCause(i.rootCause ?? "");
    setForce(i.forceMajeure);
  }, [i.rootCause, i.forceMajeure]);
  return (
    <section className="space-y-3 rounded-lg border border-border p-4">
      <h3 className="text-sm font-semibold">What caused it</h3>
      <Textarea value={cause} onChange={(e) => setCause(e.target.value)} rows={3} maxLength={1000} disabled={!canAct} placeholder="e.g. Fibre cut by road works near the stage" aria-label="Root cause" />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={force} onCheckedChange={(v) => setForce(!!v)} disabled={!canAct} />
        Outside our control (power cut, vandalism, weather)
      </label>
      {canAct && (
        <Button disabled={saving || (cause.trim() === (i.rootCause ?? "") && force === i.forceMajeure)} onClick={() => onSave({ rootCause: cause.trim() || null, forceMajeure: force })}>
          Save notes
        </Button>
      )}
    </section>
  );
}

function AffectedList({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["admin", "incident", id, "affected"], queryFn: () => incidentsApi.affected(id) });
  const rows = q.data?.data ?? [];
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold">Affected customers{q.data && q.data.meta.total > rows.length ? ` (first ${rows.length} of ${q.data.meta.total})` : ""}</h3>
      <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border text-sm">
        {rows.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-2">
            <Link to={`/admin/customers/${c.id}`} className="font-medium hover:underline">
              {c.fullName}
            </Link>
            <span className="font-mono text-xs text-muted-foreground">{c.accountNumber}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NotifyDialog({ incident, open, onOpenChange, onSent }: { incident: IncidentDetail; open: boolean; onOpenChange: (o: boolean) => void; onSent: () => void }) {
  const [inApp, setInApp] = useState(true);
  const [sms, setSms] = useState(false);
  const est = useQuery({ queryKey: ["admin", "incident", incident.id, "estimate", incident.publicMessage, incident.eta], queryFn: () => incidentsApi.notifyEstimate(incident.id), enabled: open, staleTime: 0 });
  const people = est.data ? est.data.recipients + (sms ? est.data.smsOnly : 0) : 0;
  const nobody = !!est.data && est.data.recipients + est.data.smsOnly === 0;
  const send = useMutation({
    mutationFn: () => incidentsApi.notify(incident.id, { inApp, sms }),
    onSuccess: (r) => {
      onSent();
      onOpenChange(false);
      toast.success(r.sent ? `Told ${r.sent} customer(s)` : "Everyone affected already has this message");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tell affected customers</DialogTitle>
          <DialogDescription>Each customer gets one message about this outage. To send an update, save a new expected fix time first.</DialogDescription>
        </DialogHeader>
        {est.data ? (
          <div className="space-y-3 text-sm">
            {nobody ? (
              <p className="rounded-lg border border-border bg-surface-sunken p-3">Everyone affected already knows, so nothing would be sent. To tell them more, save a new expected fix time first.</p>
            ) : (
              <p>
                <span className="font-medium">{people.toLocaleString("en-KE")} customer{people === 1 ? "" : "s"}</span> will get {est.data.update ? "this update" : "this message"}.
                {est.data.alreadyTold > 0 && ` ${est.data.alreadyTold.toLocaleString("en-KE")} already had it.`}
                {est.data.smsOnly > 0 && !sms && ` ${est.data.smsOnly.toLocaleString("en-KE")} were told in the app only: tick SMS to reach them by phone too.`}
                {est.data.knowElsewhere > 0 && ` ${est.data.knowElsewhere.toLocaleString("en-KE")} already know from another outage.`}
              </p>
            )}
            <blockquote className="rounded-lg border-l-4 border-primary bg-surface-sunken p-3">{est.data.message}</blockquote>
            <label className="flex items-center gap-2">
              <Checkbox checked={inApp} onCheckedChange={(v) => setInApp(!!v)} /> In the app (free)
            </label>
            <label className="flex items-start gap-2">
              <Checkbox className="mt-0.5" checked={sms} onCheckedChange={(v) => setSms(!!v)} />
              <span>
                SMS: {smsCostText(est.data.recipients + est.data.smsOnly, est.data.segmentsPerMessage, est.data.costKes, est.data.balanceKes)}
                {sms && est.data.balanceWarning && <span className="block text-xs font-medium text-warning">{est.data.balanceWarning}</span>}
                <span className="block text-xs text-muted-foreground">Whoever is told by SMS also gets one SMS when it is fixed.</span>
              </span>
            </label>
          </div>
        ) : est.isError ? (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(est.error)}{" "}
            <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void est.refetch()}>Try again</Button>
          </p>
        ) : (
          <Skeleton className="h-28" />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => send.mutate()} disabled={send.isPending || (!inApp && !sms) || !est.data || people === 0}>
            {send.isPending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
