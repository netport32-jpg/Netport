import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { adminApi, type SaasBillingSummary } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { PRICING_TIERS, formatBps, formatKes } from "@/config/pricing";
import { cn } from "@/lib/utils";
import { PayNetPort } from "./PayNetPort";

/**
 * On the free trial: choose a plan and pay its first month here, by M-Pesa, card or bank.
 * Already paying: switch plans; the change shows on the monthly bill, so nothing is paid now.
 */
export function PlanChooser({ data, defaultPhone }: { data: SaasBillingSummary; defaultPhone: string }) {
  const qc = useQueryClient();
  const { tenant, plans, receiving, canStartPlan } = data;
  const [pick, setPick] = useState<string>(canStartPlan ? "" : tenant.planTier);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "saas-billing"] });
    void qc.invalidateQueries({ queryKey: ["entitlements"] });
  };

  const quote = useQuery({
    queryKey: ["admin", "saas-billing", "plan-quote", pick],
    queryFn: () => adminApi.quotePlanStart(pick),
    enabled: canStartPlan && !!pick,
    retry: false,
  });

  const change = useMutation({
    mutationFn: () => adminApi.changeSaasPlan(pick),
    onSuccess: () => {
      toast({ title: "Plan changed", description: "Upgrades apply now. A smaller plan starts when this month's period ends." });
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't change the plan", description: errorMessage(e), variant: "destructive" }),
  });

  const trialLeft = tenant.trialEndsAt && new Date(tenant.trialEndsAt) > new Date() ? tenant.trialEndsAt : null;

  return (
    <section aria-labelledby="plans-title" className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <h2 id="plans-title" className="text-base font-semibold">
        {canStartPlan ? "Choose your plan" : "Your plan"}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {canStartPlan
          ? trialLeft
            ? `Your free trial runs until ${formatDate(trialLeft)}. Pay for your plan now or any time before then.`
            : "Your free trial has ended. Choose a plan and pay its first month to keep going."
          : "You pay for the month that has passed, on the 1st. Switching changes next month's bill."}
      </p>

      <div role="radiogroup" aria-labelledby="plans-title" className="mt-4 grid gap-3 lg:grid-cols-3">
        {plans.map((p) => {
          const tier = PRICING_TIERS.find((t) => t.id === p.id);
          const selected = pick === p.id;
          const current = !canStartPlan && tenant.planTier === p.id;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setPick(p.id)}
              className={cn(
                "flex flex-col rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "border-primary bg-primary-soft/40" : "border-border hover:border-primary/50",
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-semibold">{p.name}</span>
                {current && <span className="rounded-full bg-muted px-2 py-0.5 text-xs">Current</span>}
              </span>
              {tier && <span className="text-xs text-muted-foreground">{tier.audience}</span>}
              <span className="mt-2 text-sm">
                <b>{formatKes(p.pricePerMonth)}</b> per home customer a month
                {p.percentBps ? <> + {formatBps(p.percentBps)} of hotspot sales</> : null}
              </span>
              {p.minimumKes > 0 && <span className="text-xs text-muted-foreground">At least {formatKes(p.minimumKes)} a month</span>}
              {tier && (
                <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
                  {tier.features.map((f) => (
                    <li key={f} className="flex gap-1.5">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-success" aria-hidden /> {f}
                    </li>
                  ))}
                </ul>
              )}
            </button>
          );
        })}
      </div>

      {canStartPlan && pick && (
        <div className="mt-5 border-t border-border pt-5">
          {quote.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : quote.isError ? (
            <p className="text-sm text-danger">{errorMessage(quote.error)}</p>
          ) : quote.data ? (
            <div className="space-y-4">
              <div>
                <p className="text-sm text-muted-foreground">First month of {quote.data.planName}, paid now</p>
                <p className="text-2xl font-semibold tabular-nums">
                  <Money amount={quote.data.amountKes} />
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {quote.data.amountKes > quote.data.minimumKes
                    ? `${quote.data.homeCustomers.toLocaleString("en-KE")} home customers today. `
                    : "The plan's monthly minimum. "}
                  {trialLeft ? `The plan starts today. Your bills start after the trial (${formatDate(trialLeft)}), ` : "Your plan starts today, "}
                  and this payment is taken off them, so you never pay twice.
                </p>
              </div>
              <PayNetPort
                amountKes={quote.data.amountKes}
                receiving={receiving}
                accountHint={tenant.slug}
                defaultPhone={defaultPhone}
                payLabel="Pay and start"
                checkout={() => adminApi.checkoutPlanStart(pick)}
                stk={(phone) => adminApi.stkPlanStart(pick, phone)}
                claim={(provider, reference) => adminApi.claimPlanStart(pick, { provider, reference })}
                onPaid={refresh}
              />
            </div>
          ) : null}
        </div>
      )}

      {!canStartPlan && pick !== tenant.planTier && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button disabled={change.isPending} onClick={() => change.mutate()}>
            Switch to {plans.find((p) => p.id === pick)?.name}
          </Button>
          <span className="text-xs text-muted-foreground">Nothing to pay now: it shows on your next monthly bill.</span>
        </div>
      )}
    </section>
  );
}
