import { useEffect, useRef, useState, type ReactNode } from "react";
import { validityLabel, validityOf } from "@/lib/packages";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Smartphone, Building2, Receipt, Loader2, CheckCircle2, XCircle,
  ArrowLeft, Tag, X, Clock, Share2, CreditCard, Wallet,
} from "lucide-react";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Money } from "@/components/ui/money";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CopyRow } from "@/components/customer/CopyRow";
import {
  buildPayInstructionsText, buildReceiptText, copyText, formatAppDate, formatKesPlain, telHref,
} from "@/components/customer/helpers";
import { mpesaPhoneSchema, type MpesaPhoneInput } from "@/lib/validators";
import {
  claimPayment, devSimulatePayment, errorMessage, getMyPlanChangeQuote, getPaymentInstructions, getPaymentStatus,
  initiatePayment, isApiError, newIdempotencyKey, startCheckout,
} from "@/lib/api";
import { quoteMyVoucher, voucherLabel, type MyVoucher } from "@/lib/portal-api";
import { cn } from "@/lib/utils";
import type { LeftToPay, Plan, Payment, PaymentInstructions, PlanChangeQuote } from "@/lib/types";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { toast } from "@/hooks/use-toast";

type MpesaInstructions = NonNullable<PaymentInstructions["mpesa"]>;
const isManualMpesa = (m: PaymentInstructions["mpesa"]): m is MpesaInstructions & { type: "paybill" | "till" } =>
  !!m && m.type !== "paystack";

interface Props {
  plan: Plan | null;
  onClose: () => void;
}

type Step = "method" | "stk-form" | "processing" | "success" | "failed" | "timeout" | "instructions" | "claim" | "claimed" | "other";
type MethodId = "stk" | "mpesa-manual" | "bank" | "claim" | `gw:${string}` | `other:${string}`;

const POLL_INTERVAL_MS = 3_000;
const POLL_TIMEOUT_MS = 120_000;
const STK_COUNTDOWN_S = 60;
const TERMINAL: Payment["status"][] = ["success", "failed", "cancelled", "expired", "reversed", "pending_approval"];

