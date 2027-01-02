import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCheck, Download, Loader2, MessageSquare, RotateCcw, Search } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { downloadText, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { kesText, MESSAGES_KEY, messagesApi, type MessageFilters, type MessageResult, type MessageType, type SentMessage } from "@/lib/messages-api";
import { toast } from "@/hooks/use-toast";
import { Pager } from "./Pager";

const RESULT: Record<MessageResult, { label: string; tone: "success" | "info" | "warning" | "danger" | "neutral" }> = {
  waiting: { label: "Waiting", tone: "info" },
  sent: { label: "Sent", tone: "neutral" },
  delivered: { label: "Delivered", tone: "success" },
  not_delivered: { label: "Not delivered", tone: "danger" },
  no_balance: { label: "Not sent (no balance)", tone: "danger" },
  demo: { label: "Not sent (demo ISP)", tone: "neutral" },
  unsure: { label: "Not sure", tone: "warning" },
};
const TYPE: Record<MessageType, string> = { code: "Sign-in codes", notice: "Notices and receipts", broadcast: "Messages you sent", offer: "Offers", team: "To your team", other: "Other" };
const LIMIT = 25;

/** Sent messages; with `problems`, only those that did not arrive, ready to send again. */
export function MessageList({ problems = false }: { problems?: boolean }) {
  const { can } = useAdminPermissions();
  const mayResend = can("messages.resend");
  const [typed, setTyped] = useState("");
  const [filters, setFilters] = useState<MessageFilters>({});
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<string[]>([]);
  const [asking, setAsking] = useState<string[] | null>(null);
  const set = (f: Partial<MessageFilters>) => {
    setFilters((cur) => ({ ...cur, ...f }));
    setPage(1);
    setPicked([]);
  };
  useEffect(() => {
    const search = typed.trim().length >= 2 ? typed.trim() : undefined;
    const t = window.setTimeout(() => setFilters((cur) => (cur.search === search ? cur : (setPage(1), setPicked([]), { ...cur, search }))), 300);
    return () => window.clearTimeout(t);
  }, [typed]);

  const query: MessageFilters = { ...filters, result: filters.result ?? (problems ? "problem" : undefined) };
  const q = useQuery({ queryKey: [...MESSAGES_KEY, "list", query, page], queryFn: () => messagesApi.page({ ...query, page, limit: LIMIT }), placeholderData: keepPreviousData });
  const csv = useMutation({
    mutationFn: () => messagesApi.exportCsv(query),
    onSuccess: (text) => downloadText("messages.csv", text),
    onError: (e) => toast({ title: "Could not make the file", description: errorMessage(e), variant: "destructive" }),
  });
  const rows = q.data?.data ?? [];
  const sendable = problems && mayResend ? rows.filter((r) => r.canResend).map((r) => r.id) : [];
  const filtered = Object.values(filters).some(Boolean);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <div className="col-span-2">
          <Label htmlFor="msg-search">Customer or phone</Label>
          <div className="relative mt-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input id="msg-search" className="pl-9" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, account or 0712…" />
          </div>
        </div>
        <Pick label="Type" value={filters.type} all="All types" options={Object.entries(TYPE)} onChange={(v) => set({ type: v as MessageType | undefined })} />
        {problems ? (
          <Pick label="What happened" value={filters.result} all="All problems" options={(["not_delivered", "no_balance", "unsure"] as const).map((r) => [r, RESULT[r].label])} onChange={(v) => set({ result: v as MessageResult | undefined })} />
        ) : (
          <Pick label="Result" value={filters.result} all="All results" options={Object.entries(RESULT).map(([k, v]) => [k, v.label])} onChange={(v) => set({ result: v as MessageResult | undefined })} />
        )}
        <div>
          <Label htmlFor="msg-from">From</Label>
          <Input id="msg-from" type="date" className="mt-1" max={filters.to} value={filters.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} />
        </div>
        <div>
          <Label htmlFor="msg-to">To</Label>
          <Input id="msg-to" type="date" className="mt-1" min={filters.from} value={filters.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} />
        </div>
        {!problems && <Pick label="Sent by" value={filters.channel} all="SMS and email" options={[["sms", "SMS"], ["email", "Email"]]} onChange={(v) => set({ channel: v as "sms" | "email" | undefined })} />}
        <div className="flex items-end">
          <Button variant="outline" className="w-full" disabled={csv.isPending || rows.length === 0} onClick={() => csv.mutate()}>
            {csv.isPending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1 h-4 w-4" aria-hidden />} Download
          </Button>
        </div>
      </div>

      {sendable.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={sendable.every((id) => picked.includes(id))} onCheckedChange={(v) => setPicked(v ? sendable : [])} />
            Choose all {sendable.length} on this page that can be sent again
          </label>
          <Button size="sm" disabled={picked.length === 0} onClick={() => setAsking(picked)}>
            <RotateCcw className="mr-1 h-4 w-4" aria-hidden /> Send {picked.length || ""} again
          </Button>
        </div>
      )}

      {q.isLoading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading messages">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 w-full rounded-xl" />)}</div>
      ) : q.isError ? (
        <EmptyState title="Could not load the messages" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />
      ) : rows.length === 0 ? (
        problems && !filtered ? (
          <EmptyState icon={CheckCheck} title="Nothing to fix" description="Messages that did not arrive show here, with the reason, so you can send them again." />
        ) : (
          <EmptyState icon={MessageSquare} title={filtered ? "No messages match" : "No messages yet"} description={filtered ? "Try another name, date or result." : "Receipts, reminders and the messages you send show here."} />
        )
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label={problems ? "Messages that did not arrive" : "Sent messages"}>
          {rows.map((m) => (
            <Row
              key={m.id}
              m={m}
              picked={sendable.includes(m.id) ? picked.includes(m.id) : undefined}
              onPick={(on) => setPicked((cur) => (on ? [...cur, m.id] : cur.filter((id) => id !== m.id)))}
              onResend={mayResend && m.canResend ? () => setAsking([m.id]) : undefined}
            />
          ))}
        </ul>
      )}
      {q.data && <Pager meta={q.data.meta} onPage={(p) => { setPage(p); setPicked([]); }} />}
      {asking && <ResendDialog ids={asking} onClose={(done) => { setAsking(null); if (done) setPicked([]); }} />}
    </div>
  );
}

