import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Camera, CheckCircle2, ClipboardList, Hammer, MapPin, Navigation, Phone, Plus, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { TechnicianSelect, VisitWindowFields } from "@/components/admin/jobs/VisitFields";
import { VisitCalendar } from "@/components/admin/jobs/VisitCalendar";
import { AskedTimeBox, MissedVisitDialog, MoveVisitDialog } from "@/components/admin/jobs/VisitDialogs";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage, isApiError } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { infraApi } from "@/lib/infra-api";
import {
  JOB_STATUS_LABEL,
  JOB_TYPE_LABEL,
  describeJobEvent,
  jobsApi,
  type GeoInput,
  type JobDetail,
  type JobInput,
  type JobPriority,
  type JobStatus,
  type JobType,
} from "@/lib/operations-api";
import { cn } from "@/lib/utils";
import { fromLocalInput, windowText } from "@/lib/visit-times";

const STATUS_TONE: Record<JobStatus, StatusTone> = { open: "neutral", scheduled: "info", en_route: "primary", on_site: "warning", done: "success", cancelled: "neutral" };
const PRIORITY_TONE: Record<JobPriority, StatusTone> = { normal: "neutral", high: "warning", urgent: "danger" };
type Filter = "calendar" | "mine" | "open" | "unassigned" | "done";

/** Where the phone is, if it will say within 10 s. Never blocks the action. */
function locate(): Promise<GeoInput | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) =>
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    ),
  );
}

/**
 * Field jobs (MASTER_PLAN §8.3): installs, repairs and outage tasks. Planners assign and schedule;
 * technicians work them from their phone: on the way (the customer gets an SMS), arrived (location),
 * checklist, materials, photos, and the customer's sign-off code.
 */
export default function AdminJobsPage() {
  const { id } = useParams<{ id?: string }>();
  return id ? <JobView id={id} /> : <JobList />;
}

