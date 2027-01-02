import { useQuery } from "@tanstack/react-query";
import { speedLabel, validityLabel, validityOf } from "@/lib/packages";
import { Link } from "react-router-dom";
import {
  Calendar, Wifi, AlertCircle, ArrowRight, Receipt, LifeBuoy, Bell, WifiOff, Wallet, Gauge,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Money } from "@/components/ui/money";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ConnectionCheckCard } from "@/components/customer/ConnectionCheckCard";
import { MyVouchersCard } from "@/components/customer/MyVouchersCard";
import { CampaignBanner } from "@/components/customer/CampaignBanner";
import { FeedbackPrompt } from "@/components/customer/FeedbackPrompt";
import { MoveCard } from "@/components/customer/MoveCard";
import { ShareLocationCard } from "@/components/customer/ShareLocationCard";
import { expiryLabel, formatAppDate, leftToShow } from "@/components/customer/helpers";
import { useAuth } from "@/stores/auth";
import { RouterActionsCard } from "@/components/customer/RouterActionsCard";
import { useBranding } from "@/hooks/use-branding";
import { errorMessage, getMyCredit, getMySubscription, getPaymentInstructions, listNotifications } from "@/lib/api";
import { daysUntil, relativeTime } from "@/lib/format";
import type { NotificationItem } from "@/lib/types";

