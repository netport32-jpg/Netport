import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lightbulb } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { platformApi } from "@/lib/platform-api";
import { FEEDBACK_KIND_LABEL, FEEDBACK_STATUS_LABEL, type FeedbackKind, type FeedbackStatus, type NetportFeedback } from "@/lib/platform-types";

const STATUSES = Object.keys(FEEDBACK_STATUS_LABEL) as FeedbackStatus[];

/** ISP feedback: ideas and problems from ISPs. Answer, mark planned or done; the writer is emailed. */
export default function PlatformFeedbackPage() {
  const [status, setStatus] = useState<FeedbackStatus | "all">("new");
  const [kind, setKind] = useState<FeedbackKind | "all">("all");
  const q = useQuery({
    queryKey: ["plat", "feedback", status, kind],
    queryFn: () => platformApi.listFeedback({ status: status === "all" ? undefined : status, kind: kind === "all" ? undefined : kind }),
  });

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">ISP feedback</h1>
        <p className="text-sm text-muted-foreground">Ideas and problems ISPs send from their console. When you change the status or reply, the person who wrote it gets an email.</p>
      </header>
      <div className="flex flex-wrap gap-2">
        {(["all", ...STATUSES] as const).map((s) => (
          <Button key={s} size="sm" variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)}>
            {s === "all" ? "All" : FEEDBACK_STATUS_LABEL[s]}
            {s !== "all" && q.data?.counts[s] ? <span className="ml-1.5 rounded-full bg-background/30 px-1.5 text-[11px]">{q.data.counts[s]}</span> : null}
          </Button>
        ))}
        <Select value={kind} onValueChange={(v) => setKind(v as FeedbackKind | "all")}>
          <SelectTrigger className="h-9 w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All kinds</SelectItem>
            {(Object.keys(FEEDBACK_KIND_LABEL) as FeedbackKind[]).map((k) => (
              <SelectItem key={k} value={k}>
                {FEEDBACK_KIND_LABEL[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {q.isLoading ? (
        <Skeleton className="h-48 w-full rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Couldn't load feedback" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : !q.data?.data.length ? (
        <EmptyState icon={Lightbulb} title="Nothing here" description="Feedback from ISPs shows up here." />
      ) : (
        <div className="space-y-3">
          {q.data.data.map((f) => (
            <FeedbackItem key={f.id} f={f} />
          ))}
        </div>
      )}
    </div>
  );
}

function FeedbackItem({ f }: { f: NetportFeedback }) {
  const qc = useQueryClient();
  const [reply, setReply] = useState(f.reply ?? "");
  const save = useMutation({
    mutationFn: (patch: { status?: FeedbackStatus; reply?: string | null }) => platformApi.respondFeedback(f.id, patch),
    onSuccess: () => {
      toast({ title: "Saved", description: "They'll get an email." });
      void qc.invalidateQueries({ queryKey: ["plat", "feedback"] });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <article className="rounded-xl border border-border/60 bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">
            <span className={cn("font-semibold", f.kind === "problem" ? "text-danger" : f.kind === "praise" ? "text-success" : "text-primary")}>{FEEDBACK_KIND_LABEL[f.kind]}</span> · {f.area} ·{" "}
            {f.tenantName} · {f.staffName} · {formatDate(f.createdAt)}
          </p>
          <h3 className="mt-0.5 font-semibold">{f.title}</h3>
        </div>
        <Select value={f.status} onValueChange={(v) => save.mutate({ status: v as FeedbackStatus })}>
          <SelectTrigger className="h-8 w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {FEEDBACK_STATUS_LABEL[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="mt-2 whitespace-pre-wrap text-sm">{f.body}</p>
      {f.page && <p className="mt-1 text-xs text-muted-foreground">Written on {f.page}</p>}
      <div className="mt-3 grid gap-2">
        <Textarea rows={2} value={reply} maxLength={4000} placeholder="Reply to them (optional)" onChange={(e) => setReply(e.target.value)} />
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={save.isPending || reply === (f.reply ?? "")} onClick={() => save.mutate({ reply: reply.trim() || null })}>
            Send reply
          </Button>
          {f.repliedAt && <span className="text-xs text-muted-foreground">Last reply by {f.repliedByName} on {formatDate(f.repliedAt)}</span>}
        </div>
      </div>
    </article>
  );
}
