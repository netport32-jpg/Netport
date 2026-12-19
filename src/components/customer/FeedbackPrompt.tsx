import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/stores/auth";
import { errorMessage } from "@/lib/api";
import { listMyFeedbackRequests, submitFeedback } from "@/lib/portal-api";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/** CSAT prompt when the customer has a pending feedback request. */
export function FeedbackPrompt() {
  const qc = useQueryClient();
  const session = useAuth((s) => s.session);

  const { data: requests } = useQuery({
    queryKey: ["my-feedback-requests"],
    queryFn: listMyFeedbackRequests,
    enabled: !!session,
  });

  const pending = useMemo(() => (requests ?? []).find((r) => r.status === "pending"), [requests]);

  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [dismissed, setDismissed] = useState(false);

  const submit = useMutation({
    mutationFn: () =>
      submitFeedback({
        requestId: pending!.id,
        subjectType: pending!.subjectType,
        rating,
        comment: comment.trim() || undefined,
      }),
    onSuccess: () => {
      toast({ title: "Thanks for the feedback" });
      qc.invalidateQueries({ queryKey: ["my-feedback-requests"] });
      setRating(0);
      setComment("");
    },
    onError: (err) =>
      toast({ title: "Couldn't send feedback", description: errorMessage(err), variant: "destructive" }),
  });

  if (!pending || dismissed) return null;

  return (
    <section className="rounded-xl border border-primary/30 bg-primary-soft/50 p-5" aria-label="Feedback">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow text-primary">Quick feedback</p>
          <h2 className="mt-1 text-base font-semibold">{pending.prompt}</h2>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="grid h-11 w-11 place-items-center text-muted-foreground hover:text-foreground"
          aria-label="Dismiss"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-4 flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setRating(n)}
            aria-label={`${n} star${n > 1 ? "s" : ""}`}
            aria-pressed={n <= rating}
            className="grid h-11 w-11 place-items-center"
          >
            <Star className={cn("h-7 w-7", n <= rating ? "fill-signal text-signal" : "text-muted-foreground/40")} />
          </button>
        ))}
        {rating > 0 && <span className="ml-1 text-sm text-muted-foreground">{labelFor(rating)}</span>}
      </div>

      {rating > 0 && (
        <div className="mt-3 space-y-3">
          <Textarea
            rows={2}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={rating <= 2 ? "What went wrong? We'll fix it." : "Anything else? (optional)"}
            maxLength={1000}
            className="text-base"
          />
          <Button size="lg" className="w-full" onClick={() => submit.mutate()} disabled={submit.isPending}>
            {submit.isPending ? "Sending…" : "Submit feedback"}
          </Button>
        </div>
      )}
    </section>
  );
}

function labelFor(n: number) {
  return ["", "Terrible", "Poor", "Okay", "Good", "Excellent"][n];
}
