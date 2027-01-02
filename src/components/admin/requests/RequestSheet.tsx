import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, MessageCircle, Navigation, Pencil, Phone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { whatsappHref } from "@/components/customer/helpers";
import { errorMessage } from "@/lib/api";
import {
  REQUEST_STATUS,
  canEditRequest,
  connectionRequestsApi,
  isWaiting,
  paymentIsDue,
  requestKey,
  requestTimeline,
  showDay,
  showPhone,
  waitedFor,
  type ConnectionRequest,
} from "@/lib/connection-requests-api";
import { formatDate } from "@/lib/format";
import { JOB_STATUS_LABEL, SEE_JOBS } from "@/lib/operations-api";
import { BookVisitDialog, CloseRequestDialog, EditRequestDialog, SendPromptDialog } from "./RequestDialogs";
import { useRequestSaved } from "./request-draft";

type Open = "edit" | "book" | "cancel" | "no_coverage" | "prompt" | null;

const at = (iso: string) => formatDate(iso, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

export function StageBadge({ request }: { request: ConnectionRequest }) {
  const s = REQUEST_STATUS[request.status];
  return <StatusBadge status={request.status} label={s?.label} tone={s?.tone} />;
}

export function ContactLinks({ phone, name }: { phone: string; name: string }) {
  const digits = phone.replace(/\D/g, "");
  // Stored as 254…, which a phone only dials with the plus.
  const tel = digits ? `tel:${digits.startsWith("254") ? "+" : ""}${digits}` : null;
  const wa = whatsappHref(phone);
  return (
    <span className="inline-flex items-center gap-1">
      {tel ? (
        <a href={tel} className="num inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap font-medium text-primary hover:underline" aria-label={`Call ${name}, ${showPhone(phone)}`}>
          <Phone className="h-3.5 w-3.5" aria-hidden /> {showPhone(phone)}
        </a>
      ) : (
        <span className="num">{phone}</span>
      )}
      {wa && (
        <a href={wa} target="_blank" rel="noreferrer noopener" className="grid h-9 w-9 place-items-center rounded-md text-success hover:bg-accent" aria-label={`WhatsApp ${name}`} title="WhatsApp">
          <MessageCircle className="h-4 w-4" aria-hidden />
        </a>
      )}
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] items-baseline gap-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{children}</dd>
    </div>
  );
}

/** One request beside the queue: who, where, what happened, and what to do next. */
export function RequestSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">{id && <Detail key={id} id={id} />}</SheetContent>
    </Sheet>
  );
}

function Detail({ id }: { id: string }) {
  const q = useQuery({ queryKey: requestKey(id), queryFn: () => connectionRequestsApi.get(id), refetchInterval: 20_000 });
  const [open, setOpen] = useState<Open>(null);
  const r = q.data;
  if (!r)
    return (
      <div className="space-y-4 p-6">
        <SheetHeader>
          <SheetTitle>Request</SheetTitle>
          <SheetDescription>{q.isError ? errorMessage(q.error) : "Loading the details"}</SheetDescription>
        </SheetHeader>
        {q.isError ? (
          <Button variant="outline" onClick={() => void q.refetch()}>Try again</Button>
        ) : (
          <Skeleton className="h-72 rounded-xl" />
        )}
      </div>
    );
  const close = () => setOpen(null);
  return (
    <>
      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        <SheetHeader className="pr-8 text-left">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">{r.ref}</span>
            <StageBadge request={r} />
          </div>
          <SheetTitle className="text-xl">{r.fullName}</SheetTitle>
          <SheetDescription asChild>
            <div>
              {isWaiting(r) && r.status !== "no_coverage" ? `Waiting ${waitedFor(r.createdAt)}` : `Asked on ${at(r.createdAt)}`}
              {r.waitingTooLong && (
                <span className="mt-2 flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1.5 font-medium text-warning">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> Waiting too long. Call them now.
                </span>
              )}
            </div>
          </SheetDescription>
          <div className="text-sm"><ContactLinks phone={r.phone} name={r.fullName} /></div>
        </SheetHeader>

        <Details r={r} />
        <Timeline r={r} />
      </div>
      <Actions r={r} onOpen={setOpen} />
      {open === "edit" && <EditRequestDialog request={r} onClose={close} />}
      {open === "book" && <BookVisitDialog request={r} onClose={close} />}
      {(open === "cancel" || open === "no_coverage") && <CloseRequestDialog request={r} kind={open} onClose={close} />}
      {open === "prompt" && <SendPromptDialog request={r} onClose={close} />}
    </>
  );
}

