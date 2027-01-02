import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Circle } from "lucide-react";
import { toast } from "sonner";
import { Facts } from "@/components/tax/TaxDocuments";
import { TaxConsole } from "@/components/tax/TaxConsole";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { netportTax, platformTax, type PlatformTax, type StageCheck, type TaxIsp, type TaxStage } from "@/lib/tax-api";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";

const KEY = ["platform", "tax"];
const STAGES: { id: TaxStage; name: string; text: string }[] = [
  { id: "hidden", name: "Hidden", text: "Nobody outside NetPort can see it." },
  { id: "practice", name: "Practice", text: "A rehearsal with made-up payments. Nobody else sees it." },
  { id: "netport", name: "NetPort's own", text: "Tax invoices for what ISPs pay NetPort." },
  { id: "chosen", name: "Chosen ISPs", text: "Only the ISPs you allow, under ISPs." },
  { id: "all", name: "Every ISP", text: "Each ISP may set it up. It stays off until they do." },
];
const nameOf = (s: string | null) => STAGES.find((x) => x.id === s)?.name ?? s ?? "";
const n = (v: number) => v.toLocaleString("en-KE");

function Card({ title, text, action, children }: { title: string; text?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-border/60 bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64"><h2 className="font-semibold">{title}</h2>{text && <p className="text-sm text-muted-foreground">{text}</p>}</div>
        {action}
      </div>
      {children}
    </section>
  );
}

