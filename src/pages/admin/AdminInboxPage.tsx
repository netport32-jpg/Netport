import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, Bot, CheckCircle2, Hand, Loader2, MessageCircle, Search, Send, Smartphone, Undo2, UserRound, Wrench, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { inboxApi, type ConversationDetail, type ConversationStatus, type ConversationSummary, type InboxView } from "@/lib/s9-api";
import { cn } from "@/lib/utils";

const STATUS: Record<ConversationStatus, { tone: StatusTone; label: string }> = {
  agent: { tone: "info", label: "Assistant" },
  waiting: { tone: "warning", label: "Needs a person" },
  human: { tone: "primary", label: "With staff" },
  closed: { tone: "neutral", label: "Closed" },
};

const VIEWS: { id: InboxView; label: string }[] = [
  { id: "waiting", label: "Needs a person" },
  { id: "mine", label: "Mine" },
  { id: "open", label: "All open" },
  { id: "closed", label: "Closed" },
];

const who = (c: ConversationSummary) => c.customerName ?? c.waName ?? (c.waPhone ? `+${c.waPhone}` : "Unknown");
const at = (iso: string) => new Date(iso).toLocaleString("en-KE", { timeZone: "Africa/Nairobi", dateStyle: "medium", timeStyle: "short" });

/** Replies staff type all day; picking one fills the box so it can be edited before sending. */
const QUICK_REPLIES: { label: string; text: string }[] = [
  { label: "Looking into it", text: "Thanks for your patience. I'm looking into this now and will reply here shortly." },
  { label: "Restart the router", text: "Please unplug your router for 10 seconds, plug it back in, wait 2 minutes, then tell me if it works." },
  { label: "Ninashughulikia", text: "Asante kwa kusubiri. Ninashughulikia sasa, nitakujibu hapa hivi karibuni." },
  { label: "Washa router upya", text: "Tafadhali chomoa router kwa sekunde 10, irudishe, subiri dakika 2, kisha uniambie kama inafanya kazi." },
  { label: "All fixed?", text: "That should be fixed now. Is everything working on your side?" },
];

/** Minutes after which a waiting customer is shown as late. */
const LATE_AFTER_MIN = 15;

