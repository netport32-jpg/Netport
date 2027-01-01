import { useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, LifeBuoy, LogOut, MessageCircle, Phone, WifiOff } from "lucide-react";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { PaymentSheet } from "@/components/customer/PaymentSheet";
import { formatKesPlain, telHref, whatsappHref } from "@/components/customer/helpers";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { useBranding } from "@/hooks/use-branding";
import { api, errorMessage, getMySubscription, getPaymentInstructions, listPlans, logout, refreshSession } from "@/lib/api";
import type { Plan, Session } from "@/lib/types";

/** The whole app for a customer suspended for not paying. The server allows nothing else (auth/pay-only.rules.ts). */
export function PayOnlyLayout({ session }: { session: Session }) {
  const { branding, tenant } = useBranding();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const asking = /^\/app\/(support|chat)\/?$/.test(pathname);

  const handleLogout = async () => {
    await logout();
    navigate("/auth/login", { replace: true });
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="safe-top border-b border-border">
        <div className="mx-auto flex h-14 max-w-xl items-center justify-between gap-2 px-4">
          <BrandLogo tenantName={branding?.appName || tenant?.name || session.tenant?.name || " "} logoUrl={branding?.logoUrl} />
          <div className="flex items-center gap-0.5">
            <ThemeToggle className="h-11 w-11" />
            <Button variant="ghost" size="icon" className="h-11 w-11" onClick={handleLogout} aria-label="Log out">
              <LogOut className="h-5 w-5" />
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 pb-12 pt-6">
        {asking ? (
          <>
            <Button asChild variant="ghost" size="lg" className="mb-3 -ml-3">
              <Link to="/app"><ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden /> Back to payment</Link>
            </Button>
            <Outlet />
          </>
        ) : (
          <PayToReconnectPage session={session} />
        )}
      </main>
    </div>
  );
}

function PayToReconnectPage({ session }: { session: Session }) {
  const qc = useQueryClient();
  const { branding, tenant } = useBranding();
  const isp = branding?.appName || tenant?.name || session.tenant?.name || "your provider";
  const [paying, setPaying] = useState<Plan | null>(null);

  const sub = useQuery({ queryKey: ["subscription"], queryFn: getMySubscription });
  const money = useQuery({ queryKey: ["payment-instructions"], queryFn: getPaymentInstructions });
  const plans = useQuery({ queryKey: ["plans"], queryFn: listPlans });
  // Paid, here or at the Paybill, or turned on by staff: the whole app comes back by itself.
  // Not while the payment window is open, or its receipt would disappear.
  const check = useQuery({
    queryKey: ["pay-only-check"],
    queryFn: async () => {
      const me = await api.get<Pick<Session, "payOnly">>("/auth/me");
      if (!me.payOnly) await refreshSession();
      return !!me.payOnly;
    },
    enabled: !paying,
    refetchInterval: 20_000,
    staleTime: 0,
  });

  const left = money.data?.leftToPay ?? null;
  const plan = (left?.planId && plans.data?.find((p) => p.id === left.planId)) || sub.data?.scheduledChange?.plan || sub.data?.plan || null;
  const loading = sub.isLoading || money.isLoading;
  const error = sub.error ?? money.error;
  const wa = whatsappHref(branding?.whatsappNumber);
  const phone = telHref(branding?.supportPhone);

  const closePayment = () => {
    setPaying(null);
    void qc.invalidateQueries({ queryKey: ["payment-instructions"] });
    void check.refetch();
  };

  return (
    <div className="space-y-5">
      <header className="flex gap-3">
        <WifiOff className="mt-1 h-6 w-6 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Your internet is off</h1>
          <p className="mt-1 text-base text-muted-foreground">
            {isp} turned it off because of an unpaid bill. Pay the full amount and it comes back on by itself.
          </p>
        </div>
      </header>

      <section aria-labelledby="left-to-pay" className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 id="left-to-pay" className="text-sm font-medium text-muted-foreground">Left to pay</h2>
        {error ? (
          <Alert variant="destructive" className="mt-3">
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{errorMessage(error, "Couldn't load what you owe.")}</span>
              <Button size="lg" variant="outline" onClick={() => void Promise.all([sub.refetch(), money.refetch()])}>Try again</Button>
            </AlertDescription>
          </Alert>
        ) : loading ? (
          <div className="mt-2 space-y-3" aria-busy="true" aria-label="Loading">
            <Skeleton className="h-9 w-32" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : !left || left.amount <= 0 ? (
          <p className="mt-2 text-base">Nothing is left to pay. Contact {isp} to turn your internet back on.</p>
        ) : (
          <>
            <Money amount={left.amount} className="mt-1 block text-3xl font-semibold" />
            {left.planName && <p className="mt-1 break-words text-sm text-muted-foreground">For {left.planName}</p>}
            {left.credit > 0 && (
              <p className="mt-1 text-sm text-muted-foreground">
                You already paid {formatKesPlain(left.credit)}. It is kept on your account and taken off.
              </p>
            )}
            {plan ? (
              <>
                <Button size="xl" className="mt-4 w-full" onClick={() => setPaying(plan)}>Pay now</Button>
                {!left.planId && (
                  <p className="mt-2 text-sm text-muted-foreground">
                    To pay only this bill, type {left.amount} as the amount on the next screen. Otherwise your next {plan.name} is added.
                  </p>
                )}
              </>
            ) : (
              <p className="mt-3 break-words text-base">
                {money.data?.mpesa?.paybill
                  ? `Pay to M-Pesa Paybill ${money.data.mpesa.paybill}, account ${money.data.mpesa.accountReference ?? money.data.accountNumber}.`
                  : `Contact ${isp} to pay this bill.`}
              </p>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="contact" className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 id="contact" className="text-lg font-semibold">Something wrong with the bill?</h2>
        <p className="mt-1 text-sm text-muted-foreground">Ask {isp}. Your account number is <span className="font-mono">{session.user.accountNumber}</span>.</p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button asChild size="lg" variant="outline">
            <Link to="/app/support"><LifeBuoy className="mr-1.5 h-4 w-4" aria-hidden /> Message us</Link>
          </Button>
          {phone && (
            <Button asChild size="lg" variant="outline">
              <a href={phone}><Phone className="mr-1.5 h-4 w-4" aria-hidden /> Call {branding?.supportPhone}</a>
            </Button>
          )}
          {wa && (
            <Button asChild size="lg" variant="outline">
              <a href={wa} target="_blank" rel="noreferrer"><MessageCircle className="mr-1.5 h-4 w-4" aria-hidden /> WhatsApp</a>
            </Button>
          )}
        </div>
      </section>

      <PaymentSheet plan={paying} onClose={closePayment} />
    </div>
  );
}
