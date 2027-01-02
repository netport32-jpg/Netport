import { RefundsLink } from "@/components/landing/RefundsLink";
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, CreditCard, Landmark, Loader2, Smartphone, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { adminApi, type SaasCheckout, type SaasPlatformPayment, type SaasReceivingPublic, type SaasStkStarted } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

type Method = "stk" | "checkout" | "manual";

/** How long to follow an M-Pesa prompt before offering "I paid but it isn't showing". */
const WAIT_MS = 150_000;
const POLL_MS = 4_000;

/**
 * How an ISP pays NetPort. They choose a way, press Pay, and the payment is confirmed on its own:
 * an M-Pesa prompt is followed until M-Pesa answers, Paystack sends them back here. A receipt
 * code is asked for only for money sent outside these buttons, or when a payment never shows up.
 */
export function PayNetPort({
  amountKes,
  receiving,
  accountHint,
  defaultPhone,
  checkout,
  stk,
  claim,
  onPaid,
  disabled,
  payLabel,
}: {
  amountKes: number;
  receiving: SaasReceivingPublic;
  accountHint: string;
  defaultPhone: string;
  checkout: () => Promise<SaasCheckout>;
  stk: (phone: string) => Promise<SaasStkStarted>;
  /** Paid by Paybill, Till or bank transfer: the code from the receipt. */
  claim: (provider: "mpesa" | "bank", reference: string) => Promise<unknown>;
  onPaid?: () => void;
  disabled?: boolean;
  /** Button text before the amount, e.g. "Pay" or "Pay and start". */
  payLabel?: string;
}) {
  const methods: Method[] = [
    ...(receiving.stkAvailable ? (["stk"] as const) : []),
    ...(receiving.checkoutAvailable ? (["checkout"] as const) : []),
    ...(receiving.mpesaEnabled || receiving.bankEnabled || (!receiving.stkAvailable && !receiving.checkoutAvailable) ? (["manual"] as const) : []),
  ];
  const [method, setMethod] = useState<Method>(methods[0] ?? "manual");
  const [phone, setPhone] = useState(defaultPhone);
  const [attempt, setAttempt] = useState<SaasPlatformPayment | null>(null);

  const go = useMutation({
    mutationFn: checkout,
    onSuccess: (r) => window.location.assign(r.url),
    onError: (e) => toast({ title: "Couldn't open the payment page", description: errorMessage(e), variant: "destructive" }),
  });
  const push = useMutation({
    mutationFn: () => stk(phone.trim()),
    onSuccess: (r) => setAttempt(r),
    onError: (e) => toast({ title: "Couldn't send the M-Pesa prompt", description: errorMessage(e), variant: "destructive" }),
  });

  if (attempt) {
    return (
      <StkProgress
        attempt={attempt}
        amountKes={amountKes}
        onDone={() => onPaid?.()}
        onRetry={() => setAttempt(null)}
      />
    );
  }

  const label = payLabel ?? "Pay";
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">How do you want to pay?</legend>
        <RadioGroup value={method} onValueChange={(v) => setMethod(v as Method)} className="grid gap-2 md:grid-cols-3">
          {methods.map((m) => (
            <Label
              key={m}
              htmlFor={`pay-${m}`}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal",
                method === m ? "border-primary bg-primary-soft/40" : "border-border",
              )}
            >
              <RadioGroupItem id={`pay-${m}`} value={m} className="mt-1" />
              <span>
                <span className="flex items-center gap-1.5 font-semibold">
                  {m === "stk" ? <Smartphone className="h-4 w-4" aria-hidden /> : m === "checkout" ? <CreditCard className="h-4 w-4" aria-hidden /> : <Landmark className="h-4 w-4" aria-hidden />}
                  {METHOD_TITLE[m]}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{METHOD_HINT[m]}</span>
              </span>
            </Label>
          ))}
        </RadioGroup>
      </fieldset>
      <RefundsLink />

      {method === "stk" && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[14rem] flex-1">
            <Label htmlFor="pay-phone">Safaricom number to send the prompt to</Label>
            <Input id="pay-phone" className="mt-1" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" />
          </div>
          <Button disabled={disabled || push.isPending || phone.trim().length < 9 || amountKes < 1} onClick={() => push.mutate()}>
            {push.isPending ? "Sending…" : <>{label} <Money amount={amountKes} /></>}
          </Button>
        </div>
      )}

      {method === "checkout" && (
        <Button disabled={disabled || go.isPending || amountKes < 1} onClick={() => go.mutate()}>
          {go.isPending ? "Opening…" : <>{label} <Money amount={amountKes} /></>}
        </Button>
      )}

      {method === "manual" && <ManualPay receiving={receiving} accountHint={accountHint} amountKes={amountKes} disabled={disabled} claim={claim} />}
    </div>
  );
}

