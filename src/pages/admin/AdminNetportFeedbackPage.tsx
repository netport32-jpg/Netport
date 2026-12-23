import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lightbulb, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { netportFeedbackApi } from "@/lib/netport-feedback-api";
import { FEEDBACK_AREAS, FEEDBACK_KIND_LABEL, FEEDBACK_STATUS_LABEL, type FeedbackKind, type FeedbackStatus } from "@/lib/platform-types";
import { useAuth } from "@/stores/auth";

const TONE: Record<FeedbackStatus, "info" | "warning" | "success" | "danger"> = { new: "info", planned: "warning", in_progress: "warning", done: "success", declined: "danger" };
const KIND_HINT: Record<FeedbackKind, string> = {
  idea: "Something NetPort could add or do better",
  problem: "Something that doesn't work as it should",
  praise: "Something that works well for you",
};

/**
 * Your NetPort account → Ideas for NetPort. This is feedback from the ISP to NetPort, not from
 * the ISP's customers (that is Support → Reviews & feedback). NetPort replies here and by email.
 */
export default function AdminNetportFeedbackPage() {
  const qc = useQueryClient();
  const isSupportVisit = !!useAuth((s) => s.session?.support);
  const list = useQuery({ queryKey: ["netport-feedback"], queryFn: netportFeedbackApi.list });
  // Opened from a help button on another page (e.g. the map): area and page come pre-filled.
  const [params] = useSearchParams();
  const fromArea = (FEEDBACK_AREAS as readonly string[]).includes(params.get("area") ?? "") ? params.get("area")! : "";
  const fromPage = params.get("from")?.startsWith("/admin") ? params.get("from")! : null;
  const blank = { kind: "idea" as FeedbackKind, area: "", title: "", body: "" };
  const [v, setV] = useState({ ...blank, area: fromArea });
  const send = useMutation({
    mutationFn: () => netportFeedbackApi.create({ ...v, page: fromPage }),
    onSuccess: () => {
      toast({ title: "Sent to NetPort", description: "Thank you. You'll get an email when they reply or plan it." });
      setV(blank);
      void qc.invalidateQueries({ queryKey: ["netport-feedback"] });
    },
    onError: (e) => toast({ title: "Couldn't send", description: errorMessage(e), variant: "destructive" }),
  });
  const ready = v.area && v.title.trim().length >= 4 && v.body.trim().length >= 10;

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Ideas for NetPort</h1>
        <p className="text-sm text-muted-foreground">
          Tell the NetPort team what to improve, what's broken, or what works well. Your customers' reviews are under Support → Reviews & feedback.
        </p>
      </header>

      <section className="space-y-4 rounded-xl border border-border bg-card p-5">
        <div className="grid gap-3 sm:grid-cols-3">
          {(Object.keys(FEEDBACK_KIND_LABEL) as FeedbackKind[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={v.kind === k}
              onClick={() => setV({ ...v, kind: k })}
              className={`rounded-lg border p-3 text-left text-sm transition-colors ${v.kind === k ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-primary/50"}`}
            >
              <p className="font-semibold">{FEEDBACK_KIND_LABEL[k]}</p>
              <p className="text-xs text-muted-foreground">{KIND_HINT[k]}</p>
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label>Which part of NetPort?</Label>
            <Select value={v.area} onValueChange={(area) => setV({ ...v, area })}>
              <SelectTrigger>
                <SelectValue placeholder="Choose…" />
              </SelectTrigger>
              <SelectContent>
                {FEEDBACK_AREAS.map((a) => (
                  <SelectItem key={a} value={a}>
                    {a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="fb-title">In one line</Label>
            <Input id="fb-title" maxLength={120} value={v.title} placeholder="e.g. Let customers pause for a holiday" onChange={(e) => setV({ ...v, title: e.target.value })} />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="fb-body">Details</Label>
          <Textarea
            id="fb-body"
            rows={4}
            maxLength={4000}
            value={v.body}
            placeholder={v.kind === "problem" ? "What did you do, what happened, and what did you expect? Don't include passwords or customer ID numbers." : "What would it help you do? How do you handle it today?"}
            onChange={(e) => setV({ ...v, body: e.target.value })}
          />
        </div>
        <Button disabled={!ready || send.isPending || isSupportVisit} onClick={() => send.mutate()}>
          <Send className="mr-1.5 h-4 w-4" /> {send.isPending ? "Sending…" : "Send to NetPort"}
        </Button>
        {isSupportVisit && <p className="text-xs text-muted-foreground">NetPort support can't send feedback on the ISP's behalf.</p>}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold">What you've sent</h2>
        {list.isLoading ? (
          <Skeleton className="h-32 w-full rounded-xl" />
        ) : list.isError ? (
          <EmptyState title="Couldn't load" description={errorMessage(list.error)} action={<Button onClick={() => list.refetch()}>Retry</Button>} />
        ) : !list.data?.length ? (
          <EmptyState icon={Lightbulb} title="Nothing sent yet" description="Your ideas and reports, and NetPort's replies, show up here." />
        ) : (
          list.data.map((f) => (
            <article key={f.id} className="rounded-xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-xs text-muted-foreground">
                    {FEEDBACK_KIND_LABEL[f.kind]} · {f.area} · {f.staffName} · {formatDate(f.createdAt)}
                  </p>
                  <h3 className="font-semibold">{f.title}</h3>
                </div>
                <StatusBadge status="lead" label={FEEDBACK_STATUS_LABEL[f.status]} tone={TONE[f.status]} />
              </div>
              <p className="mt-2 whitespace-pre-wrap text-sm">{f.body}</p>
              {f.reply && (
                <div className="mt-3 rounded-lg bg-muted/60 p-3 text-sm">
                  <p className="text-xs font-semibold text-muted-foreground">
                    {f.repliedByName ?? "NetPort"} replied{f.repliedAt ? ` on ${formatDate(f.repliedAt)}` : ""}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap">{f.reply}</p>
                </div>
              )}
            </article>
          ))
        )}
      </section>
    </div>
  );
}