const useSave = <V,>(fn: (v: V) => Promise<PlatformTax>, after?: () => void, text = "Saved") => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => { qc.setQueryData(KEY, r); void qc.invalidateQueries({ queryKey: [netportTax.base] }); toast.success(text); after?.(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
};

/** Tax invoices: who may use them, NetPort's own, the rehearsal and the emergency stop. */
export default function PlatformTaxPage() {
  const owner = useAuth((s) => s.session?.platformRole ?? "owner") === "owner";
  const q = useQuery({ queryKey: KEY, queryFn: platformTax.overview, refetchInterval: (x) => (x.state.data?.runs.some((r) => r.status === "running") ? 3000 : false) });
  const d = q.data;
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Tax invoices (eTIMS)</h1>
        <p className="text-sm text-muted-foreground">KRA tax invoices for NetPort and its ISPs. You decide who sees them.</p>
      </header>
      {q.isLoading && <Skeleton className="h-96 rounded-xl" />}
      {q.isError && <div className="space-y-2 text-sm"><p className="text-danger">{errorMessage(q.error)}</p><Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button></div>}
      {d && (
        <>
          {d.paused && <Pause d={d} owner={owner} />}
          {d.waitingFirst.map((w) => <FirstInvoice key={w.sellerId} w={w} owner={owner} />)}
          <Tabs defaultValue="stage">
            <TabsList className="h-auto flex-wrap justify-start">
              <TabsTrigger value="stage">Who sees it</TabsTrigger>
              <TabsTrigger value="practice">Practice</TabsTrigger>
              <TabsTrigger value="netport">NetPort's own</TabsTrigger>
              <TabsTrigger value="isps">ISPs</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
            </TabsList>
            <TabsContent value="stage" className="mt-4 space-y-5"><Stage d={d} owner={owner} /><Proofs d={d} owner={owner} />{!d.paused && <Pause d={d} owner={owner} />}<Limit d={d} owner={owner} /></TabsContent>
            <TabsContent value="practice" className="mt-4"><Practice d={d} owner={owner} /></TabsContent>
            <TabsContent value="netport" className="mt-4">
              {d.netport ? <TaxConsole client={netportTax} canManage={owner} netport /> : <Card title="Not open yet" text="Move on to “NetPort's own” under Who sees it, after the practice run passed." />}
            </TabsContent>
            <TabsContent value="isps" className="mt-4"><Isps d={d} owner={owner} /></TabsContent>
            <TabsContent value="history" className="mt-4"><History d={d} /></TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}

function Checks({ checks }: { checks: StageCheck[] }) {
  return (
    <ul className="space-y-2 text-sm">
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-2">
          {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Ready" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-label="Not ready" />}
          <span className="min-w-0 break-words">{c.label}{c.detail && <span className="text-muted-foreground"> ({c.detail})</span>}</span>
        </li>
      ))}
    </ul>
  );
}

function Stage({ d, owner }: { d: PlatformTax; owner: boolean }) {
  const at = STAGES.findIndex((s) => s.id === d.stage);
  const next = STAGES[at + 1];
  const [to, setTo] = useState<TaxStage | null>(null);
  const [reason, setReason] = useState("");
  const [anyway, setAnyway] = useState(false);
  const close = () => { setTo(null); setReason(""); setAnyway(false); };
  const save = useSave(() => platformTax.setStage(to!, reason.trim(), anyway), close, "Changed");
  const forward = !!to && STAGES.findIndex((s) => s.id === to) > at;
  const missing = forward && to !== "hidden" ? d.checks[to as Exclude<TaxStage, "hidden">].filter((c) => !c.ok) : [];
  return (
    <Card title="Who sees tax invoices" text="One step at a time. You can always go back, and everything made so far is kept.">
      <ol className="grid gap-2 sm:grid-cols-5">
        {STAGES.map((s, i) => (
          <li key={s.id} aria-current={i === at ? "step" : undefined} className={cn("rounded-lg border p-3", i === at ? "border-primary ring-1 ring-primary" : "border-border", i > at && "opacity-70")}>
            <p className="text-sm font-semibold">{i + 1}. {s.name}</p>
            <p className="text-xs text-muted-foreground">{s.text}</p>
            {i === at && <p className="mt-1 text-xs font-medium text-primary">You are here</p>}
          </li>
        ))}
      </ol>
      {next && next.id !== "hidden" && (
        <div className="space-y-2"><h3 className="text-sm font-medium">Before “{next.name}”</h3><Checks checks={d.checks[next.id as Exclude<TaxStage, "hidden">]} /></div>
      )}
      {owner && (
        <div className="flex flex-wrap gap-2">
          {next && <Button onClick={() => setTo(next.id)}>Go on to “{next.name}”</Button>}
          {at > 0 && <Button variant="outline" onClick={() => setTo(STAGES[at - 1].id)}>Back to “{STAGES[at - 1].name}”</Button>}
          {at > 1 && <Button variant="ghost" onClick={() => setTo("hidden")}>Hide it from everyone</Button>}
        </div>
      )}
      <Dialog open={!!to} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change to “{nameOf(to)}”?</DialogTitle>
            <DialogDescription>{forward ? STAGES.find((s) => s.id === to)?.text : "Those who no longer see it stop sending at once. Their invoices are kept."}</DialogDescription>
          </DialogHeader>
          {missing.length > 0 && (
            <div className="space-y-3 rounded-lg bg-warning-soft p-3">
              <p className="flex items-center gap-2 text-sm font-medium text-warning"><AlertTriangle className="h-4 w-4" aria-hidden /> Not ready yet</p>
              <Checks checks={missing} />
              <div className="flex items-start gap-2"><Checkbox id="anyway" checked={anyway} onCheckedChange={(v) => setAnyway(v === true)} /><Label htmlFor="anyway" className="leading-snug">Go on without them. I take this on myself, and it is written down.</Label></div>
            </div>
          )}
          <div className="space-y-1.5"><Label htmlFor="stage-why">Why?</Label><Input id="stage-why" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <DialogFooter><Button disabled={reason.trim().length < 5 || (missing.length > 0 && !anyway) || save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending ? "Saving…" : "Change it"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Proofs({ d, owner }: { d: PlatformTax; owner: boolean }) {
  const all = Object.values(d.checks).flat().filter((c) => c.byHand);
  const [key, setKey] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const close = () => { setKey(null); setNote(""); };
  const save = useSave((ok: boolean) => platformTax.setProof(key!, ok, note.trim()), close);
  return (
    <Card title="What only you can confirm" text="NetPort cannot check these. Write down who said it and when.">
      <ul className="divide-y divide-border">
        {all.map((c) => (
          <li key={c.key} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 basis-60 text-sm"><Checks checks={[c]} /></div>
              {owner && key !== c.key && <Button size="sm" variant="outline" onClick={() => { setKey(c.key); setNote(""); }}>{c.ok ? "Change" : "Confirm"}</Button>}
            </div>
            {key === c.key && (
              <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(!c.ok); }}>
                <div className="min-w-0 flex-1 basis-60 space-y-1.5"><Label htmlFor="proof-note">{c.ok ? "Why is it no longer so?" : "Who confirmed it, and when?"}</Label><Input id="proof-note" autoFocus maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
                <Button type="submit" disabled={note.trim().length < 3 || save.isPending}>{c.ok ? "Take it back" : "Confirm"}</Button>
                <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Pause({ d, owner }: { d: PlatformTax; owner: boolean }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const save = useSave(() => platformTax.setPause(!d.paused, reason.trim()), () => { setAsking(false); setReason(""); });
  const word = d.paused ? "Start sending again" : "Stop sending for everyone";
  return (
    <Card
      title={d.paused ? "Sending is stopped for everyone" : "Emergency stop"}
      text={d.paused ? `Since ${d.pausedAt ? formatDate(d.pausedAt, { dateStyle: "medium", timeStyle: "short" }) : "now"}: ${d.pauseReason ?? ""}` : "Nothing goes to KRA until you start it again. Payments go on as always and no invoice is lost."}
      action={owner && !asking && <Button variant={d.paused ? "default" : "destructive"} onClick={() => setAsking(true)}>{word}</Button>}
    >
      {asking && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
          <div className="min-w-0 flex-1 basis-60 space-y-1.5"><Label htmlFor="pause-why">Why?</Label><Input id="pause-why" autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <Button type="submit" variant={d.paused ? "default" : "destructive"} disabled={reason.trim().length < 5 || save.isPending}>{word}</Button>
          <Button type="button" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
        </form>
      )}
    </Card>
  );
}

function Limit({ d, owner }: { d: PlatformTax; owner: boolean }) {
  const [v, setV] = useState(String(d.firstWeekLimit));
  const num = Number(v);
  const save = useSave(() => platformTax.setLimit(num));
  return (
    <Card title="First week" text="The most real invoices a new seller sends in a day, for its first 7 days. The rest wait for the next day.">
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        <div className="space-y-1.5"><Label htmlFor="tax-limit">Invoices a day</Label><Input id="tax-limit" className="w-32" inputMode="numeric" disabled={!owner} value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ""))} /></div>
        {owner && <Button type="submit" variant="outline" disabled={!num || num > 100_000 || num === d.firstWeekLimit || save.isPending}>Save</Button>}
      </form>
    </Card>
  );
}

function FirstInvoice({ w, owner }: { w: PlatformTax["waitingFirst"][number]; owner: boolean }) {
  const save = useSave(() => platformTax.approveFirst(w.sellerId), undefined, "It is on its way to KRA");
  return (
    <section className="space-y-4 rounded-xl border-2 border-warning/50 bg-card p-5">
      <div><h2 className="font-semibold">The first real invoice of {w.name}</h2><p className="text-sm text-muted-foreground">Check each line with their accountant. KRA keeps it for good. After your yes, the rest go by themselves.</p></div>
      <Facts d={w.document} />
      {owner && <Button disabled={save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending ? "Sending…" : "It is right, send it"}</Button>}
    </section>
  );
}

function Practice({ d, owner }: { d: PlatformTax; owner: boolean }) {
  const qc = useQueryClient();
  const run = useMutation({ mutationFn: platformTax.practice, onSuccess: () => qc.invalidateQueries({ queryKey: KEY }), onError: (e) => toast.error(errorMessage(e)) });
  const busy = run.isPending || d.runs.some((r) => r.status === "running");
  return (
    <Card
      title="Practice run"
      text="200 made-up payments with refunds, a KRA that stops answering and answers that get lost. At the end every payment must have exactly one invoice. No real customer, payment or KRA is touched."
      action={owner && <Button disabled={busy || d.stage === "hidden"} onClick={() => run.mutate()}>{busy ? "Running…" : "Run it"}</Button>}
    >
      {d.stage === "hidden" && <p className="text-sm">Go on to “Practice” first, under Who sees it.</p>}
      {d.runs.length === 0 ? d.stage !== "hidden" && <p className="text-sm text-muted-foreground">No run yet. It takes about a minute.</p> : (
        <ul className="divide-y divide-border">
          {d.runs.map((r, i) => (
            <li key={r.id} className="py-3">
              <details open={i === 0}>
                <summary className="cursor-pointer text-sm"><StatusBadge status="run" label={r.status === "passed" ? "Passed" : r.status === "failed" ? "Failed" : "Running"} tone={r.status === "passed" ? "success" : r.status === "failed" ? "danger" : "info"} /> <span className="ml-1">{formatDate(r.startedAt, { dateStyle: "medium", timeStyle: "short" })}, {n(r.payments)} payments, by {r.byName}</span></summary>
                <div className="mt-3"><Checks checks={r.results.map((x) => ({ ...x, byHand: false }))} /></div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Isps({ d, owner }: { d: PlatformTax; owner: boolean }) {
  const [find, setFind] = useState("");
  const [ask, setAsk] = useState<{ isp: TaxIsp; what: "allowed" | "exciseCleared" } | null>(null);
  const [reason, setReason] = useState("");
  const close = () => { setAsk(null); setReason(""); };
  const save = useSave(() => platformTax.setIsp(ask!.isp.tenantId, { [ask!.what]: !ask!.isp[ask!.what], reason: reason.trim() }), close);
  const rows = d.isps.filter((i) => i.name.toLowerCase().includes(find.trim().toLowerCase())).sort((a, b) => Number(b.allowed) - Number(a.allowed) || a.name.localeCompare(b.name));
  return (
    <Card title="ISPs" text={d.stage === "all" ? "Every ISP sees it." : d.stage === "chosen" ? "Only the ISPs marked Allowed see it." : "No ISP sees it at this stage. You can already choose who will be first."}>
      {d.isps.length > 8 && <Input type="search" aria-label="Find an ISP" placeholder="Find an ISP" value={find} onChange={(e) => setFind(e.target.value)} />}
      <ul className="divide-y divide-border">
        {rows.slice(0, 50).map((i) => (
          <li key={i.tenantId} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1 basis-60 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-medium">{i.name} {i.allowed && <StatusBadge status="isp" label="Allowed" tone="success" />}{i.mode !== "off" && <StatusBadge status="mode" label={i.mode === "automatic" ? "Automatic" : "By hand"} tone="info" />}</p>
              <p className="text-muted-foreground">{i.accepted || i.toFix || i.waiting ? `${n(i.accepted)} accepted, ${n(i.toFix)} to fix, ${n(i.waiting)} waiting` : "Nothing made yet"}{i.daysWithDifferences ? `, ${n(i.daysWithDifferences)} days with differences` : ""}</p>
              {i.problem && <p className="break-words text-danger">{i.problem}</p>}
            </div>
            {owner && (
              <div className="flex flex-wrap gap-2">
                {i.chargesExcise && <Button size="sm" variant="outline" onClick={() => setAsk({ isp: i, what: "exciseCleared" })}>{i.exciseCleared ? "Excise not clear" : "Excise is clear"}</Button>}
                <Button size="sm" variant="outline" onClick={() => setAsk({ isp: i, what: "allowed" })}>{i.allowed ? "Take away" : "Allow"}</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {rows.length > 50 && <p className="text-sm text-muted-foreground">50 of {n(rows.length)}. Use the search box for the rest.</p>}
      {!rows.length && <p className="text-sm text-muted-foreground">No ISP found.</p>}
      <Dialog open={!!ask} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{ask?.isp.name}</DialogTitle>
            <DialogDescription>
              {ask?.what === "exciseCleared" ? (ask.isp.exciseCleared ? "They can no longer start automatic invoices until excise duty is clear again." : "You checked with the provider how their excise duty goes on the invoice.") : ask?.isp.allowed ? "They no longer see tax invoices once the stage is “Chosen ISPs”. Sending stops and everything is kept." : "They see tax invoices at the stage “Chosen ISPs”. It stays off until they set it up."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5"><Label htmlFor="isp-why">Why?</Label><Input id="isp-why" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <DialogFooter><Button disabled={reason.trim().length < 5 || save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending ? "Saving…" : "Save"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

const WHAT: Record<PlatformTax["log"][number]["what"], string> = { stage: "Who sees it", pause: "Sending", isp: "ISP", proof: "Confirmed", limit: "First week", approval: "First invoice" };
function History({ d }: { d: PlatformTax }) {
  return (
    <Card title="History" text="Every change, kept for good.">
      {d.log.length === 0 ? <p className="text-sm text-muted-foreground">Nothing changed yet.</p> : (
        <ul className="divide-y divide-border text-sm">
          {d.log.map((l) => (
            <li key={l.id} className="py-3">
              <p className="break-words font-medium">{WHAT[l.what]}: {l.what === "stage" ? `${nameOf(l.from)} to ${nameOf(l.to)}` : l.to}</p>
              <p className="break-words text-muted-foreground">{formatDate(l.at, { dateStyle: "medium", timeStyle: "short" })}, {l.byName}: {l.reason}</p>
              {l.missing.length > 0 && <p className="break-words text-warning">Went on without: {l.missing.join("; ")}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