const METHOD_TITLE: Record<Method, string> = {
  stk: "M-Pesa prompt",
  checkout: "Card, M-Pesa or bank",
  manual: "Paybill, Till or bank transfer",
};
const METHOD_HINT: Record<Method, string> = {
  stk: "We send a prompt to your phone. Enter your PIN and it's done.",
  checkout: "On Paystack's secure page. Confirmed straight away.",
  manual: "Send it yourself, then tell us the code from the receipt.",
};

/** Follows one M-Pesa prompt until M-Pesa answers, with a way out if it never does. */
function StkProgress({
  attempt,
  amountKes,
  onDone,
  onRetry,
}: {
  attempt: SaasPlatformPayment;
  amountKes: number;
  onDone: () => void;
  onRetry: () => void;
}) {
  const [p, setP] = useState(attempt);
  const [timedOut, setTimedOut] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const started = useRef(Date.now());
  const done = useRef(false);

  useEffect(() => {
    if (p.status !== "processing") return;
    const t = window.setTimeout(async () => {
      try {
        const next = await adminApi.getSaasPayment(p.id);
        setP(next);
      } catch {
        // Keep waiting; a short network blip must not look like a failed payment.
      }
      if (Date.now() - started.current > WAIT_MS) setTimedOut(true);
    }, POLL_MS);
    return () => window.clearTimeout(t);
  }, [p]);

  useEffect(() => {
    if (p.status === "success" && !done.current) {
      done.current = true;
      onDone();
    }
  }, [p.status, onDone]);

  if (p.status === "success") {
    return (
      <Outcome tone="success" title="Payment received">
        <Money amount={p.amountKes} /> is on your account. Thank you.
      </Outcome>
    );
  }
  if (p.status === "pending_approval") {
    return (
      <Outcome tone="info" title="Thanks, we're checking it">
        NetPort matches it with M-Pesa within one working day. Your account stays open meanwhile.
      </Outcome>
    );
  }

  const failed = p.status === "failed" || p.status === "rejected";
  return (
    <div className="space-y-4" aria-live="polite">
      {failed ? (
        <Outcome tone="danger" title="The payment didn't go through">
          Nothing was taken, or M-Pesa will reverse it. Check the number and your M-Pesa balance, then try again.
        </Outcome>
      ) : (
        <div className="flex items-start gap-3 rounded-lg border border-border p-4">
          <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-primary" aria-hidden />
          <div>
            <p className="font-semibold">Check your phone</p>
            <p className="text-sm text-muted-foreground">
              Enter your M-Pesa PIN to pay <Money amount={amountKes} />. This page updates by itself.
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {(failed || timedOut) && (
          <Button variant={failed ? "default" : "outline"} onClick={onRetry}>
            Try again
          </Button>
        )}
        {(failed || timedOut) && !claiming && (
          <Button variant="ghost" onClick={() => setClaiming(true)}>
            I paid but it isn't showing
          </Button>
        )}
      </div>
      {claiming && <ClaimAttempt paymentId={p.id} onClaimed={setP} />}
    </div>
  );
}

/** The only place a receipt code is asked for after pressing Pay: one payment we could not confirm. */
function ClaimAttempt({ paymentId, onClaimed }: { paymentId: string; onClaimed: (p: SaasPlatformPayment) => void }) {
  const [ref, setRef] = useState("");
  const send = useMutation({
    mutationFn: () => adminApi.claimSaasPayment(paymentId, { reference: ref.trim() }),
    onSuccess: onClaimed,
    onError: (e) => toast({ title: "Couldn't send it", description: errorMessage(e), variant: "destructive" }),
  });
  return (
    <div className="rounded-lg border border-border p-4">
      <Label htmlFor="attempt-ref">M-Pesa code from the confirmation SMS</Label>
      <div className="mt-1 flex flex-wrap gap-2">
        <Input id="attempt-ref" className="max-w-xs uppercase" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. SLK4H7XQ2P" />
        <Button variant="outline" disabled={ref.trim().length < 6 || send.isPending} onClick={() => send.mutate()}>
          Send to NetPort
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">We match it with M-Pesa and add the payment to your account. Each code can be used once.</p>
    </div>
  );
}

function ManualPay({
  receiving,
  accountHint,
  amountKes,
  disabled,
  claim,
}: {
  receiving: SaasReceivingPublic;
  accountHint: string;
  amountKes: number;
  disabled?: boolean;
  claim: (provider: "mpesa" | "bank", reference: string) => Promise<unknown>;
}) {
  const [ref, setRef] = useState("");
  const [provider, setProvider] = useState<"mpesa" | "bank">(receiving.mpesaEnabled ? "mpesa" : "bank");
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: () => claim(provider, ref.trim()),
    onSuccess: () => {
      setRef("");
      setSent(true);
    },
    onError: (e) => toast({ title: "Couldn't send it", description: errorMessage(e), variant: "destructive" }),
  });

  if (sent) {
    return (
      <Outcome tone="info" title="Thanks, we're checking it">
        NetPort confirms transfers within one working day. Your account stays open meanwhile.
      </Outcome>
    );
  }
  return (
    <div className="space-y-4 rounded-lg border border-border p-4">
      <p className="text-sm">
        Send <Money amount={amountKes} className="font-semibold" /> to:
      </p>
      <Instructions receiving={receiving} accountHint={accountHint} />
      {(receiving.mpesaEnabled || receiving.bankEnabled) && (
        <div className="grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
          <div>
            <Label htmlFor="claim-how">Paid by</Label>
            <select
              id="claim-how"
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={provider}
              onChange={(e) => setProvider(e.target.value as "mpesa" | "bank")}
            >
              {receiving.mpesaEnabled && <option value="mpesa">M-Pesa</option>}
              {receiving.bankEnabled && <option value="bank">Bank</option>}
            </select>
          </div>
          <div>
            <Label htmlFor="claim-ref">{provider === "mpesa" ? "M-Pesa code from the SMS" : "Bank reference"}</Label>
            <Input
              id="claim-ref"
              className="mt-1 uppercase"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              placeholder={provider === "mpesa" ? "e.g. SLK4H7XQ2P" : "e.g. FT2534…"}
            />
          </div>
          <Button variant="outline" disabled={disabled || ref.trim().length < 6 || send.isPending} onClick={() => send.mutate()}>
            I've paid
          </Button>
        </div>
      )}
    </div>
  );
}

