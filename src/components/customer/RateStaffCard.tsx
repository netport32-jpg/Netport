import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Search, Star, UserRoundCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { formatAppDate } from "@/components/customer/helpers";
import { searchStaff, staffWhoHelpedMe, submitFeedback, type StaffCard } from "@/lib/portal-api";
import { cn } from "@/lib/utils";

const WHAT: Record<string, string> = {
  install: "Installed your connection",
  repair: "Fixed a fault",
  incident: "Fixed an outage",
  maintenance: "Maintenance visit",
  relocation: "Moved your connection",
  survey: "Site survey",
  ticket: "Answered your request",
};

/**
 * "Rate someone who helped you": people who served this customer lately are one tap away; anyone
 * else can be found by name, staff number or the code on their badge. Ratings feed Team performance.
 */
export function RateStaffCard() {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<StaffCard | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const recent = useQuery({ queryKey: ["me", "staff-recent"], queryFn: staffWhoHelpedMe, staleTime: 300_000 });
  const found = useQuery({ queryKey: ["me", "staff-search", term], queryFn: () => searchStaff(term), enabled: term.length >= 2 });
  const send = useMutation({
    mutationFn: () => submitFeedback({ subjectType: "staff", staffCode: picked!.code, rating, comment: comment.trim() || undefined }),
  });

  if (send.isSuccess) {
    return (
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-live="polite">
        <p className="font-semibold">Thank you!</p>
        <p className="text-sm text-muted-foreground">We've passed your rating to {picked?.name}'s team.</p>
      </section>
    );
  }

  const person = (s: StaffCard, sub?: string) => (
    <button
      key={s.code}
      type="button"
      onClick={() => (setPicked(s), setRating(0))}
      className="flex w-full items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-left hover:bg-accent/50"
    >
      <span>
        <span className="font-medium">{s.name}</span>
        <span className="text-sm text-muted-foreground">{s.department ? ` · ${s.department}` : ""}</span>
        {sub && <span className="block text-xs text-muted-foreground">{sub}</span>}
      </span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">No. {s.staffNumber}</span>
    </button>
  );

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="rate-staff">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary"><UserRoundCheck className="h-5 w-5" aria-hidden /></span>
        <div>
          <h2 id="rate-staff" className="text-lg font-semibold">Rate someone who helped you</h2>
          <p className="text-sm text-muted-foreground">Pick them below, or search by name or staff number.</p>
        </div>
      </div>

      {!picked ? (
        <div className="mt-4 space-y-3">
          {(recent.data?.data.length ?? 0) > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Helped you recently</p>
              {recent.data!.data.map((s) => person(s, `${WHAT[s.what] ?? "Helped you"} · ${formatAppDate(s.at)}`))}
            </div>
          )}
          <div className="relative">
            <Label htmlFor="staff-q" className="sr-only">Name or staff number</Label>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input id="staff-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, staff number or badge code" maxLength={60} autoComplete="off" className="pl-9" />
          </div>
          {term.length >= 2 && (
            <div className="space-y-2" aria-live="polite">
              {found.isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : found.data?.data.length ? (
                found.data.data.map((s) => person(s))
              ) : (
                <p className="text-sm text-muted-foreground">Nobody matches "{term}". Try their first name or the number on their badge.</p>
              )}
            </div>
          )}
        </div>
      ) : (
        <form className="mt-4 space-y-3" onSubmit={(e) => (e.preventDefault(), rating > 0 && send.mutate())}>
          <p className="text-sm">
            Rating <span className="font-semibold">{picked.name}</span>
            <span className="text-muted-foreground">{picked.department ? ` · ${picked.department}` : ""} · No. {picked.staffNumber}</span>
            <button type="button" className="ml-2 text-xs underline" onClick={() => (setPicked(null), setRating(0), send.reset())}>Not them?</button>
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
      {send.error && <p className="mt-2 text-sm text-danger" role="alert">{errorMessage(send.error)}</p>}
    </section>
  );
}