function JobList() {
  const { can } = useAdminPermissions();
  const seesAll = can("jobs.view") || can("jobs.manage");
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>(seesAll ? "open" : "mine");
  const [creating, setCreating] = useState(params.get("new") === "1");
  const list = useQuery({
    queryKey: ["admin", "jobs", filter],
    queryFn: () =>
      jobsApi.list(
        filter === "mine" ? { mine: true } : filter === "unassigned" ? { unassigned: true } : filter === "done" ? { status: "done" } : { status: "open" },
      ),
    enabled: filter !== "calendar",
    refetchInterval: 30_000,
  });
  const rows = list.data?.data ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Field jobs</h1>
          <p className="text-sm text-muted-foreground">Installs, repairs and outage tasks. Customers get an SMS when the technician is on the way.</p>
        </div>
        {can("jobs.manage") && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="mr-1 h-4 w-4" /> New job
          </Button>
        )}
      </header>
      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="calendar">Calendar</TabsTrigger>
          <TabsTrigger value="mine">Mine</TabsTrigger>
          {seesAll && <TabsTrigger value="open">All open</TabsTrigger>}
          {seesAll && <TabsTrigger value="unassigned">Unassigned</TabsTrigger>}
          {seesAll && <TabsTrigger value="done">Done</TabsTrigger>}
        </TabsList>
      </Tabs>
      {filter === "calendar" ? (
        <VisitCalendar />
      ) : list.isLoading ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : list.isError ? (
        <p className="text-sm text-danger">{errorMessage(list.error)}</p>
      ) : rows.length === 0 ? (
        <EmptyState icon={ClipboardList} title={filter === "mine" ? "Nothing assigned to you" : "No jobs here"} description={filter === "mine" ? "New jobs show up here and by SMS." : undefined} />
      ) : (
        <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((j) => (
            <li key={j.id}>
              <Link to={`/admin/jobs/${j.id}`} className="block h-full rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">{j.ref}</span>
                  <StatusBadge status={j.status} label={JOB_STATUS_LABEL[j.status]} tone={STATUS_TONE[j.status]} />
                  {j.priority !== "normal" && <StatusBadge status={j.priority} label={j.priority === "urgent" ? "Urgent" : "High"} tone={PRIORITY_TONE[j.priority]} />}
                  {j.overdue && <StatusBadge status="overdue" label="Overdue" tone="danger" />}
                  {j.missedCount > 0 && <StatusBadge status="missed" label={j.missedCount > 1 ? `Missed ${j.missedCount}x` : "Missed"} tone="warning" />}
                  {j.askedWaiting && <StatusBadge status="asked" label="Asked for another time" tone="warning" />}
                </div>
                <p className="mt-2 font-medium">{j.title}</p>
                <p className="text-sm text-muted-foreground">{[JOB_TYPE_LABEL[j.type], j.customerName, j.siteName].filter(Boolean).join(" · ")}</p>
                {j.address && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    <MapPin className="h-3 w-3" aria-hidden /> {j.address}
                  </p>
                )}
                <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span>{j.assigneeName ?? "Unassigned"}</span>
                  <span>
                    {j.scheduledStart ? windowText(j.scheduledStart, null) : j.dueAt ? `Due ${relativeTime(j.dueAt)}` : ""}
                    {j.checklistTotal ? ` · ${j.checklistDone}/${j.checklistTotal}` : ""}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {can("jobs.manage") && (
        <NewJobDialog
          open={creating}
          onOpenChange={setCreating}
          preset={{
            customerId: params.get("customerId") ?? undefined,
            ticketId: params.get("ticketId") ?? undefined,
            incidentId: params.get("incidentId") ?? undefined,
            type: (params.get("type") as JobType | null) ?? undefined,
          }}
        />
      )}
    </div>
  );
}

export function NewJobDialog({ open, onOpenChange, preset }: { open: boolean; onOpenChange: (o: boolean) => void; preset: Partial<JobInput> }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [type, setType] = useState<JobType>(preset.type ?? (preset.ticketId ? "repair" : "install"));
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<JobPriority>("normal");
  const [assignee, setAssignee] = useState("none");
  const [address, setAddress] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () =>
      jobsApi.create({
        type,
        title: title.trim() || undefined,
        priority,
        assigneeId: assignee === "none" ? null : assignee,
        address: address.trim() || null,
        description: description.trim() || null,
        scheduledStart: fromLocalInput(start),
        scheduledEnd: fromLocalInput(end),
        customerId: preset.customerId ?? null,
        ticketId: preset.ticketId ?? null,
        incidentId: preset.incidentId ?? null,
      }),
    onSuccess: (j) => {
      void qc.invalidateQueries({ queryKey: ["admin", "jobs"] });
      toast.success(`${j.ref} created${j.assignee ? `; ${j.assignee.fullName} has been told` : ""}`);
      onOpenChange(false);
      navigate(`/admin/jobs/${j.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New field job</DialogTitle>
          <DialogDescription>
            {preset.customerId || preset.ticketId ? "The customer, address and router are filled in from the " + (preset.ticketId ? "ticket." : "customer.") : "Leave the title empty to use a standard one."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="job-type">Type</Label>
              <Select value={type} onValueChange={(v) => setType(v as JobType)}>
                <SelectTrigger id="job-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(JOB_TYPE_LABEL) as JobType[]).filter((t) => t !== "incident").map((t) => (
                    <SelectItem key={t} value={t}>{JOB_TYPE_LABEL[t]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-priority">Priority</Label>
              <Select value={priority} onValueChange={(v) => setPriority(v as JobPriority)}>
                <SelectTrigger id="job-priority"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="normal">Normal (3 days)</SelectItem>
                  <SelectItem value="high">High (24 hours)</SelectItem>
                  <SelectItem value="urgent">Urgent (4 hours)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-title">Title</Label>
            <Input id="job-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder={JOB_TYPE_LABEL[type]} />
          </div>
          <TechnicianSelect id="job-assignee" value={assignee} onChange={setAssignee} />
          <VisitWindowFields idPrefix="job" start={start} end={end} onStart={setStart} onEnd={setEnd} />
          <div className="space-y-1.5">
            <Label htmlFor="job-address">Address or directions</Label>
            <Input id="job-address" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} placeholder="From the customer if left empty" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-desc">Notes for the technician</Label>
            <Textarea id="job-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending || (!!start && !!end && end <= start)}>
            Create job
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** No pin for the home yet: ask the customer to share it from their app (they get an SMS with a link). */
function AskHomeButton({ customerId, requestedAt }: { customerId: string; requestedAt: string | null }) {
  const qc = useQueryClient();
  const ask = useMutation({
    mutationFn: () => infraApi.requestCustomerLocation(customerId),
    onSuccess: () => {
      toast.success("Asked. Directions appear here once they share it.");
      void qc.invalidateQueries({ queryKey: ["admin", "job"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (requestedAt) return <p className="mt-2 text-xs text-warning">Asked the customer for their location {relativeTime(requestedAt)}; waiting for them.</p>;
  return (
    <Button size="sm" variant="outline" className="mt-2" onClick={() => ask.mutate()} disabled={ask.isPending}>
      Ask the customer to share their location
    </Button>
  );
}

function JobView({ id }: { id: string }) {
  const qc = useQueryClient();
  const { can, session } = useAdminPermissions();
  const job = useQuery({ queryKey: ["admin", "job", id], queryFn: () => jobsApi.get(id), refetchInterval: 30_000 });
  const [finishing, setFinishing] = useState(false);
  const [dialog, setDialog] = useState<"move" | "missed" | null>(null);
  const set = (j: JobDetail) => {
    qc.setQueryData(["admin", "job", id], j);
    void qc.invalidateQueries({ queryKey: ["admin", "jobs"] });
  };
  const onError = (e: unknown) => toast.error(errorMessage(e));
  const move = useMutation({
    mutationFn: async (status: "en_route" | "on_site" | "cancelled") => jobsApi.move(id, status, status === "on_site" ? await locate() : null),
    onSuccess: (j) => {
      set(j);
      if (j.status === "en_route" && j.customer) toast.success(`${j.customer.fullName} has been told you're on the way`);
    },
    onError,
  });
  const tick = useMutation({ mutationFn: ({ itemId, done }: { itemId: string; done: boolean }) => jobsApi.checklist(id, itemId, done), onSuccess: set, onError });
  const note = useMutation({ mutationFn: (body: string) => jobsApi.note(id, body), onSuccess: set, onError });

  if (job.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  if (job.isError) return <p className="text-sm text-danger">{errorMessage(job.error)}</p>;
  const j = job.data!;
  const mine = j.assignee?.id === session?.user?.id;
  const canWork = (mine && can("jobs.work")) || can("jobs.manage");
  const open = j.status !== "done" && j.status !== "cancelled";
  const planned = j.status === "open" || j.status === "scheduled";
  const visit = { ...j, assigneeId: j.assignee?.id ?? null, assigneeName: j.assignee?.fullName ?? null };
  const mayBeMissed = planned && !!j.scheduledStart && new Date(j.scheduledStart).getTime() < Date.now();

  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-24">
      <Link to="/admin/jobs" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Jobs
      </Link>
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">{j.ref}</span>
          <StatusBadge status={j.status} label={JOB_STATUS_LABEL[j.status]} tone={STATUS_TONE[j.status]} size="md" />
          {j.priority !== "normal" && <StatusBadge status={j.priority} label={j.priority === "urgent" ? "Urgent" : "High"} tone={PRIORITY_TONE[j.priority]} />}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{j.title}</h1>
        <p className="text-sm text-muted-foreground">
          {j.typeLabel}
          {j.assignee ? ` · ${j.assignee.fullName}` : " · Unassigned"}
          {j.scheduledStart ? ` · ${windowText(j.scheduledStart, j.scheduledEnd)}` : j.dueAt ? ` · due ${relativeTime(j.dueAt)}` : ""}
        </p>
        {planned && (can("jobs.manage") || (canWork && mayBeMissed)) && (
          <div className="flex flex-wrap gap-2 pt-1">
            {can("jobs.manage") && <Button size="sm" variant="outline" onClick={() => setDialog("move")}>{j.scheduledStart ? "Move or give to someone else" : "Choose a time and technician"}</Button>}
            {canWork && mayBeMissed && <Button size="sm" variant="outline" onClick={() => setDialog("missed")}>The visit was missed</Button>}
          </div>
        )}
      </header>

      {open && j.customerBack && (
        <p role="alert" className="rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm">This customer is active again. Check before you take the equipment away.</p>
      )}
      {open && j.clashes.length > 0 && (
        <div role="alert" className="rounded-xl border border-danger/40 bg-danger-soft p-4 text-sm">
          <p className="font-medium">{j.assignee?.fullName ?? "The technician"} has another visit at this time</p>
          <ul>
            {j.clashes.map((c) => (
              <li key={c.id}><Link to={`/admin/jobs/${c.id}`} className="underline">{c.ref} {c.title}</Link>, {c.when}</li>
            ))}
          </ul>
        </div>
      )}
      {planned && j.asked?.status === "waiting" && (
        <section aria-label="Another time" className="rounded-xl border border-warning/40 bg-card p-4"><AskedTimeBox visit={visit} canAnswer={can("jobs.manage")} /></section>
      )}
      {open && j.missedCount > 0 && (
        <p className="text-sm text-warning">Missed {j.missedCount === 1 ? "once" : `${j.missedCount} times`}{j.missedReason ? `. Last reason: ${j.missedReason}` : ""}</p>
      )}

      <section className="grid gap-3 sm:grid-cols-2" aria-label="Where and who">
        {j.customer && (
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Customer</p>
            <Link to={`/admin/customers/${j.customer.id}`} className="font-medium hover:underline">{j.customer.fullName}</Link>
            <p className="text-xs text-muted-foreground">{j.customer.accountNumber}</p>
            <a href={`tel:${j.customer.phone}`} className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary">
              <Phone className="h-4 w-4" aria-hidden /> {j.customer.phone}
            </a>
          </div>
        )}
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Location</p>
          <p className="font-medium">{j.address ?? j.site?.name ?? "—"}</p>
          {(j.router || j.site) && <p className="text-xs text-muted-foreground">{[j.site?.name, j.router?.name].filter(Boolean).join(" · ")}</p>}
          {j.home ? (
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${j.home.latitude},${j.home.longitude}`}
              target="_blank"
              rel="noreferrer noopener"
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary"
            >
              <Navigation className="h-4 w-4" aria-hidden /> Directions to the home{j.home.accuracyM != null ? ` (within ${j.home.accuracyM} m)` : ""}
            </a>
          ) : (
            j.customer &&
            j.homeVisible && <AskHomeButton customerId={j.customer.id} requestedAt={j.homeRequestedAt ?? null} />
          )}
          {!j.home && j.address && (
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.address)}`}
              target="_blank"
              rel="noreferrer noopener"
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary"
            >
              <Navigation className="h-4 w-4" aria-hidden /> Directions
            </a>
          )}
        </div>
      </section>

      {(j.incident || j.ticket) && (
        <p className="text-sm">
          {j.incident && (
            <Link to={`/admin/incidents/${j.incident.id}`} className="mr-4 underline">Outage {j.incident.ref} ({j.incident.status})</Link>
          )}
          {j.ticket && <Link to={`/admin/tickets?id=${j.ticket.id}`} className="underline">Ticket: {j.ticket.subject}</Link>}
        </p>
      )}
      {j.description && <p className="whitespace-pre-wrap rounded-xl bg-muted p-4 text-sm">{j.description}</p>}

      {j.checklist.length > 0 && (
        <section className="space-y-2" aria-label="Checklist">
          <h2 className="text-sm font-semibold">Checklist ({j.checklist.filter((c) => c.done).length}/{j.checklist.length})</h2>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {j.checklist.map((c) => (
              <li key={c.id}>
                <label className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-2">
                  <Checkbox checked={c.done} disabled={!canWork || !open || tick.isPending} onCheckedChange={(v) => tick.mutate({ itemId: c.id, done: v === true })} />
                  <span className={cn("text-sm", c.done && "text-muted-foreground line-through")}>{c.label}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      <MaterialsSection job={j} editable={canWork && open} onSaved={set} />
      <PhotosSection job={j} editable={canWork && open} onSaved={set} />

      {j.status === "done" && (
        <div className="flex gap-3 rounded-xl border border-success/40 bg-success-soft p-4 text-sm" role="status">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
          <div>
            <p className="font-medium">Done {j.completedAt ? relativeTime(j.completedAt) : ""}</p>
            <p className="text-muted-foreground">
              {j.confirmedVia === "code" ? "The customer confirmed with their code." : j.confirmedVia === "app" ? "The customer confirmed in the app." : j.needsSignOff ? "Closed without the customer's confirmation." : "No customer sign-off needed."}
            </p>
            {j.completionNotes && <p className="mt-1 whitespace-pre-wrap">{j.completionNotes}</p>}
          </div>
        </div>
      )}

      <section className="space-y-2" aria-label="Activity">
        <h2 className="text-sm font-semibold">Activity</h2>
        {canWork && <NoteBox onSubmit={(b) => note.mutate(b)} busy={note.isPending} />}
        <ol className="space-y-2 text-sm">
          {j.events.map((e) => (
            <li key={e.id} className="flex gap-3">
              <span className="w-24 shrink-0 text-xs text-muted-foreground">{relativeTime(e.at)}</span>
              <span>
                <span className="font-medium">{e.actorName ?? "Someone"}</span> {describeJobEvent(e)}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {canWork && open && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 p-3 backdrop-blur md:static md:border-0 md:bg-transparent md:p-0">
          <div className="mx-auto flex max-w-3xl flex-wrap gap-2">
            {(j.status === "open" || j.status === "scheduled") && (
              <Button className="flex-1" onClick={() => move.mutate("en_route")} disabled={move.isPending}>
                <Navigation className="mr-1 h-4 w-4" /> On my way
              </Button>
            )}
            {(j.status === "en_route" || j.status === "open" || j.status === "scheduled") && (
              <Button className="flex-1" variant={j.status === "en_route" ? "default" : "outline"} onClick={() => move.mutate("on_site")} disabled={move.isPending}>
                <MapPin className="mr-1 h-4 w-4" /> I've arrived
              </Button>
            )}
            {j.status === "on_site" && (
              <Button className="flex-1" onClick={() => setFinishing(true)}>
                <CheckCircle2 className="mr-1 h-4 w-4" /> Finish job
              </Button>
            )}
            {can("jobs.manage") && (
              <Button variant="ghost" onClick={() => move.mutate("cancelled")} disabled={move.isPending}>
                Cancel job
              </Button>
            )}
          </div>
        </div>
      )}
      {dialog === "move" && <MoveVisitDialog visit={visit} onClose={() => setDialog(null)} />}
      {dialog === "missed" && <MissedVisitDialog visit={visit} canRebook={can("jobs.manage")} onClose={() => setDialog(null)} />}
      <FinishDialog job={j} open={finishing} onOpenChange={setFinishing} onDone={set} canSkip={can("jobs.manage")} />
    </div>
  );
}

function NoteBox({ onSubmit, busy }: { onSubmit: (body: string) => void; busy: boolean }) {
  const [body, setBody] = useState("");
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!body.trim()) return;
        onSubmit(body.trim());
        setBody("");
      }}
    >
      <Input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a note" maxLength={1000} aria-label="Add a note" />
      <Button type="submit" variant="outline" disabled={busy || !body.trim()}>
        <Send className="h-4 w-4" aria-hidden />
        <span className="sr-only">Add note</span>
      </Button>
    </form>
  );
}

function MaterialsSection({ job, editable, onSaved }: { job: JobDetail; editable: boolean; onSaved: (j: JobDetail) => void }) {
  const [rows, setRows] = useState(job.materials);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setRows(job.materials);
  }, [job.materials, dirty]);
  const save = useMutation({
    mutationFn: () => jobsApi.materials(job.id, rows.filter((r) => r.item.trim() && r.qty > 0)),
    onSuccess: (j) => {
      setDirty(false);
      onSaved(j);
      toast.success("Materials saved");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!editable && rows.length === 0) return null;
  const update = (i: number, patch: Partial<(typeof rows)[number]>) => {
    setDirty(true);
    setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  };
  return (
    <section className="space-y-2" aria-label="Materials used">
      <h2 className="text-sm font-semibold">Materials used</h2>
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2">
          <Input value={r.item} onChange={(e) => update(i, { item: e.target.value })} disabled={!editable} placeholder="e.g. Cat6 cable" aria-label="Item" maxLength={80} />
          <Input type="number" inputMode="decimal" className="w-20" value={r.qty} onChange={(e) => update(i, { qty: Number(e.target.value) })} disabled={!editable} aria-label="Quantity" min={0} />
          <Input className="w-20" value={r.unit ?? ""} onChange={(e) => update(i, { unit: e.target.value || null })} disabled={!editable} placeholder="m" aria-label="Unit" maxLength={16} />
          {editable && (
            <Button variant="ghost" size="icon" onClick={() => (setDirty(true), setRows(rows.filter((_, k) => k !== i)))} aria-label={`Remove ${r.item || "item"}`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      ))}
      {editable && (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => (setDirty(true), setRows([...rows, { item: "", qty: 1, unit: null }]))}>
            <Plus className="mr-1 h-4 w-4" /> Add
          </Button>
          {dirty && (
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
              Save materials
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function JobPhoto({ jobId, index, caption }: { jobId: string; index: number; caption: string | null }) {
  const q = useQuery({ queryKey: ["admin", "job-photo", jobId, index], queryFn: () => jobsApi.photo(jobId, index), staleTime: Infinity });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const u = URL.createObjectURL(q.data);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [q.data]);
  return (
    <figure className="overflow-hidden rounded-lg border border-border">
      {url ? <img src={url} alt={caption ?? `Job photo ${index + 1}`} className="aspect-square w-full object-cover" /> : <Skeleton className="aspect-square w-full" />}
      {caption && <figcaption className="truncate px-2 py-1 text-xs text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}

function PhotosSection({ job, editable, onSaved }: { job: JobDetail; editable: boolean; onSaved: (j: JobDetail) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => jobsApi.addPhoto(job.id, file),
    onSuccess: onSaved,
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!editable && job.photos.length === 0) return null;
  return (
    <section className="space-y-2" aria-label="Photos">
      <h2 className="text-sm font-semibold">Photos ({job.photos.length}/12)</h2>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {job.photos.map((p) => (
          <JobPhoto key={p.index} jobId={job.id} index={p.index} caption={p.caption} />
        ))}
        {editable && job.photos.length < 12 && (
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={upload.isPending}
            className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-sm text-muted-foreground hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Camera className="h-5 w-5" aria-hidden />
            {upload.isPending ? "Uploading…" : "Add photo"}
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) upload.mutate(f);
          e.target.value = "";
        }}
      />
    </section>
  );
}

function FinishDialog({ job, open, onOpenChange, onDone, canSkip }: { job: JobDetail; open: boolean; onOpenChange: (o: boolean) => void; onDone: (j: JobDetail) => void; canSkip: boolean }) {
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState("");
  const [skip, setSkip] = useState(false);
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => jobsApi.sendCode(job.id),
    onSuccess: (r) => toast.success(`Code sent by SMS. It works for ${r.expiresInMinutes} minutes.`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const done = useMutation({
    mutationFn: () => jobsApi.complete(job.id, { code: !skip && code ? code : undefined, notes: notes.trim() || null, skipSignOffReason: skip ? reason.trim() : null }),
    onSuccess: (j) => {
      onDone(j);
      onOpenChange(false);
      toast.success(`${j.ref} done`);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      if (isApiError(e) && e.code === "JOB_CODE_LOCKED") setCode("");
    },
  });
  const confirmedInApp = !!job.customerConfirmedAt;
  const needCode = job.needsSignOff && !confirmedInApp && !skip;
  const ready = needCode ? /^\d{6}$/.test(code) : !skip || reason.trim().length >= 5;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Hammer className="h-4 w-4" aria-hidden /> Finish {job.ref}</DialogTitle>
          <DialogDescription>
            {confirmedInApp
              ? "The customer already confirmed in their app."
              : job.needsSignOff
                ? "Send the customer a code by SMS and type it here, or they can tap Confirm in their app."
                : "No customer sign-off needed for this job."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {job.needsSignOff && !confirmedInApp && !skip && (
            <div className="space-y-2">
              <Button variant="outline" className="w-full" onClick={() => send.mutate()} disabled={send.isPending}>
                <Send className="mr-1 h-4 w-4" /> {job.codeSentAt ? "Send a new code" : "Send code to the customer"}
              </Button>
              <Label htmlFor="job-code">Code from the customer</Label>
              <Input id="job-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="text-center font-mono text-lg tracking-[0.4em]" />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="job-notes">What was done</Label>
            <Textarea id="job-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
          </div>
          {job.type === "install" && job.customer && (
            <p className="rounded-lg bg-info-soft p-3 text-sm">
              {skip
                ? "If this came from New requests and is paid after installation, the customer gets an SMS with a link to pay. No payment prompt goes to their phone when you close without them."
                : "If this came from New requests and is paid after installation, the payment prompt goes to the customer's phone when you finish. They approve it there."}
            </p>
          )}
          {canSkip && job.needsSignOff && !confirmedInApp && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={skip} onCheckedChange={(v) => setSkip(v === true)} /> Close without the customer (manager)
              </label>
              {skip && <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why (recorded)" maxLength={300} aria-label="Reason" />}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button onClick={() => done.mutate()} disabled={!ready || done.isPending}>Finish job</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