function WaitTime({ since }: { since: string }) {
  const min = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 60_000));
  const text = min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} d`;
  return <span className={cn("shrink-0 text-[11px] font-medium num", min >= LATE_AFTER_MIN ? "text-danger" : "text-muted-foreground")}>Waiting {text}</span>;
}

/** Human console for WhatsApp and in-app chats (§9.3): take over, reply, hand back, close. */
export default function AdminInboxPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [view, setView] = useState<InboxView>("waiting");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const list = useQuery({
    queryKey: ["inbox", view, q],
    queryFn: () => inboxApi.list(view, q),
    refetchInterval: 8_000,
    placeholderData: keepPreviousData,
  });
  const counts = list.data?.counts ?? {};

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
          <p className="text-sm text-muted-foreground">WhatsApp and app chats. The assistant answers first; anything it hands over waits here.</p>
        </div>
        <Button variant="outline" asChild><Link to="/admin/assistant">Assistant settings</Link></Button>
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(280px,360px)_1fr]">
        <section className={cn("flex min-h-[60vh] flex-col rounded-xl border border-border bg-card", id && "hidden lg:flex")} aria-label="Conversations">
          <div className="space-y-3 border-b border-border p-3">
            <Tabs value={view} onValueChange={(v) => setView(v as InboxView)}>
              <TabsList className="grid w-full grid-cols-4">
                {VIEWS.map((v) => (
                  <TabsTrigger key={v.id} value={v.id} className="px-1 text-xs">
                    {v.label}
                    {v.id === "waiting" && counts.waiting ? <span className="ml-1 rounded-full bg-warning px-1.5 text-[10px] text-warning-foreground">{counts.waiting}</span> : null}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, account or phone" className="pl-9" aria-label="Search conversations" />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {list.isLoading ? (
              <div className="space-y-2 p-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
            ) : list.error ? (
              <div className="p-3"><Alert variant="destructive"><AlertDescription>{errorMessage(list.error)}</AlertDescription></Alert></div>
            ) : !list.data?.data.length ? (
              <EmptyState icon={MessageCircle} title={view === "waiting" ? "Nobody is waiting" : "No conversations"} description={view === "waiting" ? "Chats the assistant hands over appear here." : "Try another view."} className="m-3 border-0" />
            ) : (
              <ul className="divide-y divide-border">
                {list.data.data.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => navigate(`/admin/inbox/${c.id}`)}
                      className={cn("flex w-full gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none", c.id === id && "bg-muted")}
                    >
                      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                        {c.channel === "whatsapp" ? <MessageCircle className="h-4 w-4" /> : <Smartphone className="h-4 w-4" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold">{who(c)}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(c.lastMessageAt)}</span>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {c.lastAuthor === "agent" ? "Assistant: " : c.lastAuthor === "staff" ? "Team: " : ""}
                          {c.lastMessage ?? ""}
                        </span>
                        <span className="mt-1 flex items-center gap-1.5">
                          <StatusBadge status={c.status} tone={STATUS[c.status].tone} label={STATUS[c.status].label} />
                          {c.status === "waiting" && c.handoffAt && <WaitTime since={c.handoffAt} />}
                          {c.status === "waiting" && c.handoffReason && <span className="truncate text-[11px] text-muted-foreground">{c.handoffReason}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className={cn("min-h-[60vh] rounded-xl border border-border bg-card", !id && "hidden lg:block")}>
          {id ? (
            <ConversationPane id={id} onBack={() => navigate("/admin/inbox")} />
          ) : (
            <div className="grid h-full min-h-[60vh] place-items-center p-6 text-center text-sm text-muted-foreground">Pick a conversation to read it.</div>
          )}
        </section>
      </div>
    </div>
  );
}

function ConversationPane({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient();
  const { can, session } = useAdminPermissions();
  const canReply = can("inbox.reply");
  const myId = session?.user.id;
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  const conv = useQuery({ queryKey: ["inbox-conv", id], queryFn: () => inboxApi.get(id), refetchInterval: 5_000 });
  const c = conv.data;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [c?.messages.length]);

  const done = (data: ConversationDetail) => {
    qc.setQueryData(["inbox-conv", id], data);
    void qc.invalidateQueries({ queryKey: ["inbox"] });
  };
  const onError = (err: unknown) => toast.error(errorMessage(err));
  const take = useMutation({ mutationFn: () => inboxApi.take(id), onSuccess: done, onError });
  const release = useMutation({ mutationFn: () => inboxApi.release(id), onSuccess: (d) => (done(d), toast.success("Handed back to the assistant")), onError });
  const close = useMutation({ mutationFn: () => inboxApi.close(id), onSuccess: (d) => (done(d), toast.success("Conversation closed")), onError });
  const reply = useMutation({
    mutationFn: (body: string) => inboxApi.reply(id, body),
    onSuccess: (d) => {
      done(d);
      setDraft("");
    },
    onError,
  });

  if (conv.isLoading) return <div className="space-y-3 p-5">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>;
  if (conv.error || !c) return <div className="p-5"><Alert variant="destructive"><AlertDescription>{errorMessage(conv.error, "Conversation not found.")}</AlertDescription></Alert></div>;

  const closed = c.status === "closed";
  const windowClosed = c.replyWindowEndsAt ? new Date(c.replyWindowEndsAt) < new Date() : false;
  const mine = c.status === "human" && c.assigneeId === myId;

  return (
    <div className="flex h-full max-h-[calc(100dvh-10rem)] min-h-[60vh] flex-col">
      <div className="flex flex-wrap items-start gap-3 border-b border-border p-4">
        <Button variant="ghost" size="icon" className="lg:hidden" onClick={onBack} aria-label="Back to list"><ArrowLeft className="h-5 w-5" /></Button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold">{who(c)}</h2>
            <StatusBadge status={c.status} tone={STATUS[c.status].tone} label={STATUS[c.status].label} />
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {c.channel === "whatsapp" ? "WhatsApp" : "App"}
            {c.waPhone ? ` · +${c.waPhone}` : ""}
            {c.accountNumber ? ` · ${c.accountNumber}` : " · not verified"}
            {c.identifiedBy ? ` (verified by ${c.identifiedBy === "otp" ? "SMS code" : c.identifiedBy === "phone" ? "WhatsApp number" : "app sign-in"})` : ""}
            {c.assigneeName ? ` · ${c.assigneeName}` : ""}
          </p>
          {c.handoffReason && c.status !== "agent" && <p className="mt-1 text-xs text-warning">Handed over: {c.handoffReason}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {c.customerId && <Button variant="outline" size="sm" asChild><Link to={`/admin/customers/${c.customerId}`}>Customer</Link></Button>}
          {canReply && !closed && !mine && (
            <Button size="sm" onClick={() => take.mutate()} disabled={take.isPending}><Hand className="mr-1.5 h-4 w-4" />Take over</Button>
          )}
          {canReply && !closed && c.status !== "agent" && (
            <Button variant="outline" size="sm" onClick={() => release.mutate()} disabled={release.isPending}><Undo2 className="mr-1.5 h-4 w-4" />Hand back</Button>
          )}
          {canReply && !closed && (
            <Button variant="ghost" size="sm" onClick={() => close.mutate()} disabled={close.isPending}><CheckCircle2 className="mr-1.5 h-4 w-4" />Close</Button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-label="Transcript">
        {c.messages.map((m) => {
          if (m.author === "event") {
            return <p key={m.id} className="text-center text-xs text-muted-foreground">{m.body} · {relativeTime(m.createdAt)}</p>;
          }
          const fromCustomer = m.author === "customer";
          return (
            <div key={m.id} className={cn("flex gap-2", fromCustomer ? "justify-start" : "justify-end")}>
              {fromCustomer && <span className="mt-1 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden><UserRound className="h-4 w-4" /></span>}
              <div className={cn("max-w-[78%] rounded-2xl px-3.5 py-2 text-sm", fromCustomer ? "rounded-bl-sm bg-muted" : m.author === "staff" ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-br-sm border border-border bg-background")}>
                <p className={cn("mb-0.5 flex items-center gap-1 text-xs font-medium", m.author === "staff" ? "text-primary-foreground/80" : "text-muted-foreground")}>
                  {m.author === "agent" && <Bot className="h-3 w-3" />}
                  {fromCustomer ? who(c) : m.author === "agent" ? "Assistant" : (m.staffName ?? "Staff")}
                </p>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
                {m.actions.length > 0 && (
                  <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">
                    {m.actions.map((a, i) => (
                      <li key={i} className="flex items-start gap-1.5 text-xs text-muted-foreground">
                        {a.ok ? <Wrench className="mt-0.5 h-3 w-3 shrink-0" /> : <XCircle className="mt-0.5 h-3 w-3 shrink-0 text-danger" />}
                        <span>{a.summary}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className={cn("mt-1 text-right text-[11px]", m.author === "staff" ? "text-primary-foreground/70" : "text-muted-foreground")} title={at(m.createdAt)}>
                  {relativeTime(m.createdAt)}
                  {m.deliveryStatus && m.author !== "customer" ? ` · ${m.deliveryStatus}` : ""}
                </p>
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      {canReply && !closed && (
        <form
          className="border-t border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) reply.mutate(draft.trim());
          }}
        >
          {windowClosed ? (
            <p className="text-sm text-muted-foreground">WhatsApp only allows replies within 24 hours of the customer's last message. Call or text them instead.</p>
          ) : (
            <>
            <div className="mb-2 flex gap-1.5 overflow-x-auto" aria-label="Quick replies">
              {QUICK_REPLIES.map((r) => (
                <Button key={r.label} type="button" variant="outline" size="sm" className="h-7 shrink-0 text-xs" onClick={() => setDraft(r.text)}>{r.label}</Button>
              ))}
            </div>
            <div className="flex items-end gap-2">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value.slice(0, 4000))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && draft.trim()) reply.mutate(draft.trim());
                }}
                rows={2}
                placeholder={c.status === "agent" ? "Replying takes the chat over from the assistant" : "Write a reply (Ctrl+Enter to send)"}
                aria-label="Reply"
              />
              <Button type="submit" size="icon" className="h-11 w-11 shrink-0" disabled={!draft.trim() || reply.isPending} aria-label="Send reply">
                {reply.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
            </>
          )}
        </form>
      )}
    </div>
  );
}