export default function DashboardPage() {
  const session = useAuth((s) => s.session);
  const { flag, features } = useBranding();
  const routerSelfService = flag("routerSelfService");
  const { data: sub, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ["subscription"],
    queryFn: getMySubscription,
  });
  const { data: notifs } = useQuery({ queryKey: ["notifications"], queryFn: listNotifications });
  const { data: credit } = useQuery({ queryKey: ["credit"], queryFn: getMyCredit });
  const { data: instr } = useQuery({ queryKey: ["payment-instructions"], queryFn: getPaymentInstructions });

  const days = sub?.expiresAt ? daysUntil(sub.expiresAt) : null;
  const expiringSoon = days !== null && days <= 7 && days >= 0;
  const expired = days !== null && days < 0;
  const left = leftToShow(sub?.leftToPay);
  const renewPlan = left?.planName ?? sub?.plan.name;
  const renewAmount = sub?.leftToPay?.planId ? sub.leftToPay.amount : (sub?.plan.price ?? 0);
  const creditBal = credit?.balance ?? sub?.creditBalance ?? 0;
  const unread = (notifs ?? []).filter((n) => !n.readAt).length;

  const greet = (() => {
    const h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 18) return "Good afternoon";
    return "Good evening";
  })();

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">{greet},</p>
          <h1 className="text-2xl font-semibold tracking-tight">
            {session?.user.fullName.split(" ")[0]}
          </h1>
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">{session?.user.accountNumber}</p>
        </div>
        <Button variant="ghost" size="icon" className="hidden h-11 w-11 md:inline-flex" asChild aria-label="Notifications">
          <Link to="/app/notifications" className="relative">
            <Bell className="h-5 w-5" />
            {unread > 0 && (
              <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-signal" aria-hidden />
            )}
          </Link>
        </Button>
      </header>

      {isError && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't load your plan</AlertTitle>
          <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>{errorMessage(error, "Check your connection and try again.")}</span>
            <Button size="lg" variant="outline" onClick={() => refetch()} disabled={isFetching}>
              {isFetching ? "Retrying…" : "Retry"}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Plan status — answers: plan, expiry, pay */}
      <section
        className="rounded-xl border border-border bg-card p-5 shadow-xs"
        aria-labelledby="current-plan"
      >
        <div className="flex items-center justify-between gap-2">
          <p className="eyebrow text-muted-foreground">Your plan</p>
          {!isLoading && sub && (
            <StatusBadge
              status={expired ? "expired" : expiringSoon ? "expiring" : sub.status}
            />
          )}
        </div>

        {isLoading || sub === undefined ? (
          <div className="mt-3 space-y-3">
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : sub === null ? (
          <div className="mt-3">
            <h2 id="current-plan" className="text-xl font-semibold">No plan yet</h2>
            <p className="mt-1 text-base text-muted-foreground">Choose a plan and pay with M-Pesa to get connected.</p>
            <Button asChild size="xl" className="mt-5 w-full">
              <Link to="/app/subscription">
                Choose a plan <ArrowRight className="ml-1 h-4 w-4" />
              </Link>
            </Button>
          </div>
        ) : (
          <>
            <h2 id="current-plan" className="mt-2 text-xl font-semibold">
              {sub.plan.name}
            </h2>
            <p className="mt-1 text-base text-muted-foreground">
              <span className="num font-semibold text-foreground">{speedLabel(sub.plan)}</span>
              {" · "}
              <Money amount={sub.plan.price} className="font-medium" />
              {" / "}
              {validityLabel(validityOf(sub.plan))}
            </p>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-lg bg-surface-sunken p-3">
                <p className="text-xs text-muted-foreground">{expired ? "Expired" : "Expires"}</p>
                <p className="mt-0.5 text-base font-semibold num">
                  {sub.expiresAt ? formatAppDate(sub.expiresAt) : "—"}
                </p>
                <p className={`mt-0.5 text-xs ${expired || expiringSoon ? "text-warning font-medium" : "text-muted-foreground"}`}>
                  {expiryLabel(days)}
                </p>
              </div>
              <div className="rounded-lg bg-surface-sunken p-3">
                <p className="text-xs text-muted-foreground">Credit</p>
                <Money amount={creditBal} className="mt-0.5 block text-base font-semibold" />
                {left && (
                  <p className="mt-0.5 text-xs text-danger">
                    Left to pay <Money amount={left.amount} className="font-medium" />
                  </p>
                )}
              </div>
            </div>

            <Button asChild size="xl" className="mt-5 w-full">
              <Link to="/app/subscription">
                {expired || !sub.expiresAt ? "Pay" : "Renew"} {renewPlan}{renewAmount > 0 && <> — <Money amount={renewAmount} /></>}
              </Link>
            </Button>

            {instr?.mpesa?.type === "paybill" && instr.mpesa.paybill && (
              <p className="mt-3 text-center text-xs text-muted-foreground">
                Or Paybill <span className="font-mono font-semibold text-foreground">{instr.mpesa.paybill}</span>
                {" · account "}
                <span className="font-mono font-semibold text-foreground">
                  {instr.mpesa.accountReference ?? instr.accountNumber}
                </span>
              </p>
            )}
          </>
        )}
      </section>

      {(expiringSoon || expired) && sub && (
        <Alert variant={expired ? "destructive" : "warning"}>
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>{expired ? "Your plan has expired" : `Expires in ${days} day${days === 1 ? "" : "s"}`}</AlertTitle>
          <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>Renew now to keep your internet on without interruption.</span>
            <Button asChild size="lg" variant={expired ? "destructive" : "default"}>
              <Link to="/app/subscription">Renew{renewAmount > 0 && <> — <Money amount={renewAmount} /></>}</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <ConnectionCheckCard />
      <FeedbackPrompt />
      <MoveCard />
      <ShareLocationCard />
      <OutageFeed notifications={notifs} />
      <CampaignBanner />
      <MyVouchersCard />

      <section aria-label="Shortcuts" className="grid grid-cols-2 gap-3">
        {[
          { to: "/app/payments", icon: Receipt, label: "Payments" },
          { to: "/app/support", icon: LifeBuoy, label: "Support" },
          { to: "/app/usage", icon: Gauge, label: "Data usage" },
          ...(routerSelfService ? [{ to: "/app/router", icon: Wifi, label: "Wi-Fi" }] : []),
          { to: "/app/notifications", icon: Bell, label: "Updates", badge: unread },
        ].map(({ to, icon: Icon, label, badge }) => (
          <Link
            key={label}
            to={to}
            className="flex min-h-[56px] items-center gap-3 rounded-xl border border-border bg-card p-4 transition-colors duration-fast hover:bg-accent/50"
          >
            <span className="grid h-10 w-10 place-items-center rounded-lg bg-surface-sunken text-foreground">
              <Icon className="h-5 w-5" aria-hidden />
            </span>
            <span className="text-sm font-semibold">{label}</span>
            {!!badge && badge > 0 && (
              <Badge variant="signal" className="ml-auto num">{badge}</Badge>
            )}
          </Link>
        ))}
      </section>

      <RouterActionsCard canReboot={false} managed={false} speedTestUrl={features?.speedTestUrl} />

      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Latest updates</h2>
          <Link to="/app/notifications" className="text-sm font-medium text-primary">
            View all
          </Link>
        </div>
        <ul className="mt-3 divide-y divide-border">
          {(notifs ?? []).slice(0, 3).map((n) => (
            <li key={n.id} className="flex items-start gap-3 py-3">
              <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface-sunken">
                {n.type === "expiry" && <Calendar className="h-4 w-4 text-warning" />}
                {n.type === "payment" && <Receipt className="h-4 w-4 text-success" />}
                {n.type === "outage" && <Wifi className="h-4 w-4 text-info" />}
                {(n.type === "promo" || n.type === "system") && <Bell className="h-4 w-4 text-muted-foreground" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{n.title}</p>
                <p className="line-clamp-1 text-sm text-muted-foreground">{n.body}</p>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(n.createdAt)}</span>
            </li>
          ))}
          {!notifs?.length && (
            <li className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Wallet className="h-4 w-4" /> No updates yet.
            </li>
          )}
        </ul>
      </section>
    </div>
  );
}

const OUTAGE_WINDOW_MS = 48 * 3_600_000;

function OutageFeed({ notifications }: { notifications?: NotificationItem[] }) {
  const outages = (notifications ?? []).filter(
    (n) => n.type === "outage" && Date.now() - new Date(n.createdAt).getTime() < OUTAGE_WINDOW_MS,
  );
  if (!outages.length) return null;

  return (
    <section className="rounded-xl border border-warning/40 bg-warning-soft/60 p-5" aria-label="Outage notices">
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 place-items-center rounded-lg bg-warning/20 text-warning">
          <WifiOff className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Service notices</h2>
          <p className="text-xs text-muted-foreground">Outages and maintenance from your ISP.</p>
        </div>
        <Badge variant="warning" className="num">{outages.length}</Badge>
      </div>
      <ul className="mt-3 space-y-2">
        {outages.slice(0, 4).map((o) => (
          <li key={o.id} className="rounded-lg bg-card p-3 text-sm">
            <p className="font-semibold">{o.title}</p>
            <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{o.body}</p>
            <p className="mt-1 text-xs text-muted-foreground">{relativeTime(o.createdAt)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
