import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Banknote, FileText, History, LifeBuoy, Loader2, MessageSquare, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { controlApi, type TimelineItem, type TimelineKind } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const KINDS: { value: TimelineKind; label: string; icon: typeof Banknote }[] = [
  { value: "payment", label: "Payments", icon: Banknote },
  { value: "invoice", label: "Invoices", icon: FileText },
  { value: "session", label: "Connections", icon: Wifi },
  { value: "ticket", label: "Tickets", icon: LifeBuoy },
  { value: "message", label: "Messages", icon: MessageSquare },
  { value: "change", label: "Changes", icon: History },
];
const ICON = Object.fromEntries(KINDS.map((k) => [k.value, k.icon])) as Record<TimelineKind, typeof Banknote>;

/** Audit actions read as sentences; anything unlisted is tidied up. */
const ACTIONS: Record<string, string> = {
  "customer.extend": "Extra time given",
  "customer.extend_requested": "Extra time requested (needs approval)",
  "customer.temporary_password": "Temporary portal password sent",
  "customer.extend_rejected": "Extra time request declined",
  "customer.password_link_sent": "Portal reset link sent",
  "credentials.reveal": "Service password viewed",
  "credentials.regenerate": "Service password regenerated",
  "credentials.set": "Service password changed",
  "customer.session_kicked": "Disconnected by staff",
  "customer.update": "Details edited",
  "customer.credit_adjust": "Credit adjusted",
};
const sentence = (s: string) => {
  const t = s.replace(/[._]/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
/** The feed replaces "_" with spaces in action names; map back before looking up. */
const titleFor = (i: TimelineItem) => (i.kind === "change" ? (ACTIONS[i.title.replace(/ /g, "_")] ?? sentence(i.title)) : i.title);
const toneClass = (tone: string) =>
  /^(success|paid|live|resolved|closed)$/.test(tone)
    ? "bg-success-soft text-success"
    : /^(failed|cancelled|expired|void|overdue)$/.test(tone)
      ? "bg-danger-soft text-danger"
      : "bg-muted text-muted-foreground";

/** Everything that happened to a customer in one feed, newest first (MASTER_PLAN §23). */
export function CustomerTimeline({ customerId }: { customerId: string }) {
  const [kinds, setKinds] = useState<TimelineKind[]>([]);
  const feed = useInfiniteQuery({
    queryKey: ["customer-timeline", customerId, kinds],
    queryFn: ({ pageParam }) => controlApi.timeline(customerId, { before: pageParam ?? undefined, kinds }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
  const items = feed.data?.pages.flatMap((p) => p.data) ?? [];
  const toggle = (k: TimelineKind) => setKinds((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k]));

  let lastDay = "";
  return (
    <section className="rounded-xl border bg-card p-5 shadow-xs" aria-labelledby="timeline-title">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 id="timeline-title" className="text-lg font-semibold">
          Timeline
        </h2>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show only">
          {KINDS.map((k) => (
            <button
              key={k.value}
              type="button"
              aria-pressed={kinds.includes(k.value)}
              onClick={() => toggle(k.value)}
              className={cn("rounded-full border px-2.5 py-1 text-xs", kinds.includes(k.value) ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>
      {feed.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : feed.error ? (
        <p className="text-sm text-danger">{errorMessage(feed.error)}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing here yet.</p>
      ) : (
        <ol className="space-y-1">
          {items.map((i) => {
            const Icon = ICON[i.kind] ?? History;
            const day = formatDate(i.at, { dateStyle: "full" });
            const header = day !== lastDay ? day : null;
            lastDay = day;
            return (
              <li key={`${i.kind}-${i.id}`}>
                {header && <p className="mb-1 mt-4 text-xs font-medium text-muted-foreground">{header}</p>}
                <div className="flex gap-3 rounded-md px-2 py-2 hover:bg-muted/40">
                  <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      {titleFor(i)}
                      {i.kind !== "change" && i.tone && i.tone !== "created" && (
                        <span className={cn("ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase", toneClass(i.tone))}>{i.tone.replace(/_/g, " ")}</span>
                      )}
                    </p>
                    {(i.detail || i.actor) && <p className="truncate text-xs text-muted-foreground">{[i.detail, i.actor ? `by ${i.actor}` : null].filter(Boolean).join(" · ")}</p>}
                  </div>
                  <time className="shrink-0 text-xs text-muted-foreground" dateTime={i.at}>
                    {formatDate(i.at, { timeStyle: "short" })}
                  </time>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {feed.hasNextPage && (
        <Button variant="ghost" size="sm" className="mt-3 w-full" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
          {feed.isFetchingNextPage && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Show older
        </Button>
      )}
    </section>
  );
}
