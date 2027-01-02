import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SITE, companyLine } from "@/config/site";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { platformApi } from "@/lib/platform-api";
import { recordsApi, type PolicyDocument, type RecordRule } from "@/lib/records-api";

const n = (v: number) => v.toLocaleString("en-KE");
const SELECT = "block h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

const ALWAYS: [what: string, keep: string][] = [
  ["Payments, invoices, receipts, credit notes and expenses", "Kept. NetPort never removes them by age. The plan is 7 years"],
  ["A customer an ISP deleted", "30 days to restore, then name and contacts are erased. Payments stay"],
  ["People who asked to be connected and never were", "90 days after the last change"],
  ["The words of SMS and emails", "90 days"],
  ["Sign-in codes", "7 days"],
  ["Ended sign-ins", "30 to 90 days"],
  ["Assistant chats", "As each ISP sets, 7 to 730 days"],
  ["ID documents", "NetPort stores no copies, only an encrypted number"],
  ["An ISP that closed its account", "30 days to download. Erasing after that is paused for the whole system"],
];

const DOCS: { id: PolicyDocument; name: string; to: string; draft: boolean }[] = [
  { id: "terms", name: "Terms of service", to: SITE.routes.terms, draft: false },
  { id: "privacy", name: "Privacy notice", to: SITE.routes.privacy, draft: false },
  { id: "refunds", name: "Refunds and cancellation", to: SITE.inForce.refunds ? SITE.routes.refunds : "/platform/policies/refunds", draft: !SITE.inForce.refunds },
  { id: "processing", name: "Data processing agreement", to: SITE.inForce.processing ? SITE.routes.processing : "/platform/policies/processing", draft: !SITE.inForce.processing },
];

/** What has to change in the two documents already in force, once the lawyer agrees. */
const PLANNED = [
  "Terms, section 9: “Fees already paid are not refundable” becomes a link to the refund page.",
  "Terms, section 8: add a link to the data processing agreement.",
  "Privacy, section 9: tickets 3 years after closing, records of sent messages 2 years, activity logs 2 years, payment records 7 years.",
  "Privacy, section 9: add that a legal hold stops erasing during a dispute.",
  "Privacy, section 9: backups. The notice says 35 days, but the backup job also makes monthly copies that are kept for 12 months. One of the two must change.",
  "Security page: may we promise people who report a weakness in good faith that we take no legal action?",
];

function Card({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
      <div>
        <h2 className="font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      {children}
    </section>
  );
}

/** Policies & records: documents, telling ISPs about changes, how long things are kept, and legal holds. */
export default function PlatformRecordsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Policies & records</h1>
        <p className="text-sm text-muted-foreground">Your documents, how long records are kept, and what must not be erased.</p>
      </header>
      <Policies />
      <Notices />
      <Rules />
      <Holds />
    </div>
  );
}

function Policies() {
  return (
    <Card title="Documents for the lawyer" text="Open each one and use Print or save as PDF. Drafts are seen by the NetPort team only.">
      <ul className="divide-y divide-border">
        {DOCS.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex flex-wrap items-center gap-2 font-medium">{d.name} <StatusBadge status="policy" label={d.draft ? "Draft" : "In force"} tone={d.draft ? "warning" : "success"} /></span>
            <Button asChild size="sm" variant="outline"><Link to={d.to} target="_blank">Open <ExternalLink className="ml-1 h-3 w-3" aria-hidden /></Link></Button>
          </li>
        ))}
      </ul>
      {!companyLine() && <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">Your registered company name, number and address are missing from the website and these documents.</p>}
      <div>
        <h3 className="text-sm font-medium">Also for the lawyer: changes to make in what is in force</h3>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{PLANNED.map((p) => <li key={p}>{p}</li>)}</ul>
      </div>
    </Card>
  );
}

