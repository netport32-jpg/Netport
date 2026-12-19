import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Star, UserRoundCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { lookupStaffCode, submitFeedback } from "@/lib/portal-api";
import { cn } from "@/lib/utils";

/**
 * "Rate someone who helped you": the customer types the short code from a technician's badge or
 * job card, sees who that is, and rates them. Ratings feed Reports → Team performance.
 */
export function RateStaffCard() {
  const [code, setCode] = useState("");
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const find = useMutation({ mutationFn: () => lookupStaffCode(code.trim()) });
  const send = useMutation({
    mutationFn: () => submitFeedback({ subjectType: "staff", staffCode: find.data!.code, rating, comment: comment.trim() || undefined }),
  });

  if (send.isSuccess) {
    return (
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-live="polite">
        <p className="font-semibold">Thank you!</p>
        <p className="text-sm text-muted-foreground">We've passed your rating to {find.data?.name}'s team.</p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="rate-staff">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary"><UserRoundCheck className="h-5 w-5" aria-hidden /></span>
        <div>
          <h2 id="rate-staff" className="text-lg font-semibold">Rate someone who helped you</h2>
          <p className="text-sm text-muted-foreground">Enter the code on their badge or job card.</p>
        </div>
      </div>

      {!find.data ? (
        <form className="mt-4 flex gap-2" onSubmit={(e) => (e.preventDefault(), code.trim().length >= 4 && find.mutate())}>
          <Label htmlFor="staff-code" className="sr-only">Staff code</Label>
          <Input id="staff-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. 4F2A9C" maxLength={8} autoComplete="off" className="font-mono uppercase" />
          <Button type="submit" variant="outline" disabled={find.isPending || code.trim().length < 4}>
            {find.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Find
          </Button>
        </form>
      ) : (
        <form className="mt-4 space-y-3" onSubmit={(e) => (e.preventDefault(), rating > 0 && send.mutate())}>
          <p className="text-sm">
            Rating <span className="font-semibold">{find.data.name}</span>
            {find.data.department && <span className="text-muted-foreground"> · {find.data.department}</span>}
            <button type="button" className="ml-2 text-xs underline" onClick={() => (find.reset(), setRating(0))}>Not them?</button>
          </p>
          <div role="radiogroup" aria-label="Your rating" className="flex gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={rating === n}
                aria-label={`${n} star${n > 1 ? "s" : ""}`}
                onClick={() => setRating(n)}
                className="rounded p-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              >
                <Star className={cn("h-8 w-8", n <= rating ? "fill-signal text-signal-foreground" : "text-muted-foreground")} aria-hidden />
              </button>
            ))}
          </div>
          <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} maxLength={1000} placeholder="Anything to add? (optional)" aria-label="Comment" />
          <Button type="submit" disabled={rating === 0 || send.isPending}>
            {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send rating
          </Button>
        </form>
      )}
      {(find.error || send.error) && <p className="mt-2 text-sm text-danger" role="alert">{find.error ? "We couldn't find that code. Check it and try again." : errorMessage(send.error)}</p>}
    </section>
  );
}
