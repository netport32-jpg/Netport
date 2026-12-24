import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, Check, Gauge, Minus } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { FEATURE_KEYS, FEATURE_LABELS, LIMIT_LABELS, entitlementsQuery, tightestLimit, type Entitlements, type LimitState } from "@/lib/s10-api";

const BAR: Record<LimitState, string> = { ok: "bg-primary", near: "bg-warning", over: "bg-warning", blocked: "bg-danger" };
const NOTE: Record<LimitState, string> = { ok: "", near: "Nearly full", over: "At your limit", blocked: "Full: can't add more" };

/** Used / allowed for each limit, and what the plan includes. */
export function LimitBars({ e }: { e: Entitlements }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {e.limits.map((l) => {
        const pct = l.limit ? Math.min(100, Math.round((l.used / l.limit) * 100)) : 0;
        return (
          <li key={l.key}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium">{LIMIT_LABELS[l.key]}</span>
              <span className="text-muted-foreground num">
                {l.used.toLocaleString("en-KE")} {l.limit === null ? "· no limit" : `of ${l.limit.toLocaleString("en-KE")}`}
              </span>
            </div>
            {l.limit !== null && (
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${pct}% used`}>
                <div className={cn("h-full rounded-full", BAR[l.state])} style={{ width: `${pct}%` }} />
              </div>
            )}
            {l.state !== "ok" && <p className={cn("mt-1 text-xs", l.state === "blocked" ? "text-danger" : "text-warning")}>{NOTE[l.state]}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export function FeatureList({ e }: { e: Entitlements }) {
  return (
    <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
      {FEATURE_KEYS.map((k) => (
        <li key={k} className={cn("flex items-center gap-2", !e.features[k] && "text-muted-foreground")}>
          {e.features[k] ? <Check className="h-4 w-4 shrink-0 text-success" aria-label="Included" /> : <Minus className="h-4 w-4 shrink-0" aria-label="Not included" />}
          {FEATURE_LABELS[k]}
        </li>
      ))}
    </ul>
  );
}

export function PlanLimitsCard() {
  const q = useQuery(entitlementsQuery);
  if (q.isError) return null;
  return (
    <section className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-xs">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Gauge className="h-4 w-4 text-primary" /> Your plan's limits
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {q.data?.trial ? "On the free trial every feature is included." : "At a limit you can't add more until NetPort raises it. Payments and reconnects always work."}
        </p>
      </div>
      {q.data ? (
        <>
          <LimitBars e={q.data} />
          <FeatureList e={q.data} />
        </>
      ) : (
        <Skeleton className="h-32" />
      )}
    </section>
  );
}

/** Console-wide warning for the person who can act on it. */
export function LimitBanner() {
  const { data } = useQuery({ ...entitlementsQuery, retry: false });
  const l = data && tightestLimit(data.limits);
  if (!l) return null;
  return (
    <div className="flex items-start gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-sm text-warning">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        You're using {l.used.toLocaleString("en-KE")} of {l.limit!.toLocaleString("en-KE")} {l.label}.{" "}
        <Link to="/admin/billing" className="font-semibold underline underline-offset-2">
          {l.state === "blocked" ? "Contact NetPort to add more" : "See your plan"}
        </Link>
      </p>
    </div>
  );
}
