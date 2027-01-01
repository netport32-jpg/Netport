import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { urlEnum } from "@/lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { StatCard } from "@/components/admin/StatCard";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { infraApi } from "@/lib/infra-api";
import { opsApi, type StaffMember, type TicketCategoryDto, type TicketTemplateField } from "@/lib/ops-api";
import { api, errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { cn } from "@/lib/utils";
import {
  AlertTriangle, CheckCircle2, Clock, LifeBuoy, Layers, Filter, Lock, MapPin, Plus, MessageSquare,
} from "lucide-react";
import type { Customer, Ticket, TicketPriority, TicketStatus } from "@/lib/types";

const PRIORITY: Record<TicketPriority, string> = {
  urgent: "bg-destructive/10 text-destructive ring-destructive/30",
  high: "bg-warning/15 text-warning ring-warning/40",
  normal: "bg-info/10 text-info ring-info/30",
  low: "bg-muted text-muted-foreground ring-border",
};

const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function AdminSmartTicketsPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const canRespond = can("tickets.respond");
  const canResolve = can("tickets.resolve");
  const canViewStaff = can("staff.view");

  const [params] = useSearchParams();
  const [status, setStatus] = useState<TicketStatus | "all">(urlEnum(params.get("status"), "all"));
  const [category, setCategory] = useState<string>("all");
  const [waitingOnly, setWaitingOnly] = useState(params.get("waiting") === "1");
  const [area, setArea] = useState("");
  const debouncedArea = useDebounced(area.trim());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkCategory, setBulkCategory] = useState<string>("");
  const [bulkArea, setBulkArea] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);

  const { data: categories = [] } = useQuery({ queryKey: ["tickets", "categories"], queryFn: () => opsApi.ticketCategories() });
  const { data: staff = [] } = useQuery({
    queryKey: ["tickets", "staff"],
    queryFn: () => opsApi.listStaff(),
    enabled: canRespond && canViewStaff,
    retry: false,
  });
  const activeStaff = useMemo(() => staff.filter((s) => s.status === "active"), [staff]);

  useEffect(() => {
    if (!bulkCategory && categories.length) {
      setBulkCategory((categories.find((c) => c.slug === "outage") ?? categories[0]).id);
    }
  }, [categories, bulkCategory]);

  const { data: kpis } = useQuery({ queryKey: ["tickets", "kpis"], queryFn: () => opsApi.ticketKpis() });
  const { data: page, isLoading, isError, error } = useQuery({
    queryKey: ["tickets", "list", status, category, debouncedArea, waitingOnly],
    queryFn: () =>
      opsApi.listTicketsPage({
        needsAttention: waitingOnly || undefined,
        status: status === "all" ? undefined : status,
        categoryId: category === "all" ? undefined : category,
        area: debouncedArea || undefined,
      }),
  });
  const list = page?.data;

  const invalidate = () => qc.invalidateQueries({ queryKey: ["tickets"] });

  const setStatusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TicketStatus }) => opsApi.updateTicket(id, { status }),
    onSuccess: () => {
      toast({ title: "Ticket updated" });
      invalidate();
    },
    onError: fail("Couldn't update ticket"),
  });

  const assignMut = useMutation({
    mutationFn: ({ id, assignedToId }: { id: string; assignedToId: string | null }) => opsApi.assignTicket(id, assignedToId),
    onSuccess: () => {
      toast({ title: "Assignment updated" });
      invalidate();
    },
    onError: fail("Couldn't assign ticket"),
  });

  const bulkResolve = useMutation({
    mutationFn: () => opsApi.bulkResolveMatching({ categoryId: bulkCategory, area: bulkArea || undefined }),
    onSuccess: (r) => {
      toast({
        title: `${r.count} ticket${r.count === 1 ? "" : "s"} resolved`,
        description: r.matched > r.count ? `${r.matched - r.count} more still match — run it again.` : r.count ? "Customers will be notified." : "No open tickets matched.",
      });
      invalidate();
      setBulkOpen(false);
      setBulkArea("");
    },
    onError: fail("Bulk resolve failed"),
  });

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Smart tickets</h1>
          <p className="text-sm text-muted-foreground">Categorised queue with SLA tracking and bulk outage resolution.</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Outages are found on the Outages page. When one is fixed, resolve its tickets here together.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canRespond && <NewTicketDialog categories={categories} onCreated={invalidate} />}
          {canResolve && (
            <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
              <DialogTrigger asChild>
                <Button><Layers className="h-4 w-4" /> Bulk resolve</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Bulk resolve tickets</DialogTitle>
                  <DialogDescription>Useful when an outage is fixed and multiple customers reported it. Up to 100 open tickets are resolved per run.</DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold">Category</label>
                    <Select value={bulkCategory} onValueChange={setBulkCategory}>
                      <SelectTrigger><SelectValue placeholder="Pick a category" /></SelectTrigger>
                      <SelectContent>
                        {categories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold">Area / estate (optional)</label>
                    <Input value={bulkArea} onChange={(e) => setBulkArea(e.target.value)} placeholder="e.g. Kileleshwa" />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="ghost" onClick={() => setBulkOpen(false)}>Cancel</Button>
                  <Button onClick={() => bulkResolve.mutate()} disabled={!bulkCategory || bulkResolve.isPending}>
                    {bulkResolve.isPending ? "Resolving…" : "Resolve all matching"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </div>
      </header>

      {/* KPIs */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Total" value={kpis?.total ?? 0} icon={LifeBuoy} />
        <StatCard label="Open" value={kpis?.open ?? 0} icon={Clock} accent="info" />
        <StatCard label="In progress" value={kpis?.inProgress ?? 0} icon={Filter} accent="warning" />
        <StatCard label="Overdue SLA" value={kpis?.overdueSLA ?? 0} icon={AlertTriangle} accent="destructive" />
        <StatCard label="Avg resolution" value={`${kpis?.avgResolutionHours ?? 0}h`} icon={CheckCircle2} accent="success" />
      </div>

      {/* Category groupings */}
      {kpis && kpis.byCategory.length > 0 && (
        <section className="rounded-2xl border border-border/60 bg-card p-4">
          <p className="mb-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">Tickets by category</p>
          <div className="flex flex-wrap gap-2">
            {kpis.byCategory.map((c) => (
              <button
                key={c.categoryId ?? c.slug}
                onClick={() => c.categoryId && setCategory(c.categoryId)}
                disabled={!c.categoryId}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                  category === c.categoryId
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/60 hover:bg-muted",
                )}
              >
                {c.name} <span className="ml-1 text-muted-foreground">({c.count})</span>
              </button>
            ))}
            <button
              onClick={() => setCategory("all")}
              className={cn(
                "rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                category === "all"
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border/60 hover:bg-muted",
              )}
            >
              All
            </button>
          </div>
        </section>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
          <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All status</SelectItem>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="in_progress">In progress</SelectItem>
            <SelectItem value="resolved">Resolved</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
        <Input value={area} onChange={(e) => setArea(e.target.value)} placeholder="Filter by area…" className="w-[200px]" />
        <Button type="button" variant={waitingOnly ? "default" : "outline"} aria-pressed={waitingOnly} onClick={() => setWaitingOnly((v) => !v)}>
          Waiting for us
        </Button>
      </div>

      {/* List */}
      <div className="space-y-3">
        {isLoading ? (
          Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-2xl" />)
        ) : isError ? (
          <div className="rounded-2xl border border-dashed border-border/60 bg-card p-10 text-center text-sm text-destructive">
            {errorMessage(error)}
          </div>
        ) : !list?.length ? (
          <EmptyState
            icon={LifeBuoy}
            title="No tickets in this view"
            description="Open tickets from the subscriber portal, or create one on behalf of a customer."
          />
        ) : (
          <>
            {list.map((t) => (
              <SmartTicketRow
                key={t.id}
                t={t}
                canRespond={canRespond}
                canResolve={canResolve}
                staff={activeStaff}
                onSetStatus={(s) => setStatusMut.mutate({ id: t.id, status: s })}
                onAssign={(id) => assignMut.mutate({ id: t.id, assignedToId: id })}
                onOpen={() => setDetailId(t.id)}
              />
            ))}
            {page?.meta.hasMore && (
              <p className="text-center text-xs text-muted-foreground">
                Showing {list.length} of {page.meta.total} tickets. Narrow the filters to see the rest.
              </p>
            )}
          </>
        )}
      </div>

      <TicketDetailDialog id={detailId} onOpenChange={(o) => !o && setDetailId(null)} canRespond={canRespond} onChanged={invalidate} />
    </div>
  );
}

function SmartTicketRow({
  t, canRespond, canResolve, staff, onSetStatus, onAssign, onOpen,
}: {
  t: Ticket;
  canRespond: boolean;
  canResolve: boolean;
  staff: StaffMember[];
  onSetStatus: (s: TicketStatus) => void;
  onAssign: (staffId: string | null) => void;
  onOpen: () => void;
}) {
  const closed = t.status === "resolved" || t.status === "closed";
  const assignable = canRespond && staff.length > 0;
  return (
    <article className={cn("rounded-2xl border bg-card p-5", t.needsAttention ? "border-warning/70 ring-1 ring-warning/30" : "border-border/60")}>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">
              {t.categoryName ?? t.categorySlug ?? "Uncategorised"}
            </span>
            <h3 className="font-display text-base font-bold">{t.subject}</h3>
            <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ring-1", PRIORITY[t.priority])}>
              {t.priority}
            </span>
            <StatusBadge status={t.status} />
            {t.needsAttention && (
              <span className="inline-flex items-center gap-1 rounded-full bg-warning px-2 py-0.5 text-[10px] font-bold uppercase text-warning-foreground" title="Stops showing once someone assigns it, replies or changes its status">
                <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
                {t.attention === "new" ? "New" : "Customer updated it"}
              </span>
            )}
            {t.slaBreached && (
              <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] font-bold uppercase text-destructive ring-1 ring-destructive/30">
                <AlertTriangle className="h-3 w-3" /> SLA breached
              </span>
            )}
          </div>
          <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{t.description || "—"}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{t.customerName} · <span className="font-mono">{t.customerAccount}</span></span>
            {t.area && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" /> {t.area}</span>}
            <span>opened {relativeTime(t.createdAt)}</span>
            {t.assignedToName && <span>· assigned to <strong>{t.assignedToName}</strong></span>}
            {t.slaDueAt && !closed && <span>· SLA {relativeTime(t.slaDueAt)}</span>}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {assignable && !closed && (
            <Select value={t.assignedTo ?? "unassigned"} onValueChange={(v) => onAssign(v === "unassigned" ? null : v)}>
              <SelectTrigger className="h-9 w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {staff.map((s) => (
                  <SelectItem key={s.id} value={s.id}>{s.fullName}</SelectItem>
                ))}
                {t.assignedTo && !staff.some((s) => s.id === t.assignedTo) && (
                  <SelectItem value={t.assignedTo}>{t.assignedToName ?? "Former staff"}</SelectItem>
                )}
              </SelectContent>
            </Select>
          )}
          <Button size="sm" variant="ghost" onClick={onOpen}><MessageSquare className="h-3.5 w-3.5" /> Details</Button>
          {canRespond && t.status === "open" && (
            <Button size="sm" variant="outline" onClick={() => onSetStatus("in_progress")}>Start</Button>
          )}
          {canResolve && !closed && (
            <Button size="sm"  onClick={() => onSetStatus("resolved")}>Resolve</Button>
          )}
          {canRespond && closed && (
            <Button size="sm" variant="ghost" onClick={() => onSetStatus("open")}>Reopen</Button>
          )}
        </div>
      </div>
    </article>
  );
}