export function PaymentSheet({ plan, onClose }: Props) {
  const session = useAuth((s) => s.session);
  const { branding, tenant } = useBranding();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("method");
  const [instructionsFor, setInstructionsFor] = useState<"mpesa" | "bank">("mpesa");
  const [otherId, setOtherId] = useState<string | null>(null);
  const [claimVia, setClaimVia] = useState<{ id: string; label: string } | null>(null);
  const [redirecting, setRedirecting] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [finalPayment, setFinalPayment] = useState<Payment | null>(null);
  const [voucher, setVoucher] = useState<MyVoucher | null>(null);
  /** What the customer typed; null = all that is left, as the server says. */
  const [typedAmount, setTypedAmount] = useState<string | null>(null);
  const [leftAfter, setLeftAfter] = useState<LeftToPay | null>(null);
  const [voucherCode, setVoucherCode] = useState("");
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [validating, setValidating] = useState(false);
  const [starting, setStarting] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [countdown, setCountdown] = useState(STK_COUNTDOWN_S);
  const [slowHint, setSlowHint] = useState(false);
  const pollStartedAt = useRef<number>(0);

  const { data: instr, isLoading: instrLoading, error: instrError } = useQuery({
    queryKey: ["payment-instructions"],
    queryFn: getPaymentInstructions,
    enabled: !!plan,
  });

  // Server-priced: prorated upgrade, booked change at period end, or a full period.
  const { data: change, error: changeError, refetch: retryQuote } = useQuery({
    queryKey: ["plan-change-quote", plan?.id, voucher?.code ?? null],
    queryFn: () => getMyPlanChangeQuote(plan!.id, voucher?.code),
    enabled: !!plan,
    staleTime: 30_000,
    retry: false,
  });

  const phoneForm = useForm<MpesaPhoneInput>({
    resolver: zodResolver(mpesaPhoneSchema),
    defaultValues: { phone: session?.user.phone ?? "" },
  });

  const planId = plan?.id;
  useEffect(() => {
    if (!planId) return;
    setStep("method");
    setPaymentId(null);
    setFinalPayment(null);
    setVoucher(null);
    setTypedAmount(null);
    setLeftAfter(null);
    setVoucherCode("");
    setVoucherError(null);
    setCountdown(STK_COUNTDOWN_S);
    setSlowHint(false);
    phoneForm.reset({ phone: session?.user.phone ?? "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId]);

  const refreshAccount = () => {
    qc.invalidateQueries({ queryKey: ["subscription"] });
    qc.invalidateQueries({ queryKey: ["payments"] });
    qc.invalidateQueries({ queryKey: ["payment-instructions"] });
    qc.invalidateQueries({ queryKey: ["plan-change-quote"] });
    qc.invalidateQueries({ queryKey: ["credit"] });
    qc.invalidateQueries({ queryKey: ["invoices"] });
    qc.invalidateQueries({ queryKey: ["me", "vouchers"] });
  };

  const settle = async (p: Payment) => {
    setFinalPayment(p);
    if (p.status === "success") {
      // The server says what is left now, so the receipt never guesses.
      const fresh = await qc.fetchQuery({ queryKey: ["payment-instructions"], queryFn: getPaymentInstructions, staleTime: 0 }).catch(() => null);
      setLeftAfter(fresh?.leftToPay?.dueNow && fresh.leftToPay.amount > 0 ? fresh.leftToPay : null);
      setStep("success");
    }
    else if (p.status === "pending_approval") setStep("claimed");
    else setStep("failed");
    refreshAccount();
  };

  useEffect(() => {
    if (!paymentId || step !== "processing") return;
    pollStartedAt.current = Date.now();
    setCountdown(STK_COUNTDOWN_S);
    setSlowHint(false);
    let cancelled = false;

    const tick = window.setInterval(() => {
      const elapsed = Date.now() - pollStartedAt.current;
      setCountdown(Math.max(0, STK_COUNTDOWN_S - Math.floor(elapsed / 1000)));
      if (elapsed >= 5_000) setSlowHint(true);
      if (elapsed > POLL_TIMEOUT_MS) {
        window.clearInterval(tick);
        window.clearInterval(poll);
        if (!cancelled) setStep("timeout");
      }
    }, 500);

    const poll = window.setInterval(async () => {
      if (Date.now() - pollStartedAt.current > POLL_TIMEOUT_MS) return;
      try {
        const p = await getPaymentStatus(paymentId);
        if (cancelled) return;
        setFinalPayment(p);
        if (TERMINAL.includes(p.status)) {
          window.clearInterval(poll);
          window.clearInterval(tick);
          void settle(p);
        }
      } catch {
        /* transient network — keep polling */
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentId, step]);

  if (!plan) return null;

  const credit = instr?.creditBalance ?? 0;
  const basePrice = change?.amount ?? plan.price;
  const discount = change?.discount ?? 0;
  const payable = change?.toPay ?? basePrice;
  const typed = typedAmount === null ? null : Number(typedAmount);
  const amountError = typed !== null && (!Number.isInteger(typed) || typed < 1) ? "Enter a whole amount, 1 shilling or more." : null;
  const chosen = amountError ? null : typed;
  const payNow = chosen ?? payable;
  const payOutside = chosen ?? change?.toPayOutside ?? payable;
  const blockedByPendingChange = isApiError(changeError) && changeError.code === "PLAN_CHANGE_PENDING";
  const stkLive = !!instr?.mpesa?.stkEnabled;
  const ispName = branding?.appName || tenant?.name || "your ISP";
  const callHref = telHref(branding?.supportPhone);

  const applyVoucher = async (code: string) => {
    setVoucherError(null);
    setValidating(true);
    try {
      const res = await quoteMyVoucher(code.trim(), plan.id);
      if (!res.ok) {
        setVoucherError("error" in res ? res.error : "Invalid voucher");
        setVoucher(null);
        return;
      }
      setVoucher(res.voucher);
      setTypedAmount(null);
      toast({ title: `Voucher applied — saves ${formatKesPlain(res.quote.discount)}` });
    } catch (err) {
      setVoucherError(errorMessage(err));
    } finally {
      setValidating(false);
    }
  };

  const removeVoucher = () => {
    setVoucher(null);
    setTypedAmount(null);
    setVoucherCode("");
    setVoucherError(null);
  };

  const startPayment = async (input?: { phone?: string }) => {
    setStarting(true);
    try {
      const p = await initiatePayment({
        idempotencyKey: newIdempotencyKey(),
        planId: plan.id,
        voucherCode: voucher?.code,
        ...(chosen !== null ? { amount: chosen } : {}),
        phone: input?.phone,
      });
      setFinalPayment(p);
      if (p.status === "pending" || p.status === "processing") {
        setPaymentId(p.id);
        setStep("processing");
      } else {
        await settle(p);
      }
    } catch (err) {
      if (isApiError(err) && (err.code === "STK_DISABLED" || err.code === "COLLECTION_NOT_CONFIGURED")) {
        toast({ title: "M-Pesa prompt unavailable", description: err.message });
        setStep("method");
      } else {
        toast({
          title: "Couldn't start payment",
          description: errorMessage(err, "Check your connection and try again."),
          variant: "destructive",
        });
      }
    } finally {
      setStarting(false);
    }
  };

  const simulate = async () => {
    if (!paymentId) return;
    setSimulating(true);
    try {
      await devSimulatePayment(paymentId, "success");
      toast({ title: "Simulated M-Pesa callback sent" });
    } catch (err) {
      if (isApiError(err) && err.status === 404) {
        toast({ title: "Simulation unavailable", description: "API isn't running with MPESA_DRIVER=mock." });
      } else {
        toast({ title: "Simulation failed", description: errorMessage(err), variant: "destructive" });
      }
    } finally {
      setSimulating(false);
    }
  };

  const methods: { id: MethodId; label: string; sub: string; icon: typeof Smartphone; tone: string }[] = [];
  if (stkLive) {
    methods.push({
      id: "stk",
      label: "M-Pesa prompt",
      sub: "We send a PIN prompt to your phone",
      icon: Smartphone,
      tone: "bg-success-soft text-success",
    });
  }
  if (instr?.mpesa && instr.mpesa.type !== "paystack") {
    const isPaybill = instr.mpesa.type === "paybill";
    methods.push({
      id: "mpesa-manual",
      label: isPaybill ? "M-Pesa Paybill" : "M-Pesa Till",
      sub: isPaybill
        ? `Paybill ${instr.mpesa.paybill ?? ""} · account ${instr.mpesa.accountReference ?? instr.accountNumber}`
        : `Till ${instr.mpesa.tillNumber ?? ""}`,
      icon: Smartphone,
      tone: "bg-success-soft text-success",
    });
  }
  if (instr?.banks?.length) {
    methods.push({
      id: "bank",
      label: "Bank transfer",
      sub: `Pay to ${instr.banks[0].bankName} — staff match your statement`,
      icon: Building2,
      tone: "bg-muted text-foreground",
    });
  }
  for (const g of instr?.gateways ?? []) {
    const usd = g.currency === "USD" && g.kesPerUsd ? Math.ceil((payNow * 100) / g.kesPerUsd - 1e-9) / 100 : null;
    methods.push({
      id: `gw:${g.provider}`,
      label: g.label,
      sub: usd ? `${g.pays} · charged about US$${usd.toFixed(2)}` : g.pays,
      icon: CreditCard,
      tone: "bg-primary-soft text-primary",
    });
  }
  for (const o of instr?.otherMethods ?? []) {
    methods.push({
      id: `other:${o.id}`,
      label: o.label,
      sub: [o.number, o.reference ? `ref ${o.reference}` : null].filter(Boolean).join(" · "),
      icon: Wallet,
      tone: "bg-muted text-foreground",
    });
  }
  methods.push({
    id: "claim",
    label: "I've already paid",
    sub: "Submit your M-Pesa code or bank reference",
    icon: Receipt,
    tone: "bg-info-soft text-info",
  });

  const openCheckout = async (provider: string) => {
    setRedirecting(provider);
    try {
      const p = await startCheckout({
        provider,
        idempotencyKey: newIdempotencyKey(),
        planId: plan.id,
        voucherCode: voucher?.code,
        ...(chosen !== null ? { amount: chosen } : {}),
        returnOrigin: window.location.origin,
      });
      if (p.checkoutUrl) {
        window.location.assign(p.checkoutUrl);
        return;
      }
      await settle(p);
      setRedirecting(null);
    } catch (err) {
      toast({ title: "Couldn't open the payment page", description: errorMessage(err, "Try again or choose another way to pay."), variant: "destructive" });
      setRedirecting(null);
    }
  };

  const handleMethodSelect = (id: MethodId) => {
    if (redirecting || amountError) return;
    if (id.startsWith("gw:")) void openCheckout(id.slice(3));
    else if (id.startsWith("other:")) {
      setOtherId(id.slice(6));
      setStep("other");
    } else if (id === "stk") setStep("stk-form");
    else if (id === "claim") {
      setClaimVia(null);
      setStep("claim");
    }
    else {
      setInstructionsFor(id === "bank" ? "bank" : "mpesa");
      setStep("instructions");
    }
  };

  const canGoBack = step === "stk-form" || step === "instructions" || step === "claim" || step === "other";
  const partial = !!leftAfter;

  const shareReceipt = async () => {
    if (!finalPayment) return;
    const text = buildReceiptText({
      ispName,
      accountNumber: instr?.accountNumber ?? session?.user.accountNumber ?? "",
      amount: finalPayment.amount,
      amountReceived: finalPayment.amountReceived,
      providerRef: finalPayment.providerRef,
      leftToPay: leftAfter?.amount ?? 0,
      planName: plan.name,
      paidAt: finalPayment.completedAt ?? finalPayment.createdAt,
      method: methodLabel(finalPayment),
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
    <Sheet open={!!plan} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="bottom"
        className="rounded-t-2xl p-0 sm:max-w-md sm:rounded-2xl sm:right-4 sm:bottom-4 sm:top-auto sm:left-auto sm:h-auto md:right-8 md:bottom-8"
      >
        <div className="flex max-h-[90vh] flex-col">
          <div className="border-b border-border px-5 py-4">
            <SheetHeader className="text-left space-y-1">
              {canGoBack && (
                <button
                  type="button"
                  onClick={() => setStep("method")}
                  className="mb-1 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft className="h-4 w-4" /> Back
                </button>
              )}
              <SheetTitle className="text-xl font-semibold tracking-tight">
                {step === "success" ? (partial ? "Part payment received" : "Payment received") :
                  step === "failed" ? "Payment didn't go through" :
                    step === "claimed" ? "Payment submitted" :
                      `Pay for ${plan.name}`}
              </SheetTitle>
              <SheetDescription className="text-base">
                {step === "method" && "Choose how you'd like to pay."}
                {step === "stk-form" && "We'll send an M-Pesa prompt to your phone."}
                {step === "processing" && "Check your phone and enter your M-Pesa PIN."}
                {step === "success" && (partial
                  ? "Added to your account. Your internet starts or renews when the full price is paid."
                  : "We've confirmed your payment.")}
                {step === "failed" && "We couldn't complete this payment."}
                {step === "timeout" && "We haven't received a confirmation yet."}
                {step === "instructions" && (instructionsFor === "bank"
                  ? "Transfer to your ISP’s bank account, then submit your reference for approval."
                  : "Pay from your M-Pesa menu if the prompt fails.")}
                {step === "claim" && "Tell us about a payment you've already made."}
                {step === "other" && "Pay using these details, then send us your transaction code."}
                {step === "claimed" && "Our team will verify it shortly."}
              </SheetDescription>
            </SheetHeader>

            <div className="mt-3 space-y-1.5 rounded-xl bg-surface-sunken px-4 py-3">
              {!!change?.credit && change.subtotal !== undefined && (
                <>
                  <div className="flex items-baseline justify-between gap-3 text-sm text-muted-foreground">
                    <span>{plan.name}{change.period ? `, ${validityLabel(change.period)}` : ""}</span>
                    <Money amount={change.subtotal} />
                  </div>
                  <div className="flex items-baseline justify-between text-success">
                    <span className="text-xs">Unused days on your current plan</span>
                    <span className="text-sm font-semibold num">−{formatKesPlain(change.credit)}</span>
                  </div>
                </>
              )}
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm text-muted-foreground">{changeLabel(change)}</span>
                <Money
                  amount={basePrice}
                  className={cn("text-base font-semibold", (discount > 0 || credit !== 0) && "text-muted-foreground line-through")}
                />
              </div>
              {discount > 0 && (
                <div className="flex items-baseline justify-between text-success">
                  <span className="text-xs">{voucher ? `${voucher.code} (${voucherLabel(voucher)})` : "Offer"}</span>
                  <span className="text-sm font-semibold num">−{formatKesPlain(discount)}</span>
                </div>
              )}
              {credit > 0 && (
                <div className="flex items-baseline justify-between text-success">
                  <span className="text-xs">Already on your account</span>
                  <span className="text-sm font-semibold num">−{formatKesPlain(credit)}</span>
                </div>
              )}
              {credit < 0 && (
                <div className="flex items-baseline justify-between text-warning">
                  <span className="text-xs">Older unpaid amount</span>
                  <span className="text-sm font-semibold num">+{formatKesPlain(-credit)}</span>
                </div>
              )}
              {(discount > 0 || credit !== 0) && (
                <div className="flex items-baseline justify-between border-t border-border pt-2">
                  <span className="text-sm font-semibold">Left to pay</span>
                  <Money amount={payable} className="text-xl font-bold text-primary" />
                </div>
              )}
              {change && <ChangeTiming change={change} planName={plan.name} />}
              {blockedByPendingChange && (
                <p className="text-xs text-warning" role="alert">
                  You already have a plan change booked. Cancel it on the Plans page before choosing another plan.
                </p>
              )}
            </div>

            {session && (step === "method" || step === "stk-form" || step === "instructions") && (
              <p className="mt-2 text-xs text-muted-foreground">
                Account <span className="font-mono font-semibold">{instr?.accountNumber ?? session.user.accountNumber}</span>
                {" · "}
                {session.user.fullName.split(" ")[0]}
              </p>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {step === "method" && (
              <>
                <div className="mb-4 rounded-xl border border-border bg-card p-3">
                  {!voucher ? (
                    <>
                      <Label htmlFor="voucher" className="text-xs flex items-center gap-1">
                        <Tag className="h-3.5 w-3.5" /> Have a voucher?
                      </Label>
                      <div className="mt-1.5 flex gap-2">
                        <Input
                          id="voucher"
                          placeholder="Enter code"
                          value={voucherCode}
                          onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                          className="h-11 font-mono text-base"
                        />
                        <Button
                          size="lg"
                          variant="outline"
                          disabled={voucherCode.trim().length < 3 || validating}
                          onClick={() => applyVoucher(voucherCode)}
                        >
                          {validating ? "…" : "Apply"}
                        </Button>
                      </div>
                      {voucherError && <p className="mt-1.5 text-sm text-danger" role="alert">{voucherError}</p>}
                    </>
                  ) : (
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Badge variant="success" className="font-mono">{voucher.code}</Badge>
                        <span className="text-xs text-muted-foreground">{voucherLabel(voucher)}</span>
                      </div>
                      <Button variant="ghost" size="icon" className="h-11 w-11" onClick={removeVoucher} aria-label="Remove voucher">
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>

                {payable > 0 && change && (
                  <div className="mb-4 space-y-1.5">
                    <Label htmlFor="pay-amount">Amount to pay now (KES)</Label>
                    <Input
                      id="pay-amount"
                      type="text"
                      inputMode="numeric"
                      className="h-12 text-base num"
                      value={typedAmount ?? String(payable)}
                      onChange={(e) => setTypedAmount(e.target.value.replace(/[^\d]/g, ""))}
                      aria-invalid={!!amountError}
                      aria-describedby="pay-amount-help"
                    />
                    <p id="pay-amount-help" className={cn("text-sm", amountError ? "text-danger" : "text-muted-foreground")} role={amountError ? "alert" : undefined}>
                      {amountError ??
                        (payNow < payable
                          ? "This is a part payment. It stays on your account, and your internet starts or renews when the full price is paid."
                          : payNow > payable
                            ? "What you pay above the price stays on your account."
                            : "You can pay less now and the rest later. Your internet starts or renews when the full price is paid.")}
                    </p>
                  </div>
                )}

                {changeError && !blockedByPendingChange ? (
                  <Alert variant="destructive">
                    <AlertDescription className="space-y-3">
                      <p>{errorMessage(changeError, "Couldn't work out what is left to pay. Check your connection and try again.")}</p>
                      <Button variant="outline" size="lg" onClick={() => retryQuote()}>Try again</Button>
                    </AlertDescription>
                  </Alert>
                ) : instrLoading || (!change && !changeError) ? (
                  <div className="flex items-center justify-center py-10 text-base text-muted-foreground">
                    <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading payment options…
                  </div>
                ) : instrError ? (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {errorMessage(instrError, "Couldn't load payment options. Check your connection and try again.")}
                    </AlertDescription>
                  </Alert>
                ) : payable === 0 ? (
                  <div className="space-y-3">
                    <Alert>
                      <AlertDescription>
                        {discount > 0 && discount >= basePrice
                          ? "This voucher covers the full plan. Confirm to activate."
                          : "Your account credit covers this plan. Confirm to activate."}
                      </AlertDescription>
                    </Alert>
                    <Button size="xl" className="w-full" disabled={starting} onClick={() => startPayment()}>
                      {starting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      Activate {plan.name}
                    </Button>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {methods.map((m) => {
                      const Icon = m.icon;
                      return (
                        <li key={m.id}>
                          <button
                            type="button"
                            onClick={() => handleMethodSelect(m.id)}
                            className="flex min-h-[56px] w-full items-center gap-3 rounded-xl border border-border bg-card p-4 text-left transition-colors duration-fast hover:border-primary/40 hover:bg-primary-soft/40"
                          >
                            <span className={cn("grid h-11 w-11 place-items-center rounded-lg", m.tone)}>
                              <Icon className="h-5 w-5" aria-hidden />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold">{m.label}</p>
                              <p className="text-sm text-muted-foreground line-clamp-2">{m.sub}</p>
                            </div>
                            {redirecting && m.id === `gw:${redirecting}` && <Loader2 className="h-5 w-5 animate-spin text-primary" aria-label="Opening payment page" />}
                          </button>
                        </li>
                      );
                    })}
                    {methods.length === 1 && (
                      <li className="rounded-xl bg-surface-sunken p-4 text-sm">
                        {ispName} can't take payments here right now.{" "}
                        {callHref ? <>Call <a href={callHref} className="font-medium underline">{branding?.supportPhone}</a> to pay.</> : "Open Support to get help."}
                      </li>
                    )}
                  </ul>
                )}
              </>
            )}

            {step === "stk-form" && (
              <form
                onSubmit={phoneForm.handleSubmit((d) => startPayment({ phone: d.phone }))}
                className="space-y-4"
                noValidate
              >
                <div className="space-y-2">
                  <Label htmlFor="phone">M-Pesa number</Label>
                  <Input
                    id="phone"
                    type="tel"
                    inputMode="numeric"
                    className="h-12 text-base"
                    placeholder="0712 345 678"
                    aria-invalid={!!phoneForm.formState.errors.phone}
                    {...phoneForm.register("phone")}
                  />
                  {phoneForm.formState.errors.phone && (
                    <p className="text-sm text-danger" role="alert">{phoneForm.formState.errors.phone.message}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Pre-filled from your account. You can use a different Safaricom number.
                  </p>
                </div>
                <Button type="submit" size="xl" className="w-full" disabled={starting}>
                  {starting
                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Sending prompt…</>
                    : <>Send <Money amount={payNow} /> prompt</>}
                </Button>
                {isManualMpesa(instr?.mpesa ?? null) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    className="w-full"
                    onClick={() => { setInstructionsFor("mpesa"); setStep("instructions"); }}
                  >
                    Pay from M-Pesa menu instead
                  </Button>
                )}
              </form>
            )}

            {step === "instructions" && instr && (
              <InstructionsView
                instr={instr}
                which={instructionsFor}
                amount={payOutside}
                hasVoucher={!!voucher}
                ispName={ispName}
                onClaim={() => setStep("claim")}
                onClose={onClose}
              />
            )}

            {step === "other" && (() => {
              const o = instr?.otherMethods?.find((x) => x.id === otherId);
              if (!o) return null;
              return (
                <div className="space-y-3">
                  <div className="rounded-xl border border-border bg-card p-4">
                    <p className="mb-2 font-semibold">{o.label}</p>
                    <CopyRow label="Pay to" value={o.number} />
                    {o.accountName && <CopyRow label="Name" value={o.accountName} mono={false} />}
                    {o.reference && <CopyRow label="Reference" value={o.reference} />}
                    <CopyRow label="Amount (KES)" value={String(payOutside)} />
                    {o.instructions && <p className="mt-3 whitespace-pre-line text-sm text-muted-foreground">{o.instructions}</p>}
                  </div>
                  <Button size="xl" className="w-full" onClick={() => { setClaimVia({ id: o.id, label: o.label }); setStep("claim"); }}>
                    I've paid: send my transaction code
                  </Button>
                </div>
              );
            })()}

            {step === "claim" && (
              <ClaimForm
                via={claimVia}
                defaultAmount={payOutside}
                defaultProvider={instr?.mpesa || !instr?.banks?.length ? "mpesa" : "bank"}
                onSubmitted={(p) => {
                  setFinalPayment(p);
                  setStep("claimed");
                  refreshAccount();
                }}
              />
            )}

            {step === "processing" && (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <div className="grid h-16 w-16 place-items-center rounded-full bg-primary-soft text-primary">
                  <Loader2 className="h-7 w-7 animate-spin" />
                </div>
                <p className="mt-5 text-lg font-semibold">Waiting for your M-Pesa PIN…</p>
                <p className="mt-1 max-w-xs text-base text-muted-foreground">
                  {finalPayment?.customerMessage ?? "Check your phone for the M-Pesa prompt and enter your PIN."}
                </p>
                <p className="mt-4 font-mono text-2xl font-semibold num tabular-nums" aria-live="polite">
                  {countdown}s
                </p>
                {slowHint && (
                  <p className="mt-2 text-sm text-muted-foreground">Still waiting…</p>
                )}
                {countdown === 0 && instr?.mpesa && (
                  <div className="mt-4 w-full space-y-2">
                    <Alert variant="warning">
                      <AlertDescription>
                        Didn't get the prompt? Pay via Paybill / Till using the account number below, then tap "I've already paid".
                      </AlertDescription>
                    </Alert>
                    <Button
                      variant="outline"
                      size="lg"
                      className="w-full"
                      onClick={() => { setInstructionsFor("mpesa"); setStep("instructions"); }}
                    >
                      Show Paybill instructions
                    </Button>
                  </div>
                )}
                {import.meta.env.DEV && (
                  <Button variant="outline" size="sm" className="mt-6" onClick={simulate} disabled={simulating}>
                    {simulating ? "Simulating…" : "Simulate payment (dev)"}
                  </Button>
                )}
              </div>
            )}

            {step === "timeout" && (
              <div className="text-center">
                <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-warning-soft text-warning">
                  <Clock className="h-8 w-8" />
                </div>
                <p className="mt-4 text-lg font-semibold">Still waiting for M-Pesa</p>
                <p className="mt-1 text-base text-muted-foreground">
                  If you entered your PIN, the payment will show under Payments once M-Pesa confirms it.
                  If money left your account, use "I've already paid" with the M-Pesa code from your SMS.
                </p>
                <div className="mt-5 grid grid-cols-2 gap-2">
                  <Button variant="outline" size="lg" onClick={onClose}>Close</Button>
                  <Button size="lg" onClick={() => setStep("claim")}>I've already paid</Button>
                </div>
              </div>
            )}

            {step === "success" && finalPayment && (
              <div className="text-center">
                <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-success-soft text-success">
                  <CheckCircle2 className="h-8 w-8" />
                </div>
                <p className="mt-4 text-lg font-semibold">
                  {partial ? "Part payment received" : "You're paid up"}
                </p>
                <p className="mt-1 text-base text-muted-foreground">
                  {leftAfter
                    ? `We received ${formatKesPlain(finalPayment.amountReceived ?? 0)}. ${formatKesPlain(leftAfter.amount)} is left to pay${leftAfter.planName ? ` for ${leftAfter.planName}` : ""}.`
                    : change?.mode === "upgrade_now"
                      ? `You're now on ${plan.name} until ${formatAppDate(change.expiresAt)}.`
                      : change?.mode === "scheduled"
                        ? `${plan.name} starts on ${formatAppDate(change.effectiveAt)}, when your current plan ends.`
                        : `Your ${plan.name} plan is paid for ${validityLabel(change?.period ?? validityOf(plan))}.`}
                </p>
                <div className="mt-5 rounded-xl border border-border bg-surface-sunken p-4 text-left text-sm">
                  <Row label="Amount" value={<Money amount={finalPayment.amountReceived ?? finalPayment.amount} className="font-semibold" />} />
                  {leftAfter && <Row label="Left to pay" value={<Money amount={leftAfter.amount} className="font-semibold" />} />}
                  <Row label="Method" value={methodLabel(finalPayment)} />
                  {finalPayment.providerRef && (
                    <Row label="M-Pesa code" value={finalPayment.providerRef} mono />
                  )}
                </div>
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <Button variant="outline" size="lg" onClick={shareReceipt}>
                    <Share2 className="mr-1.5 h-4 w-4" /> Share receipt
                  </Button>
                  <Button size="xl" className="w-full" onClick={onClose}>Done</Button>
                </div>
              </div>
            )}

            {step === "failed" && (
              <div className="text-center">
                <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-danger-soft text-danger">
                  <XCircle className="h-8 w-8" />
                </div>
                <p className="mt-4 text-lg font-semibold">
                  {finalPayment?.status === "cancelled" ? "Payment cancelled" :
                    finalPayment?.status === "expired" ? "Prompt expired" : "Payment failed"}
                </p>
                <p className="mt-1 text-base text-muted-foreground">
                  {finalPayment?.failureReason ?? "The payment wasn't completed. Try again or pay from the M-Pesa menu."}
                </p>
                <div className="mt-5 grid grid-cols-2 gap-2">
                  <Button variant="outline" size="lg" onClick={onClose}>Cancel</Button>
                  <Button size="lg" onClick={() => setStep("method")}>Try again</Button>
                </div>
              </div>
            )}

            {step === "claimed" && (
              <div className="text-center">
                <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-info-soft text-info">
                  <Clock className="h-8 w-8" />
                </div>
                <p className="mt-4 text-lg font-semibold">Awaiting staff approval</p>
                <p className="mt-1 text-base text-muted-foreground">
                  We'll match your reference. Your account updates only after approval.
                </p>
                {(finalPayment?.providerRef ?? finalPayment?.claimedRef) && (
                  <div className="mt-5 rounded-xl border border-border bg-surface-sunken p-4 text-left text-sm">
                    <Row label="Reference" value={finalPayment.providerRef ?? finalPayment.claimedRef ?? ""} mono />
                    <Row label="Amount" value={<Money amount={finalPayment.amount} className="font-semibold" />} />
                  </div>
                )}
                <Button size="xl" className="mt-5 w-full" onClick={onClose}>Done</Button>
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function methodLabel(p: Payment): string {
  switch (p.method) {
    case "stk":
    case "c2b":
      return "M-Pesa";
    case "voucher":
      return "Voucher";
    case "credit":
      return "Account credit";
    default:
      return p.provider === "bank" ? "Bank" : p.provider.toUpperCase();
  }
}

function InstructionsView({
  instr, which, amount, hasVoucher, ispName, onClaim, onClose,
}: {
  instr: PaymentInstructions;
  which: "mpesa" | "bank";
  amount: number;
  hasVoucher: boolean;
  ispName: string;
  onClaim: () => void;
  onClose: () => void;
}) {
  // Paystack accounts are prompt-only: there's no number to pay to by hand.
  const m = isManualMpesa(instr.mpesa) ? instr.mpesa : null;
  const needsClaim = which === "bank" || !m?.autoConfirm || m.type === "till";
  const account = m?.accountReference ?? instr.accountNumber;

  const share = async () => {
    const text = which === "mpesa" && m
      ? buildPayInstructionsText({
          ispName,
          amount,
          type: m.type,
          paybill: m.paybill,
          till: m.tillNumber,
          account,
        })
      : [
          `Pay ${ispName}`,
          `Amount: ${formatKesPlain(amount)}`,
          ...instr.banks.flatMap((b) => [
            `Bank: ${b.bankName}`,
            `Account name: ${b.accountName}`,
            `Account: ${b.accountNumber}`,
            `Reference: ${instr.accountNumber}`,
          ]),
          "",
          "Part payments stay on your account. Your internet renews when the full price is paid.",
        ].join("\n");
    try {
      if (navigator.share) await navigator.share({ title: `${ispName} payment`, text });
      else {
        await copyText(text);
        toast({ title: "Instructions copied" });
      }
    } catch { /* cancelled */ }
  };

  return (
    <div className="space-y-3 text-sm">
      {which === "mpesa" && m && (
        <div className="rounded-xl border border-border bg-surface-sunken px-4 py-3 space-y-1">
          <p className="text-xs text-muted-foreground">Pay to</p>
          <p className="font-semibold">{m.displayName}</p>
          {m.type === "paybill" ? (
            <>
              <CopyRow label="Paybill number" value={m.paybill ?? "—"} />
              <CopyRow label="Account number" value={account} />
            </>
          ) : (
            <CopyRow label="Till number" value={m.tillNumber ?? "—"} />
          )}
          <div className="flex items-center justify-between py-1.5">
            <span className="text-xs text-muted-foreground">Amount</span>
            <Money amount={amount} className="text-lg font-bold" />
          </div>
        </div>
      )}

      {which === "bank" && (
        <>
          <Alert>
            <AlertDescription>
              Use only the account details below from your ISP. Never share your bank username, password, or card number — NetPort and your ISP will never ask for them.
            </AlertDescription>
          </Alert>
          {instr.banks.map((b) => (
            <div key={b.id} className="rounded-xl border border-border bg-surface-sunken px-4 py-3 space-y-1">
              <p className="font-semibold">{b.bankName}</p>
              <CopyRow label="Account name" value={b.accountName} mono={false} />
              <CopyRow label="Account number" value={b.accountNumber} />
              {b.branch && <Row label="Branch" value={b.branch} />}
              {b.swiftCode && <CopyRow label="SWIFT" value={b.swiftCode} />}
              {b.bankPaybill && <CopyRow label="Bank Paybill (M-Pesa)" value={b.bankPaybill} />}
              <CopyRow label="Payment reference" value={instr.accountNumber} />
              <div className="flex items-center justify-between py-1.5">
                <span className="text-xs text-muted-foreground">Amount</span>
                <Money amount={amount} className="text-lg font-bold" />
              </div>
              {b.instructions && <p className="pt-1 text-xs text-muted-foreground">{b.instructions}</p>}
            </div>
          ))}
        </>
      )}

      <Alert>
        <AlertDescription>
          {which === "mpesa" && m?.type === "paybill"
            ? <>Use account <span className="font-mono font-semibold">{account}</span> so we can match your payment. </>
            : which === "bank"
              ? <>Quote <span className="font-mono font-semibold">{instr.accountNumber}</span> as your bank reference, then tap &quot;I&apos;ve already paid&quot;. Staff approve after statement match. </>
              : <>Quote <span className="font-mono font-semibold">{instr.accountNumber}</span> as your reference. </>}
          A part payment stays on your account. Your internet starts or renews when the full price is paid.
          {hasVoucher && " Vouchers apply only to in-app M-Pesa prompts."}
        </AlertDescription>
      </Alert>

      {needsClaim && (
        <p className="text-sm text-muted-foreground">
          After paying, tap "I've already paid" and enter your transaction code.
        </p>
      )}

      <Button variant="outline" size="lg" className="w-full" onClick={share}>
        <Share2 className="mr-1.5 h-4 w-4" /> Share instructions
      </Button>
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onClose} variant="outline" size="lg">Close</Button>
        <Button onClick={onClaim} size="lg">I've already paid</Button>
      </div>
    </div>
  );
}

const MPESA_CODE = /^[A-Z0-9]{10}$/i;
const BANK_REF = /^[A-Za-z0-9-]{6,40}$/;

function ClaimForm({
  via, defaultAmount, defaultProvider, onSubmitted,
}: {
  /** Paid through one of the ISP's other ways to pay. */
  via?: { id: string; label: string } | null;
  defaultAmount: number;
  defaultProvider: "mpesa" | "bank";
  onSubmitted: (p: Payment) => void;
}) {
  const [provider, setProvider] = useState<"mpesa" | "bank">(defaultProvider);
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState(defaultAmount > 0 ? String(defaultAmount) : "");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ref = reference.trim();
  const amt = Number(amount);
  const refError = !ref
    ? null
    : via
      ? (BANK_REF.test(ref) ? null : "Use 6–40 letters, numbers or dashes, exactly as on your receipt")
      : provider === "mpesa"
      ? (MPESA_CODE.test(ref) ? null : "M-Pesa codes are 10 letters and numbers, e.g. TKL3ABC12X")
      : (BANK_REF.test(ref) ? null : "Use 6–40 letters, numbers or dashes, exactly as on your receipt");
  const amountError = amount && (!Number.isInteger(amt) || amt < 1) ? "Enter a whole amount in KES" : null;
  const canSubmit = !!ref && !refError && !!amount && !amountError && !submitting;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const p = await claimPayment({
        provider: via ? "other" : provider,
        methodId: via?.id,
        reference: provider === "mpesa" && !via ? ref.toUpperCase() : ref,
        amount: amt,
        note: note.trim() || undefined,
      });
      onSubmitted(p);
    } catch (err) {
      setError(errorMessage(err, "Couldn't submit. Check your connection and try again."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {via ? (
        <p className="rounded-xl border border-border bg-card p-3 text-sm">Paid via <strong>{via.label}</strong></p>
      ) : (
      <div className="grid grid-cols-2 gap-2">
        {(["mpesa", "bank"] as const).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setProvider(p)}
            className={cn(
              "flex min-h-12 items-center justify-center gap-2 rounded-xl border p-3 text-sm font-semibold transition-colors",
              provider === p ? "border-primary bg-primary-soft text-primary" : "border-border bg-card",
            )}
          >
            {p === "mpesa" ? <Smartphone className="h-4 w-4" /> : <Building2 className="h-4 w-4" />}
            {p === "mpesa" ? "M-Pesa" : "Bank"}
          </button>
        ))}
      </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="claim-ref">{via ? "Transaction code or reference" : provider === "mpesa" ? "M-Pesa transaction code" : "Bank reference"}</Label>
        <Input
          id="claim-ref"
          className="h-12 font-mono text-base uppercase"
          placeholder={provider === "mpesa" ? "TKL3ABC12X" : "FT24123ABC"}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          maxLength={40}
          aria-invalid={!!refError}
        />
        {refError && <p className="text-sm text-danger" role="alert">{refError}</p>}
      </div>
      <div className="space-y-2">
        <Label htmlFor="claim-amount">Amount paid (KES)</Label>
        <Input
          id="claim-amount"
          inputMode="numeric"
          className="h-12 text-base"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))}
          aria-invalid={!!amountError}
        />
        {amountError && <p className="text-sm text-danger" role="alert">{amountError}</p>}
      </div>
      <div className="space-y-2">
        <Label htmlFor="claim-note">Note <span className="text-xs font-normal text-muted-foreground">(optional)</span></Label>
        <Textarea id="claim-note" rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} className="text-base" />
      </div>
      <p className="text-xs text-muted-foreground">
        Claims are checked by staff before your account is updated.
      </p>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      <Button type="submit" size="xl" className="w-full" disabled={!canSubmit}>
        {submitting ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Submitting…</> : "Submit for approval"}
      </Button>
    </form>
  );
}

function Row({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("font-semibold text-right", mono && "font-mono num text-xs")}>{value}</span>
    </div>
  );
}

function changeLabel(change: PlanChangeQuote | undefined): string {
  if (change?.mode === "upgrade_now") return "Upgrade difference";
  if (change?.mode === "scheduled") return "Next period";
  if (change?.mode === "restart_now") return "New plan after credit";
  return "Plan price";
}

/** One honest line about when the plan takes effect. */
function ChangeTiming({ change, planName }: { change: PlanChangeQuote; planName: string }) {
  const text =
    change.mode === "upgrade_now"
      ? `Switches to ${planName} now. You only pay the difference for the days left; your renewal date stays ${formatAppDate(change.expiresAt)}.`
      : change.mode === "scheduled"
        ? `Starts ${formatAppDate(change.effectiveAt)} when your current plan ends. You keep today's speed until then.`
        : change.mode === "restart_now"
          ? `Switches to ${planName} now and starts a fresh period until ${formatAppDate(change.expiresAt)}. Unused days on your current plan are taken off the price.`
          : change.mode === "renewal"
            ? `Adds ${change.period ? validityLabel(change.period) : `${change.periodDays} days`} after your current expiry.`
            : null;
  if (!text) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}