function Details({ r }: { r: ConnectionRequest }) {
  const { can, canAny } = useAdminPermissions();
  const spot = r.lat != null && r.lng != null ? `${r.lat},${r.lng}` : null;
  return (
    <section aria-label="Details">
      <dl className="divide-y divide-border border-y border-border">
        {r.altPhone && <Row label="Other phone"><ContactLinks phone={r.altPhone} name={`${r.fullName} on the other number`} /></Row>}
        {r.email && <Row label="Email"><a href={`mailto:${r.email}`} className="text-primary hover:underline">{r.email}</a></Row>}
        <Row label="Area">{r.area}</Row>
        {r.address && <Row label="House, directions">{r.address}</Row>}
        {spot && (
          <Row label="Location">
            <a href={`https://www.google.com/maps/dir/?api=1&destination=${spot}`} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
              <Navigation className="h-4 w-4" aria-hidden /> Directions to the home
            </a>
            <span className="block text-xs text-muted-foreground">
              <a href={`https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lng}#map=18/${r.lat}/${r.lng}`} target="_blank" rel="noreferrer noopener" className="num underline">
                {r.lat!.toFixed(5)}, {r.lng!.toFixed(5)}
              </a>
              {r.accuracyM != null && ` · within ${r.accuracyM} m`}
            </span>
          </Row>
        )}
        <Row label="Package">{r.plan ? <>{r.plan.name} · <Money amount={r.plan.price} /></> : "Not chosen yet"}</Row>
        {r.preferredDate && <Row label="Preferred day">{showDay(r.preferredDate)}</Row>}
        {r.referrer && <Row label="Invited by"><Link to={`/admin/customers/${r.referrer.id}`} className="text-primary hover:underline">{r.referrer.name}</Link></Row>}
        {r.notes && <Row label="Notes"><span className="whitespace-pre-wrap">{r.notes}</span></Row>}
        {r.customerId && (
          <Row label="Customer">
            {can("customers.view") || can("customers.search") ? (
              <Link to={`/admin/customers/${r.customerId}`} className="font-medium text-primary hover:underline">Open customer {r.customerAccountNumber && <span className="font-mono text-xs">{r.customerAccountNumber}</span>}</Link>
            ) : (
              r.customerAccountNumber
            )}
          </Row>
        )}
        {r.jobId && (
          <Row label="Installation">
            {canAny(SEE_JOBS) ? <Link to={`/admin/jobs/${r.jobId}`} className="font-medium text-primary hover:underline">Open job {r.jobRef && <span className="font-mono text-xs">{r.jobRef}</span>}</Link> : r.jobRef}
            <span className="block text-xs text-muted-foreground">
              {[r.jobStatus && r.jobStatus !== "open" && JOB_STATUS_LABEL[r.jobStatus], r.visitStart ? at(r.visitStart) : "No time set", r.technicianName ?? "No technician yet"].filter(Boolean).join(" · ")}
            </span>
          </Row>
        )}
        {(r.paidAt || (r.amountDue ?? 0) > 0) && <Row label="Payment">{r.paidAt ? `Paid ${at(r.paidAt)}` : <><Money amount={r.amountDue!} /> to pay</>}</Row>}
        {r.closeReason && <Row label={r.status === "no_coverage" ? "Coverage note" : "Reason"}>{r.closeReason}</Row>}
      </dl>
    </section>
  );
}

function Timeline({ r }: { r: ConnectionRequest }) {
  return (
    <section aria-label="What happened" className="space-y-2">
      <h3 className="text-sm font-semibold">What happened</h3>
      <ol className="space-y-2 border-l border-border pl-4 text-sm">
        {requestTimeline(r).map((s) => (
          <li key={s.label}>
            {s.label}
            <time dateTime={s.at} className="num block text-xs text-muted-foreground">{at(s.at)}</time>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Actions({ r, onOpen }: { r: ConnectionRequest; onOpen: (o: Open) => void }) {
  const { can } = useAdminPermissions();
  const saved = useRequestSaved();
  const move = useMutation({
    mutationFn: (to: "contacted" | "reopen") => connectionRequestsApi[to](r.id),
    onSuccess: (next, to) => {
      saved(next);
      toast.success(to === "contacted" ? `${next.ref} marked as called` : `${next.ref} is back in the queue`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (r.status === "connected") return null;
  if (!can("requests.manage")) return <p className="border-t border-border p-4 text-sm text-muted-foreground">Your role can see requests but not change them.</p>;

  const canPlan = can("jobs.manage");
  const bookable = r.status === "new" || r.status === "contacted";
  return (
    <div className="space-y-2 border-t border-border p-4">
      <div className="flex flex-wrap gap-2">
        {bookable && <Button onClick={() => onOpen("book")} disabled={!canPlan}>Book visit</Button>}
        {r.status === "new" && <Button variant="outline" onClick={() => move.mutate("contacted")} disabled={move.isPending}>I called them</Button>}
        {bookable && <Button variant="outline" onClick={() => onOpen("no_coverage")}>No coverage</Button>}
        {(r.status === "no_coverage" || r.status === "cancelled") && <Button onClick={() => move.mutate("reopen")} disabled={move.isPending}>Reopen</Button>}
        {paymentIsDue(r) && <Button onClick={() => onOpen("prompt")}>Send M-Pesa prompt</Button>}
        {canEditRequest(r) && (
          <Button variant="outline" onClick={() => onOpen("edit")}>
            <Pencil aria-hidden /> Edit
          </Button>
        )}
        {r.status !== "cancelled" && <Button variant="ghost" className="text-danger" onClick={() => onOpen("cancel")}>Cancel request</Button>}
      </div>
      {bookable && !canPlan && <p className="text-xs text-muted-foreground">Booking also needs the permission "Plan field jobs".</p>}
    </div>
  );
}