function TicketDetailDialog({
  id, onOpenChange, canRespond, onChanged,
}: { id: string | null; onOpenChange: (o: boolean) => void; canRespond: boolean; onChanged: () => void }) {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const [comment, setComment] = useState("");
  const [note, setNote] = useState(false);
  const { data: ticket, isLoading } = useQuery({
    queryKey: ["tickets", "detail", id],
    queryFn: () => opsApi.getTicket(id!),
    enabled: !!id,
  });

  useEffect(() => {
    setComment("");
    setNote(false);
  }, [id]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["tickets", "detail", id] });
    onChanged();
  };

  const addComment = useMutation({
    mutationFn: (v: { body: string; internal: boolean }) => opsApi.commentOnTicket(id!, v.body, v.internal),
    onSuccess: (_, v) => {
      setComment("");
      toast(v.internal ? { title: "Private note saved", description: "Only staff can see it." } : { title: "Reply sent", description: "The customer has been notified." });
      refresh();
    },
    onError: (e, v) => fail(v.internal ? "Couldn't save the note" : "Couldn't send reply")(e),
  });

  const askLocation = useMutation({
    mutationFn: () => infraApi.requestCustomerLocation(ticket!.customerId, ticket!.id),
    onSuccess: () => {
      toast({ title: "Asked for their location", description: "They get a notice in the app and an SMS with a link. This ticket lights up again when they share it." });
      refresh();
    },
    onError: fail("Couldn't ask"),
  });

  const setPriority = useMutation({
    mutationFn: (priority: TicketPriority) => opsApi.updateTicket(id!, { priority }),
    onSuccess: () => {
      toast({ title: "Priority updated" });
      refresh();
    },
    onError: fail("Couldn't update priority"),
  });

  return (
    <Dialog open={!!id} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{ticket?.subject ?? "Ticket"}</DialogTitle>
          <DialogDescription>
            {ticket ? <>{ticket.customerName} · <span className="font-mono">{ticket.customerAccount}</span></> : "Loading…"}
          </DialogDescription>
        </DialogHeader>
        {isLoading || !ticket ? (
          <Skeleton className="h-40 rounded-xl" />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={ticket.status} />
              {canRespond ? (
                <Select value={ticket.priority} onValueChange={(v) => setPriority.mutate(v as TicketPriority)}>
                  <SelectTrigger className="h-8 w-[130px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="normal">Normal</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="urgent">Urgent</SelectItem>
                  </SelectContent>
                </Select>
              ) : (
                <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ring-1", PRIORITY[ticket.priority])}>
                  {ticket.priority}
                </span>
              )}
              {canRespond && ticket.status !== "closed" && (
                <Button size="sm" variant="outline" className="h-8" onClick={() => askLocation.mutate()} disabled={askLocation.isPending} title="Send the customer a link to share their home location, so a technician can find them">
                  <MapPin className="mr-1 h-3.5 w-3.5" aria-hidden /> Ask for home location
                </Button>
              )}
            </div>
            <p className="whitespace-pre-line text-sm text-muted-foreground">{ticket.description || "—"}</p>
            <ul className="max-h-64 space-y-2 overflow-y-auto">
              {ticket.events.map((e) => (
                <li key={e.id} className={cn("rounded-xl p-3 text-xs", e.internal ? "border border-dashed border-warning/60 bg-warning-soft" : "bg-muted/40")}>
                  {e.internal && (
                    <p className="mb-1 flex items-center gap-1 font-semibold">
                      <Lock className="h-3 w-3" aria-hidden /> Private note · only staff see this
                    </p>
                  )}
                  <div className="flex justify-between gap-2 text-muted-foreground">
                    <span className="font-semibold text-foreground">{e.actorName ?? e.actorType}</span>
                    <span>{relativeTime(e.createdAt)}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-line break-words">{describeEvent(e.type, e.body, e.data)}</p>
                </li>
              ))}
            </ul>
            {canRespond && (
              <div className="space-y-1.5">
                <div role="group" aria-label="Who is this for?" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                  {[false, true].map((v) => (
                    <button
                      key={String(v)}
                      type="button"
                      aria-pressed={note === v}
                      disabled={addComment.isPending}
                      onClick={() => setNote(v)}
                      className={cn("flex min-h-9 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium", note === v ? "bg-card shadow-xs" : "text-muted-foreground")}
                    >
                      {v && <Lock className="h-3.5 w-3.5" aria-hidden />}
                      {v ? "Private note" : "Reply to customer"}
                    </button>
                  ))}
                </div>
                <Label htmlFor="reply" className="block pt-1 text-xs font-normal text-muted-foreground">
                  {note ? "Only staff can see this. The customer is not told, and is still waiting for a reply." : "The customer sees this and gets a message."}
                </Label>
                <Textarea id="reply" className={cn(note && "border-dashed border-warning/60 bg-warning-soft")} rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          {can("jobs.manage") && ticket && ticket.status !== "resolved" && ticket.status !== "closed" && (
            <Button variant="outline" asChild className="sm:mr-auto">
              <Link to={`/admin/jobs?new=1&ticketId=${ticket.id}`}>Send a technician</Link>
            </Button>
          )}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
          {canRespond && (
            <Button  disabled={!comment.trim() || addComment.isPending || !ticket} onClick={() => addComment.mutate({ body: comment.trim(), internal: note })}>
              {addComment.isPending ? (note ? "Saving…" : "Sending…") : note ? "Save private note" : "Send reply"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function describeEvent(type: string, body: string | null, data: Record<string, unknown> | null): string {
  const d = data ?? {};
  switch (type) {
    case "created":
      return "Opened the ticket";
    case "comment":
      return body ?? "";
    case "status_changed":
      return `Status → ${String(d.to ?? "").replace("_", " ")}${d.bulk ? " (bulk)" : ""}`;
    case "priority_changed":
      return `Priority ${String(d.from ?? "")} → ${String(d.to ?? "")}`;
    case "assigned":
      return d.to ? `Assigned to ${String(d.assigneeName ?? "staff")}` : "Unassigned";
    default:
      return body ?? type;
  }
}

function NewTicketDialog({ categories, onCreated }: { categories: TicketCategoryDto[]; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search.trim());
  const [customerId, setCustomerId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TicketPriority | "default">("default");

  const { data: customers = [], isFetching } = useQuery({
    queryKey: ["tickets", "customer-search", debouncedSearch],
    queryFn: () => api.list<Customer>("/customers", { search: debouncedSearch || undefined, limit: 20 }),
    enabled: open,
  });
  const category = categories.find((c) => c.id === categoryId);

  const reset = () => {
    setSearch("");
    setCustomerId("");
    setCategoryId("");
    setFields({});
    setDescription("");
    setPriority("default");
  };

  const create = useMutation({
    mutationFn: () =>
      opsApi.createTicket({
        customerId,
        categoryId,
        templateData: Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim())),
        description: description.trim() || undefined,
        priority: priority === "default" ? undefined : priority,
      }),
    onSuccess: () => {
      toast({ title: "Ticket created" });
      onCreated();
      setOpen(false);
      reset();
    },
    onError: fail("Couldn't create ticket"),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <DialogTrigger asChild>
        <Button variant="outline"><Plus className="h-4 w-4" /> New ticket</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Open a ticket for a customer</DialogTitle>
          <DialogDescription>Logged on the customer's account; they'll see updates in their portal.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Customer</Label>
            <Input placeholder="Search by name, phone or account…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="max-h-40 overflow-y-auto rounded-lg border border-border/60">
              {customers.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCustomerId(c.id)}
                  className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-muted ${customerId === c.id ? "bg-primary/10 text-primary" : ""}`}
                >
                  <span>{c.fullName}</span>
                  <span className="font-mono text-xs text-muted-foreground">{c.accountNumber}</span>
                </button>
              ))}
              {!customers.length && (
                <p className="p-3 text-center text-xs text-muted-foreground">{isFetching ? "Searching…" : "No customers match."}</p>
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Category</Label>
            <Select value={categoryId} onValueChange={(v) => { setCategoryId(v); setFields({}); }}>
              <SelectTrigger><SelectValue placeholder="Pick a category" /></SelectTrigger>
              <SelectContent>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {category?.template?.instructions && <p className="text-xs text-muted-foreground">{category.template.instructions}</p>}
          </div>
          {category?.template?.fields.map((f) => (
            <TemplateFieldInput key={f.key} field={f} value={fields[f.key] ?? ""} onChange={(v) => setFields((s) => ({ ...s, [f.key]: v }))} />
          ))}
          <div className="space-y-1.5">
            <Label>Additional notes</Label>
            <Textarea rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Priority</Label>
            <Select value={priority} onValueChange={(v) => setPriority(v as typeof priority)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">Category default{category ? ` (${category.defaultPriority})` : ""}</SelectItem>
                <SelectItem value="low">Low</SelectItem>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button  disabled={!customerId || !categoryId || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? "Creating…" : "Create ticket"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplateFieldInput({ field, value, onChange }: { field: TicketTemplateField; value: string; onChange: (v: string) => void }) {
  const label = `${field.label}${field.required ? " *" : ""}`;
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {field.type === "textarea" ? (
        <Textarea rows={3} maxLength={2000} placeholder={field.placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === "select" && field.options?.length ? (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger><SelectValue placeholder={field.placeholder ?? "Choose…"} /></SelectTrigger>
          <SelectContent>
            {field.options.map((o) => (
              <SelectItem key={o} value={o}>{o}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          type={field.type === "number" ? "number" : field.type === "date" ? "date" : field.type === "tel" ? "tel" : "text"}
          maxLength={200}
          placeholder={field.placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.helpText && <p className="text-xs text-muted-foreground">{field.helpText}</p>}
    </div>
  );
}