function Outcome({ tone, title, children }: { tone: "success" | "danger" | "info"; title: string; children: React.ReactNode }) {
  const Icon = tone === "success" ? CheckCircle2 : tone === "danger" ? XCircle : Loader2;
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-3 rounded-lg border p-4",
        tone === "success" && "border-success/40 bg-success/10",
        tone === "danger" && "border-danger/40 bg-danger-soft",
        tone === "info" && "border-border bg-muted/40",
      )}
    >
      <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", tone === "success" && "text-success", tone === "danger" && "text-danger", tone === "info" && "text-muted-foreground")} aria-hidden />
      <div>
        <p className="font-semibold">{title}</p>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}

function Instructions({ receiving, accountHint }: { receiving: SaasReceivingPublic; accountHint: string }) {
  if (!receiving.mpesaEnabled && !receiving.bankEnabled) {
    return <p className="text-sm text-muted-foreground">NetPort's Paybill and bank details aren't published yet. Use one of the other ways, or write to support.</p>;
  }
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-2">
      {receiving.mpesaEnabled && (
        <div>
          <p className="font-semibold">M-Pesa {receiving.mpesaInstrument === "paybill" ? "Paybill" : "Till"}</p>
          {receiving.mpesaInstrument === "paybill" ? (
            <>
              <p className="tabular-nums">
                Business number <b>{receiving.mpesaShortcode ?? "—"}</b>
              </p>
              <p>
                Account <b>{receiving.mpesaAccountLabel || accountHint}</b>
              </p>
            </>
          ) : (
            <p className="tabular-nums">
              Till number <b>{receiving.mpesaTillNumber ?? receiving.mpesaShortcode ?? "—"}</b>
            </p>
          )}
        </div>
      )}
      {receiving.bankEnabled && (
        <div>
          <p className="font-semibold">Bank transfer</p>
          <p>
            {receiving.bankName} · {receiving.bankAccountName}
          </p>
          <p className="tabular-nums">{receiving.bankAccountNumber}</p>
          {receiving.bankBranch && <p>{receiving.bankBranch}</p>}
        </div>
      )}
      {receiving.instructionsNote && <p className="text-muted-foreground sm:col-span-2">{receiving.instructionsNote}</p>}
    </div>
  );
}
