import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Receipt, Smartphone, Building2, Share2, Ticket, Wallet, Loader2 } from "lucide-react";
import { MyTaxInvoices } from "@/components/tax/CustomerTaxCards";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { buildReceiptText, copyText, formatAppDate, leftToShow } from "@/components/customer/helpers";
import { PaymentStepsButton } from "@/components/payments/PaymentSteps";
import { Link } from "react-router-dom";
import { errorMessage, getMySubscription, listMyPayments } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { toast } from "@/hooks/use-toast";
import { receiptPdf, shareOrSave } from "@/lib/s9-api";
import type { Payment, PaymentProvider } from "@/lib/types";

const providerIcon: Record<PaymentProvider, typeof Smartphone> = {
  mpesa: Smartphone,
  paystack: Smartphone,
  bank: Building2,
  manual: Receipt,
  voucher: Ticket,
  credit: Wallet,
};

export default function PaymentsPage() {
  const session = useAuth((s) => s.session);
  const { branding, tenant } = useBranding();
  const { data: payments, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["payments"],
    queryFn: listMyPayments,
  });

  const { data: sub } = useQuery({ queryKey: ["subscription"], queryFn: getMySubscription });
  const left = leftToShow(sub?.leftToPay);

  const paid = (payments ?? []).filter((p) => p.status === "success");
  const total = paid.reduce((s, p) => s + (p.amountReceived ?? p.amount), 0);
  const ispName = branding?.appName || tenant?.name || "ISP";

  const [sharing, setSharing] = useState<string | null>(null);

  /** The branded PDF receipt (§20); the plain-text receipt is the fallback. */
  const shareReceipt = async (p: Payment) => {
    setSharing(p.id);
    try {
      const pdf = await receiptPdf(p.id);
      await shareOrSave(`receipt-${p.providerRef ?? p.id.slice(0, 8)}.pdf`, pdf, `${ispName} receipt`);
      return;
    } catch {
      /* fall back to text below */
    } finally {
      setSharing(null);
    }
    const text = buildReceiptText({
      ispName,
      accountNumber: session?.user.accountNumber ?? "",
      amount: p.amount,
      amountReceived: p.amountReceived,
      providerRef: p.providerRef,
      planName: p.description,
      paidAt: p.completedAt ?? p.createdAt,
      method: p.provider === "mpesa" || p.provider === "paystack" ? "M-Pesa" : p.provider,
    });
    try {
      if (navigator.share) {
        await navigator.share({ title: `${ispName} receipt`, text });
      } else {
        await copyText(text);
        toast({ title: "Receipt copied" });
      }
    } catch {
      /* cancelled */
    }
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Payments</h1>
        <p className="text-base text-muted-foreground">Your M-Pesa and bank payment history.</p>
      </header>

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <p className="text-xs text-muted-foreground">Total paid</p>
          {isLoading ? <Skeleton className="mt-2 h-8 w-28" /> : <Money amount={total} className="mt-1 block text-2xl font-bold" />}
        </div>
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <p className="text-xs text-muted-foreground">Successful payments</p>
          {isLoading ? <Skeleton className="mt-2 h-8 w-12" /> : <p className="mt-1 text-2xl font-bold num">{paid.length}</p>}
        </div>
      </section>

      {left && (
        <section className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning-soft p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm">Left to pay{left.planName ? ` for ${left.planName}` : ""}</p>
            <Money amount={left.amount} className="block text-2xl font-bold" />
          </div>
          <Button asChild size="lg">
            <Link to="/app/subscription">Pay now</Link>
          </Button>
        </section>
      )}

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-lg font-semibold">History</h2>
        </div>

        {isLoading ? (
          <div className="space-y-2 p-4">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}
          </div>
        ) : error ? (
          <div className="p-4">
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span>{errorMessage(error, "Couldn't load payments. Check your connection.")}</span>
                <Button size="lg" variant="outline" onClick={() => refetch()} disabled={isFetching}>
                  {isFetching ? "Retrying…" : "Retry"}
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ) : !payments?.length ? (
          <EmptyState
            icon={Receipt}
            title="No payments yet"
            description="When you renew with M-Pesa, receipts and codes show up here."
            className="m-4 border-0"
          />
        ) : (
          <ul className="divide-y divide-border">
            {payments.map((p) => {
              const Icon = providerIcon[p.provider] ?? Receipt;
              const shown = p.amountReceived ?? p.amount;
              const partial = p.amountReceived != null && p.amountReceived > 0 && p.amountReceived < p.amount;
              return (
                <li key={p.id} className="flex items-center gap-3 p-4">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-surface-sunken">
                    <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{p.description || "Payment"}</p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span>{formatAppDate(p.createdAt, true)}</span>
                      <span aria-hidden>·</span>
                      <span className="uppercase">{p.provider}</span>
                      {(p.providerRef ?? p.claimedRef) && (
                        <>
                          <span aria-hidden>·</span>
                          <span className="font-mono">{p.providerRef ?? p.claimedRef}</span>
                        </>
                      )}
                      {partial && <span className="text-warning">Less than asked</span>}
                    </div>
                    <PaymentStepsButton paymentId={p.id} className="-ml-3 min-h-11" />
                  </div>
                  <div className="text-right">
                    <Money amount={shown} className="block text-base font-bold" />
                    <div className="mt-1 flex justify-end">
                      <StatusBadge status={p.status} />
                    </div>
                  </div>
                  {p.status === "success" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11 shrink-0"
                      aria-label="Share or download receipt"
                      title="Receipt (PDF)"
                      disabled={sharing === p.id}
                      onClick={() => shareReceipt(p)}
                    >
                      {sharing === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <MyTaxInvoices />
    </div>
  );
}
