import { useState } from "react";
import { packageFacts, speedLabel, validityLabel, validityOf } from "@/lib/packages";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ArrowRight, CalendarClock, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Money } from "@/components/ui/money";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { PaymentSheet } from "@/components/customer/PaymentSheet";
import { MyDevicesCard } from "@/components/customer/MyDevicesCard";
import { PauseCard } from "@/components/customer/PauseCard";
import { useBranding } from "@/hooks/use-branding";
import { expiryLabel, formatAppDate, formatKesPlain, leftToShow } from "@/components/customer/helpers";
import { cancelMyPlanChange, errorMessage, getMySubscription, listPlans, setAutoRenew } from "@/lib/api";
import { daysUntil } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { Plan } from "@/lib/types";

export default function SubscriptionPage() {
  const qc = useQueryClient();
  const { data: sub, isLoading: subLoading, error: subError, refetch: refetchSub } = useQuery({
    queryKey: ["subscription"],
    queryFn: getMySubscription,
  });
  const { data: plans, isLoading, error: plansError, refetch: refetchPlans } = useQuery({
    queryKey: ["plans"],
    queryFn: listPlans,
  });
  const [chosen, setChosen] = useState<Plan | null>(null);

  const autoRenew = useMutation({
    mutationFn: setAutoRenew,
    onSuccess: (r) => {
      qc.setQueryData(["subscription"], r.subscription);
      toast({ title: r.subscription?.autoRenew ? "Auto-renew on" : "Auto-renew off" });
    },
    onError: (err) =>
      toast({ title: "Couldn't update auto-renew", description: errorMessage(err), variant: "destructive" }),
  });

  const cancelChange = useMutation({
    mutationFn: cancelMyPlanChange,
    onSuccess: (r) => {
      qc.setQueryData(["subscription"], r.subscription);
      qc.invalidateQueries({ queryKey: ["credit"] });
      qc.invalidateQueries({ queryKey: ["payment-instructions"] });
      qc.invalidateQueries({ queryKey: ["plan-change-quote"] });
      toast({
        title: "Plan change cancelled",
        description: r.refunded > 0 ? `${formatKesPlain(r.refunded)} is back on your account as credit.` : undefined,
      });
    },
    onError: (err) => toast({ title: "Couldn't cancel the change", description: errorMessage(err), variant: "destructive" }),
  });

  const days = sub?.expiresAt ? daysUntil(sub.expiresAt) : null;
  const { flag, features } = useBranding();
  const pauseOn = flag("selfServicePause");
  const dailyRate = (p: Plan) => p.price / Math.max(1, p.billingCycleDays);
  const actionLabel = (plan: Plan) => {
    if (!sub) return "Choose";
    if (sub.plan.id === plan.id) return "Renew";
    return dailyRate(plan) > dailyRate(sub.plan) ? "Upgrade" : "Switch";
  };
  const activePlans = (plans ?? [])
    .filter((p) => p.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.price - b.price);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Plans & pay</h1>
        <p className="text-base text-muted-foreground">
          {sub === null ? "Pick a plan to get connected." : "Renew your plan or switch to another."}
        </p>
      </header>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        {subError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{errorMessage(subError, "Couldn't load your subscription.")}</span>
              <Button size="lg" variant="outline" onClick={() => refetchSub()}>Retry</Button>
            </AlertDescription>
          </Alert>
        ) : subLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : !sub ? (
          <div>
            <p className="eyebrow text-muted-foreground">Current plan</p>
            <p className="mt-1 text-xl font-semibold">No plan yet</p>
            <p className="text-base text-muted-foreground">Choose a plan below and pay to activate.</p>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="eyebrow text-muted-foreground">Current plan</p>
                <p className="mt-1 text-xl font-semibold">{sub.plan.name}</p>
                <p className="text-base text-muted-foreground">
                  <span className="num font-medium text-foreground">{speedLabel(sub.plan)}</span> ·{" "}
                  <Money amount={sub.plan.price} /> / {validityLabel(validityOf(sub.plan))}
                </p>
              </div>
              <div className="text-right">
                <StatusBadge status={sub.status} />
                <p className="mt-2 text-xs text-muted-foreground">
                  {sub.expiresAt ? (
                    <>
                      {formatAppDate(sub.expiresAt, true)}
                      <br />
                      <span className="font-medium text-foreground">{expiryLabel(days)}</span>
                    </>
                  ) : (
                    "Starts after first payment"
                  )}
                </p>
              </div>
            </div>

            {(leftToShow(sub.leftToPay) || sub.creditBalance > 0) && (
              <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-lg bg-surface-sunken p-3">
                  <p className="text-xs text-muted-foreground">Left to pay{sub.leftToPay?.planName ? ` for ${sub.leftToPay.planName}` : ""}</p>
                  <Money amount={leftToShow(sub.leftToPay)?.amount ?? 0} className="font-semibold" />
                </div>
                <div className="rounded-lg bg-surface-sunken p-3">
                  <p className="text-xs text-muted-foreground">Already on your account</p>
                  <Money amount={sub.creditBalance} className="font-semibold" />
                </div>
                {leftToShow(sub.leftToPay) && sub.creditBalance > 0 && (
                  <p className="col-span-2 text-xs text-muted-foreground">Your money is kept. Your internet starts or renews when the full price is paid.</p>
                )}
              </div>
            )}

            <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-border p-3">
              <div>
                <p className="text-sm font-semibold">Auto-renew</p>
                <p className="text-xs text-muted-foreground">
                  Uses the money on your account when it covers the full price.
                </p>
              </div>
              <Switch
                checked={sub.autoRenew}
                disabled={autoRenew.isPending}
                onCheckedChange={(v) => autoRenew.mutate(v)}
                aria-label="Auto-renew"
              />
            </div>

            {sub.scheduledChange && (
              <div className="mt-4 flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary-soft p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2">
                  <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <p className="text-sm">
                    <span className="font-semibold">{sub.scheduledChange.plan.name}</span> starts{" "}
                    {formatAppDate(sub.scheduledChange.effectiveAt, true)}. You keep {sub.plan.name} until then.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cancelChange.isPending}
                  onClick={() => cancelChange.mutate()}
                >
                  Cancel change
                </Button>
              </div>
            )}

            {(() => {
              // A package they already started paying for comes first.
              const waiting = activePlans.find((p) => p.id === sub.leftToPay?.planId);
              const next = waiting ?? sub.scheduledChange?.plan ?? sub.plan;
              return (
                <Button size="xl" className="mt-5 h-auto min-h-12 w-full whitespace-normal" onClick={() => setChosen(next)}>
                  {next.id === sub.plan.id ? "Renew" : "Pay for"} {next.name}
                  {sub.leftToPay?.planId === next.id ? sub.leftToPay.amount > 0 && <> — <Money amount={sub.leftToPay.amount} /></> : <> — <Money amount={next.price} /></>}
                  <ArrowRight className="ml-1 h-4 w-4" />
                </Button>
              );
            })()}
          </>
        )}
      </section>

      {sub && (pauseOn || sub.status === "paused") && <PauseCard sub={sub} maxDays={features?.pauseMaxDays ?? 30} />}

      <section aria-labelledby="plans-heading">
        <h2 id="plans-heading" className="mb-3 text-lg font-semibold">
          {sub ? "Switch or upgrade" : "Choose a plan"}
        </h2>

        {isLoading ? (
          <div className="grid gap-3 md:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-44 rounded-xl" />
            ))}
          </div>
        ) : plansError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{errorMessage(plansError, "Couldn't load plans.")}</span>
              <Button size="lg" variant="outline" onClick={() => refetchPlans()}>Retry</Button>
            </AlertDescription>
          </Alert>
        ) : !activePlans.length ? (
          <EmptyState
            icon={Zap}
            title="No plans available"
            description="Your ISP hasn't published plans yet. Open Support if you need help getting connected."
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {activePlans.map((plan) => {
              const isCurrent = sub?.plan.id === plan.id;
              const lockedByBooking = !!sub?.scheduledChange && sub.scheduledChange.plan.id !== plan.id;
              return (
                <article
                  key={plan.id}
                  className={cn(
                    "relative flex flex-col rounded-xl border bg-card p-5 shadow-xs",
                    plan.isPopular ? "border-primary/50" : "border-border",
                    isCurrent && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                  )}
                >
                  {(plan.badge || plan.isPopular) && (
                    <span className="absolute right-4 top-4 rounded-md bg-signal-soft px-2 py-0.5 text-2xs font-semibold uppercase tracking-wide text-foreground">
                      {plan.badge ?? "Popular"}
                    </span>
                  )}

                  <div className="flex items-center gap-2">
                    <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary-soft text-primary">
                      <Zap className="h-4 w-4" aria-hidden />
                    </span>
                    <h3 className="text-base font-semibold">{plan.name}</h3>
                  </div>

                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-3xl font-semibold num">{plan.speedMbps}</span>
                    <span className="text-sm text-muted-foreground">Mbps{plan.uploadMbps && plan.uploadMbps !== plan.speedMbps ? ` · ${plan.uploadMbps} up` : ""}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{packageFacts(plan).slice(1).join(" · ")}</p>
                  {plan.description && <p className="mt-1 text-sm text-muted-foreground">{plan.description}</p>}

                  {plan.features?.length > 0 && (
                    <ul className="mt-4 space-y-1.5 text-sm">
                      {plan.features.map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="mt-5 flex items-end justify-between gap-3 border-t border-border pt-4">
                    <div>
                      <Money amount={plan.price} className="text-xl font-bold" />
                      <p className="text-xs text-muted-foreground">per {validityLabel(validityOf(plan))}</p>
                    </div>
                    <Button
                      size="lg"
                      variant={isCurrent ? "soft" : "default"}
                      disabled={lockedByBooking}
                      title={lockedByBooking ? "Cancel your booked plan change first" : undefined}
                      onClick={() => setChosen(plan)}
                    >
                      {actionLabel(plan)}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <MyDevicesCard />

      <PaymentSheet plan={chosen} onClose={() => setChosen(null)} />
    </div>
  );
}
