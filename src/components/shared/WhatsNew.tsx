import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Megaphone, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/hooks/use-toast";
import { toast as notify } from "sonner";
import { useNavigate } from "react-router-dom";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { whatsNewApi, whatsNewQuery, type ReleaseNote } from "@/lib/s10-api";

const IMPACT = { money: "Changes how money works", routers: "Changes how routers work" } as const;

const TOASTED = "netport:whats-new:toasted";

/** Header button with the unread count; a new release also pops a notice once per device. */
export function WhatsNewButton({ to }: { to: string }) {
  // Checks again every 15 minutes, so a release shipped while the console is open is announced.
  const { data } = useQuery({ ...whatsNewQuery, refetchInterval: 15 * 60_000 });
  const navigate = useNavigate();
  const n = data?.unread ?? 0;
  const newest = data?.notes.find((x) => x.isNew);
  useEffect(() => {
    if (!newest) return;
    try {
      if (localStorage.getItem(TOASTED) === newest.id) return;
      localStorage.setItem(TOASTED, newest.id);
    } catch {
      return; // storage blocked: the badge still shows
    }
    notify(`New in NetPort: ${newest.title}`, {
      duration: 12_000,
      action: { label: "See what's new", onClick: () => navigate(to) },
    });
  }, [newest, navigate, to]);
  return (
    <Button variant="ghost" size="icon" asChild className="relative">
      <Link to={to} aria-label={n ? `What's new: ${n} unread` : "What's new"} title="What's new">
        <Sparkles className="h-4 w-4" />
        {n > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground" aria-hidden>
            {n > 9 ? "9+" : n}
          </span>
        )}
      </Link>
    </Button>
  );
}

/** Stays until the notes are opened: only for changes to money or routers. */
export function WhatsNewBanner({ to }: { to: string }) {
  const { data } = useQuery(whatsNewQuery);
  const note = data?.notes.find((n) => n.isNew && n.impact);
  if (!note) return null;
  return (
    <div className="flex items-start gap-2 border-b border-primary/20 bg-primary-soft px-4 py-2 text-sm text-foreground">
      <Megaphone className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <p>
        {note.title}.{" "}
        <Link to={to} className="font-semibold text-primary underline underline-offset-2">
          See what changed
        </Link>
      </p>
    </div>
  );
}

export default function WhatsNewPage() {
  const qc = useQueryClient();
  const q = useQuery(whatsNewQuery);
  // What was unread when the page opened keeps its "New" label while the person reads.
  const [fresh, setFresh] = useState<Set<string> | null>(null);

  useEffect(() => {
    if (!q.data || fresh) return;
    const ids = new Set(q.data.notes.filter((n) => n.isNew).map((n) => n.id));
    setFresh(ids);
    if (ids.size) void whatsNewApi.seen().then(() => qc.invalidateQueries({ queryKey: ["whats-new"] }), () => undefined);
  }, [q.data, fresh, qc]);

  const digest = useMutation({
    mutationFn: whatsNewApi.setDigest,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["whats-new"] }),
    onError: (e) => toast({ title: "Could not save", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">What's new</h1>
        {q.data && q.data.digest !== null && (
          <div className="flex items-center gap-2">
            <Switch id="digest" checked={q.data.digest} disabled={digest.isPending} onCheckedChange={(v) => digest.mutate(v)} />
            <Label htmlFor="digest" className="text-sm font-normal">
              Email me a monthly summary
            </Label>
          </div>
        )}
      </header>

      {q.isLoading ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Could not load the notes" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : (
        <ol className="space-y-4">
          {q.data!.notes.map((n) => (
            <Note key={n.id} note={n} fresh={fresh?.has(n.id) ?? n.isNew} />
          ))}
        </ol>
      )}
    </div>
  );
}

function Note({ note, fresh }: { note: ReleaseNote; fresh: boolean }) {
  return (
    <li className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <time dateTime={note.date}>{formatDate(note.date)}</time>
        {fresh && <span className="rounded bg-primary px-1.5 py-0.5 text-[11px] font-medium text-primary-foreground">New</span>}
        {note.impact && <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[11px] font-medium text-warning">{IMPACT[note.impact]}</span>}
      </p>
      <h2 className="mt-1 text-base font-semibold">{note.title}</h2>
      <ul className="mt-3 space-y-2 text-sm">
        {note.items.map((i) => (
          <li key={i.text}>
            {i.text}{" "}
            {i.link && (
              <Link to={i.link} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                Open <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}