function Pick({ label, value, all, options, onChange }: { label: string; value?: string; all: string; options: [string, string][]; onChange: (v: string | undefined) => void }) {
  const id = `msg-${label.toLowerCase().replace(/\s/g, "-")}`;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Select value={value ?? "all"} onValueChange={(v) => onChange(v === "all" ? undefined : v)}>
        <SelectTrigger id={id} className="mt-1"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{all}</SelectItem>
          {options.map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function Row({ m, picked, onPick, onResend }: { m: SentMessage; picked?: boolean; onPick: (on: boolean) => void; onResend?: () => void }) {
  const { can } = useAdminPermissions();
  const r = RESULT[m.result];
  const who = m.customer?.name ?? m.toMasked;
  return (
    <li className="flex gap-3 p-4">
      {picked !== undefined && <Checkbox className="mt-1" checked={picked} onCheckedChange={(v) => onPick(!!v)} aria-label={`Choose the message to ${who}`} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {m.customer && can("customers.view") ? <Link to={`/admin/customers/${m.customer.id}`} className="font-medium hover:underline">{who}</Link> : <span className="font-medium">{who}</span>}
          <StatusBadge status={m.result} label={r.label} tone={r.tone} />
          {m.resentAt && <span className="text-xs text-muted-foreground">Sent again</span>}
          {m.resendOfId && <span className="text-xs text-muted-foreground">Second try</span>}
        </div>
        <p className="mt-1 break-words text-sm text-muted-foreground">
          {m.text ?? <i>{m.type === "code" ? "Sign-in code (hidden)" : m.hidden ? "Private text (hidden)" : m.channel === "email" ? "Email (the text is not kept)" : "The text is no longer kept"}</i>}
        </p>
        {m.reason && <p className="mt-1 text-sm text-danger" title={m.error ?? undefined}>{m.reason}</p>}
        <p className="mt-1 text-xs text-muted-foreground">
          {[formatDate(m.createdAt, { dateStyle: "medium", timeStyle: "short" }), m.customer ? m.toMasked : null, m.channel === "email" ? "Email" : TYPE[m.type], m.costKes !== null ? kesText(m.costKes) : m.ownGateway ? "Your own gateway" : null, m.parts > 1 ? `as long as ${m.parts} SMS` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {onResend && (
        <Button size="sm" variant="outline" className="shrink-0 self-start" onClick={onResend} aria-label={`Send the message to ${who} again`}>
          <RotateCcw className="h-4 w-4 sm:mr-1" aria-hidden /> <span className="hidden sm:inline">Send again</span>
        </Button>
      )}
    </li>
  );
}

function ResendDialog({ ids, onClose }: { ids: string[]; onClose: (done: boolean) => void }) {
  const qc = useQueryClient();
  const pre = useQuery({ queryKey: [...MESSAGES_KEY, "resend", ids], queryFn: () => messagesApi.previewResend(ids), gcTime: 0, retry: false });
  const go = useMutation({
    mutationFn: () => messagesApi.resend(ids),
    onSuccess: (r) => {
      toast({
        title: r.queued ? `${r.queued} message${r.queued === 1 ? " is" : "s are"} on the way` : "Nothing was sent",
        description: r.refused.length ? `${r.refused.length} not sent: ${r.refused[0].reason}` : undefined,
        variant: r.queued ? undefined : "destructive",
      });
      void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
      onClose(true);
    },
    onError: (e) => toast({ title: "Nothing was sent", description: errorMessage(e), variant: "destructive" }),
  });
  const p = pre.data;
  return (
    <AlertDialog open onOpenChange={(o) => !o && !go.isPending && onClose(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{p ? `Send ${p.messages} message${p.messages === 1 ? "" : "s"} again?` : "Send again?"}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              {pre.isLoading && <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Working out the cost</p>}
              {pre.isError && <p className="text-danger">{errorMessage(pre.error)}</p>}
              {p && p.messages > 0 && <p>{p.costKes > 0 ? <>This costs <b className="text-foreground">{kesText(p.costKes)}</b>, taken from your message balance.</> : "NetPort charges nothing for this."} It goes to the phone number each customer has now.</p>}
              {p && p.mayArriveTwice > 0 && <p className="text-warning">{p.mayArriveTwice === 1 ? "One message" : `${p.mayArriveTwice} messages`} may have arrived already, so some people can get it twice.</p>}
              {p && !p.enough ? <p className="text-danger">Your balance is too low. Top up first.</p> : p?.balanceWarning && <p className="text-warning">{p.balanceWarning}</p>}
              {p && p.refused.length > 0 && (
                <div>
                  <p>{p.refused.length} cannot be sent again:</p>
                  <ul className="list-disc pl-5">{[...new Set(p.refused.map((r) => r.reason))].map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={go.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={!p || !p.messages || !p.enough || go.isPending} onClick={(e) => { e.preventDefault(); go.mutate(); }}>
            {go.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden />} Send again
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