function Notices() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["plat", "policy-notices"], queryFn: recordsApi.notices });
  const [document, setDocument] = useState<PolicyDocument>("terms");
  const [appliesOn, setAppliesOn] = useState("");
  const [summary, setSummary] = useState("");
  const [sure, setSure] = useState(false);
  const send = useMutation({
    mutationFn: () => recordsApi.notify({ document, appliesOn, summary: summary.trim() }),
    onSuccess: (r) => {
      qc.setQueryData(["plat", "policy-notices"], r);
      setSummary("");
      if (r.failed?.length) toast.error(`Not sent to: ${r.failed.join(", ")}. Write to them yourself.`);
      else toast.success("The emails are on their way");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const name = DOCS.find((d) => d.id === document)!.name;
  return (
    <Card title="Tell ISPs about new wording" text="Every ISP owner gets one email. Do this before new wording applies, because your terms promise it.">
      {q.isError ? <p className="text-sm text-danger">{errorMessage(q.error)}</p> : !q.data ? <Skeleton className="h-40" /> : (
        <>
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); setSure(true); }}>
            <div className="space-y-1.5">
              <Label htmlFor="pn-doc">Document</Label>
              <select id="pn-doc" className={SELECT} value={document} onChange={(e) => setDocument(e.target.value as PolicyDocument)}>{DOCS.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pn-date">Applies from</Label>
              <Input id="pn-date" type="date" value={appliesOn} onChange={(e) => setAppliesOn(e.target.value)} aria-describedby="pn-days" />
              <p id="pn-days" className="text-xs text-muted-foreground">At least {q.data.noticeDays[document]} days from today.</p>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="pn-what">What changes, in plain words</Label>
              <Textarea id="pn-what" rows={4} maxLength={3000} value={summary} onChange={(e) => setSummary(e.target.value)} />
            </div>
            <div className="sm:col-span-2"><Button type="submit" disabled={!appliesOn || summary.trim().length < 20 || send.isPending}>{send.isPending ? "Sending…" : `Email ${n(q.data.isps)} ISP${q.data.isps === 1 ? "" : "s"}`}</Button></div>
          </form>
          {q.data.sent.length > 0 && (
            <ul className="divide-y divide-border border-t border-border text-sm">
              {q.data.sent.map((s) => (
                <li key={s.id} className="py-2">
                  <p className="font-medium">{DOCS.find((d) => d.id === s.document)?.name}, from {formatDate(s.appliesOn)}</p>
                  <p className="text-muted-foreground">Sent to {n(s.sentTo)} on {formatDate(s.sentAt)} by {s.sentBy}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <AlertDialog open={sure} onOpenChange={setSure}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Email {n(q.data?.isps ?? 0)} ISP owners now?</AlertDialogTitle>
            <AlertDialogDescription>They read that “{name}” changes on {appliesOn && formatDate(appliesOn)}. It cannot be taken back, and can be sent once for this date.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => send.mutate()}>Send the emails</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function Rules() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["plat", "record-rules"], queryFn: recordsApi.rules });
  const [asking, setAsking] = useState<RecordRule | null>(null);
  const set = useMutation({
    mutationFn: (r: { key: RecordRule["key"]; enabled: boolean }) => recordsApi.setRule(r.key, r.enabled),
    onSuccess: (data) => qc.setQueryData(["plat", "record-rules"], data),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card title="How long records are kept" text="These three are off until you switch them on. First read how much each one would remove.">
      {q.isError ? <p className="text-sm text-danger">{errorMessage(q.error)}</p> : !q.data ? <Skeleton className="h-40" /> : (
        <ul className="divide-y divide-border">
          {q.data.map((r) => (
            <li key={r.key} className="flex items-start justify-between gap-4 py-3">
              <div>
                <p className="font-medium">{r.label}</p>
                <p className="text-sm text-muted-foreground">Kept {r.keep}.</p>
                <p className="text-sm">
                  {r.wouldRemove ? `${n(r.wouldRemove)} old enough to remove ${r.enabled ? "tonight" : "now"}.` : "Nothing is old enough yet."}
                  {r.keptByHold ? ` ${n(r.keptByHold)} more kept by a legal hold.` : ""}
                </p>
                {r.changedAt && <p className="text-xs text-muted-foreground">Switched {r.enabled ? "on" : "off"} by {r.changedBy}, {formatDate(r.changedAt)}</p>}
              </div>
              <Switch aria-label={`Remove old records: ${r.label}`} checked={r.enabled} disabled={set.isPending} onCheckedChange={(on) => (on ? setAsking(r) : set.mutate({ key: r.key, enabled: false }))} />
            </li>
          ))}
        </ul>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer py-1 font-medium">Everything else</summary>
        <dl className="mt-2 divide-y divide-border">
          {ALWAYS.map(([what, keep]) => <div key={what} className="grid gap-1 py-2 sm:grid-cols-2"><dt>{what}</dt><dd className="text-muted-foreground">{keep}</dd></div>)}
        </dl>
      </details>
      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove old records every night?</AlertDialogTitle>
            <AlertDialogDescription>
              {asking && `${asking.label}: kept ${asking.keep}, then removed for good. ${asking.wouldRemove ? `The first run removes ${n(asking.wouldRemove)}.` : "Nothing is old enough today."} Payments and invoices are never touched.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <AlertDialogAction onClick={() => asking && set.mutate({ key: asking.key, enabled: true })}>Switch on</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function Holds() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["plat", "legal-holds"], queryFn: recordsApi.holds });
  const isps = useQuery({ queryKey: ["plat", "legal-holds", "isps"], queryFn: () => platformApi.listTenants({}) });
  const [tenantId, setTenantId] = useState("");
  const [reason, setReason] = useState("");
  const [ending, setEnding] = useState<{ id: string; why: string } | null>(null);
  const done = { onSuccess: (r: Awaited<ReturnType<typeof recordsApi.holds>>) => { qc.setQueryData(["plat", "legal-holds"], r); setReason(""); setTenantId(""); setEnding(null); }, onError: (e: unknown) => toast.error(errorMessage(e)) };
  const hold = useMutation({ mutationFn: () => recordsApi.hold(tenantId, reason.trim()), ...done });
  const release = useMutation({ mutationFn: (r: { id: string; why: string }) => recordsApi.release(r.id, r.why.trim()), ...done });
  return (
    <Card title="Legal holds" text="While a hold is open, nothing about that ISP is erased. ISPs put a hold on one customer themselves, from the customer's page.">
      {q.isError ? <p className="text-sm text-danger">{errorMessage(q.error)}</p> : !q.data ? <Skeleton className="h-24" /> : (
        <>
          {!q.data.isps.length && !q.data.customerHolds.length && <EmptyState title="No holds" description="Nothing is being kept for a dispute." />}
          <ul className="divide-y divide-border">
            {q.data.isps.map((h) => (
              <li key={h.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0"><p className="font-medium">{h.tenantName}</p><p className="break-words text-sm text-muted-foreground">Since {formatDate(h.placedAt)}, by {h.placedBy}: {h.reason}</p></div>
                  {ending?.id !== h.id && <Button size="sm" variant="outline" onClick={() => setEnding({ id: h.id, why: "" })}>End the hold</Button>}
                </div>
                {ending?.id === h.id && (
                  <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); release.mutate(ending); }}>
                    <Input autoFocus aria-label="Why does it end?" placeholder="Why does it end?" maxLength={500} value={ending.why} onChange={(e) => setEnding({ id: h.id, why: e.target.value })} />
                    <Button type="submit" disabled={ending.why.trim().length < 5 || release.isPending}>End it</Button>
                    <Button type="button" variant="ghost" onClick={() => setEnding(null)}>Cancel</Button>
                  </form>
                )}
              </li>
            ))}
            {q.data.customerHolds.map((h) => <li key={h.tenantId} className="py-3 text-sm"><span className="font-medium">{h.tenantName}</span> keeps the records of {n(h.customers)} customer{h.customers === 1 ? "" : "s"}.</li>)}
          </ul>
          <form className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[14rem_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); hold.mutate(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="hold-isp">ISP</Label>
              <select id="hold-isp" className={SELECT} value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                <option value="">Choose</option>
                {(isps.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="hold-why">Why?</Label><Input id="hold-why" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            <Button type="submit" disabled={!tenantId || reason.trim().length < 5 || hold.isPending}>Keep everything</Button>
          </form>
        </>
      )}
    </Card>
  );
}
