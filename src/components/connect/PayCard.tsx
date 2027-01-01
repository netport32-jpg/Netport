import { useEffect, useRef, useState } from "react";
import { ChevronDown, CreditCard, Loader2, Phone } from "lucide-react";
import { CopyRow } from "@/components/customer/CopyRow";
import { telHref } from "@/components/customer/helpers";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage, newIdempotencyKey } from "@/lib/api";
import {
  answerUnknown, checkoutBack, cleanPhone, connectApi, isOpenPayment, isSettling, kes, paidSoFar, rememberCheckout, trackHref,
  type TrackPayment, type Tracking,
} from "@/lib/connect-api";
import { cn } from "@/lib/utils";

/** An M-Pesa prompt lasts about this long on the phone. */
const PROMPT_MS = 60_000;

const NO_MESSAGE: Record<string, string> = {
  cancelled: "You closed the prompt, so nothing was paid.",
  expired: "The prompt ran out of time before the PIN was entered.",
};

const maskOwn = (p: string) => `${p.slice(0, 4)} *** ${p.slice(-3)}`;

/**
 * Paying from the tracking page. Never two prompts for one tap: the button is off while a prompt is
 * open, and a try whose answer was lost keeps its key, so asking again finds the same payment.
 */
export function PayCard({ token, t, refresh, onLatest }: {
  token: string;
  t: Tracking & { payment: TrackPayment };
  /** Asks the server again; undefined when it could not be reached. */
  refresh: () => Promise<Tracking | undefined>;
  onLatest: (latest: NonNullable<TrackPayment["latest"]>) => Promise<void>;
}) {
  const p = t.payment;
  const callHref = telHref(t.supportPhone);
  const latest = p.latest;
  const [other, setOther] = useState(false);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [sentTo, setSentTo] = useState<{ id: string; phone: string } | null>(null);
  const [late, setLate] = useState(false);
  const busy = useRef(false);
  /** The try that has no answer yet. */
  const attempt = useRef<{ key: string; phone: string } | null>(null);
  const checkoutKeys = useRef<Record<string, string>>({});

  const open = isOpenPayment(latest?.status);
  const elsewhere = open && !!checkoutBack(latest!.id);
  const waiting = open && !elsewhere;
  const settling = isSettling(t) && !late;
  const checking = latest?.status === "pending_approval";
  const failed = !!latest && ["failed", "cancelled", "expired"].includes(latest.status);
  const blocked = waiting || settling || checking;
  const canPrompt = p.canPay && p.prompt.available;
  const gateways = p.canPay ? p.gateways : [];
  const hasDetails = !!p.manual || p.banks.length > 0 || p.otherMethods.length > 0;
  const received = paidSoFar(t);

  const id = latest?.id;
  const status = latest?.status;
  useEffect(() => {
    setLate(false);
    if (status !== "pending" && status !== "processing" && status !== "success") return;
    const timer = setTimeout(() => setLate(true), PROMPT_MS);
    return () => clearTimeout(timer);
  }, [id, status]);
  // A new payment showed up: the lost answer is answered.
  useEffect(() => {
    attempt.current = null;
    setError(null);
  }, [id]);
  // "Back" from the card page can bring this page back as it was left.
  useEffect(() => {
    const back = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      busy.current = false;
      setOpening(null);
      void refresh();
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, [refresh]);

  const prompt = async () => {
    if (busy.current || blocked) return;
    const to = other ? cleanPhone(phone) : "";
    if (to === null) return setPhoneError("Enter a Safaricom number, like 0712 345 678.");
    setPhoneError(null);
    setError(null);
    busy.current = true;
    setSending(true);
    try {
      // The last try got no answer and this one is for another phone: look first if that prompt is open.
      if (attempt.current && attempt.current.phone !== to) {
        const now = await refresh();
        if (!now) return setError("We are still checking your last try. Check your connection and try again.");
        if (isOpenPayment(now.payment?.latest?.status) || !now.payment) return;
        attempt.current = null;
      }
      attempt.current ??= { key: newIdempotencyKey(), phone: to };
      const mine = attempt.current;
      try {
        const r = await connectApi.pay(token, { idempotencyKey: mine.key, ...(to ? { phone: to } : {}) });
        attempt.current = null;
        setSentTo({ id: r.id, phone: to ? maskOwn(to) : p.prompt.phoneMasked });
        await onLatest({ id: r.id, status: r.status, message: r.message ?? null });
        if (!isOpenPayment(r.status)) void refresh();
      } catch (e) {
        const now = await refresh();
        if (!answerUnknown(e)) {
          attempt.current = null;
          setError(errorMessage(e));
        } else if (attempt.current === mine && !isOpenPayment(now?.payment?.latest?.status))
          setError("We could not confirm that the prompt was sent. If one comes to your phone, enter your PIN. If not, try again.");
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const checkout = async (provider: string) => {
    if (busy.current) return;
    setError(null);
    busy.current = true;
    setOpening(provider);
    const key = (checkoutKeys.current[provider] ??= newIdempotencyKey());
    try {
      const r = await connectApi.checkout(token, { idempotencyKey: key, provider, returnOrigin: window.location.origin });
      delete checkoutKeys.current[provider];
      if (!/^https:\/\//i.test(r.checkoutUrl ?? "")) throw new Error("Couldn't open the payment page. Try again or pay another way.");
      rememberCheckout(r.id, trackHref(token));
      window.location.assign(r.checkoutUrl);
      // Stays busy: the browser is leaving this page.
    } catch (e) {
      if (!answerUnknown(e)) delete checkoutKeys.current[provider];
      setError(errorMessage(e, "Couldn't open the payment page. Try again or pay another way."));
      // The other ways show straight away.
      setShowMore(true);
      busy.current = false;
      setOpening(null);
    }
  };

  // Paybill and Till are the fallback: shown without asking only when there is no prompt, or it failed.
  const details = showMore || (!blocked && (!canPrompt || (failed && !elsewhere)));
  const elseVisible = blocked ? showMore : true;
  const detailsLabel = !gateways.length || blocked ? "Pay another way" : p.manual ? `Show ${p.manual.type === "till" ? "Till" : "Paybill"} details` : "Show more ways to pay";

  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="pay-h">
      <div>
        <h2 id="pay-h" className="text-sm text-muted-foreground">{t.planName ? `To pay for ${t.planName}` : "To pay"}</h2>
        <p className="num text-3xl font-bold">{kes(p.due)}</p>
        {received > 0 && <p className="mt-1 text-sm font-medium">{kes(received)} received, {kes(p.due)} left to pay</p>}
      </div>

      <div role="status" className="space-y-3 empty:hidden">
        {waiting && (
          <div className="rounded-xl bg-primary-soft p-4">
            <p className="flex items-center gap-2 text-lg font-semibold">
              <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden /> Check your phone
            </p>
            <p className="mt-1">
              Enter your M-Pesa PIN on the prompt{sentTo?.id === id ? ` sent to ${sentTo.phone}` : ""}. This page changes by itself when you have paid.
            </p>
            {late && <p className="mt-2 text-sm">Still waiting. If you entered your PIN, please wait and do not pay again. If no prompt came, you can pay another way.</p>}
          </div>
        )}
        {settling && (
          <p className="flex items-center gap-2 rounded-xl bg-success-soft p-4 font-medium">
            <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden /> Payment received. We are adding it to your account.
          </p>
        )}
        {checking && <p className="rounded-xl bg-info-soft p-4">We are checking a payment for you. Please wait before you pay again.</p>}
        {elsewhere && <p className="rounded-xl bg-info-soft p-4 text-sm">You opened another payment page. If you paid there, wait here for it to show. If you did not, you can pay now.</p>}
      </div>

      {failed && !elsewhere && !sending && (
        <Alert variant="destructive">
          <AlertDescription>
            <p className="font-semibold">The payment did not go through</p>
            <p>{latest!.message || NO_MESSAGE[latest!.status] || "Please try again, or pay another way."}</p>
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="warning">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {canPrompt && !settling && !checking && (
        <div className="space-y-3">
          {other && !waiting && (
            <div className="space-y-2">
              <Label htmlFor="pay-phone">M-Pesa number to pay from</Label>
              <Input
                id="pay-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                autoFocus
                placeholder="0712 345 678"
                maxLength={20}
                value={phone}
                aria-invalid={!!phoneError}
                aria-describedby={phoneError ? "pay-phone-error" : undefined}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setPhoneError(null);
                }}
              />
              {phoneError && <p id="pay-phone-error" className="text-sm text-danger">{phoneError}</p>}
            </div>
          )}
          <Button size="xl" className="h-auto min-h-14 w-full whitespace-normal text-lg" disabled={sending || waiting || !!opening} onClick={() => void prompt()}>
            {(sending || waiting) && <Loader2 className="animate-spin" aria-hidden />}
            {sending ? "Sending the prompt…" : waiting ? "Waiting for M-Pesa…" : failed ? `Try again: pay ${kes(p.due)}` : `Pay ${kes(p.due)} with M-Pesa`}
          </Button>
          {!waiting && (
            <div className="text-center text-sm text-muted-foreground">
              {!other && <p>We will send a prompt to {p.prompt.phoneMasked}. Enter your PIN there.</p>}
              <Button
                type="button"
                variant="link"
                className="h-11 underline"
                disabled={sending}
                onClick={() => {
                  setOther((v) => !v);
                  setPhoneError(null);
                }}
              >
                {other ? `Use ${p.prompt.phoneMasked}` : "Use another number"}
              </Button>
            </div>
          )}
        </div>
      )}

      {!settling && !checking && (gateways.length > 0 || hasDetails) && (!waiting || late) && (
        <div className={cn("space-y-3", canPrompt && "border-t border-border pt-4")}>
          {elseVisible && gateways.length > 0 && (
            <>
              <h3 className="text-sm font-semibold">{canPrompt ? "Other ways to pay" : "Ways to pay"}</h3>
              {gateways.map((g) => {
                const usd = g.currency === "USD" && g.kesPerUsd ? Math.ceil((p.due * 100) / g.kesPerUsd - 1e-9) / 100 : null;
                return (
                  <Button key={g.provider} variant="outline" size="lg" className="h-auto min-h-14 w-full justify-start whitespace-normal py-2 text-left" disabled={!!opening || sending} onClick={() => void checkout(g.provider)}>
                    {opening === g.provider ? <Loader2 className="animate-spin" aria-hidden /> : <CreditCard aria-hidden />}
                    <span>
                      <span className="block">{opening === g.provider ? "Opening…" : g.label}</span>
                      <span className="block text-sm font-normal text-muted-foreground">{usd ? `${g.pays}, about US$${usd.toFixed(2)}` : g.pays}</span>
                    </span>
                  </Button>
                );
              })}
            </>
          )}
          {!details && (hasDetails || blocked) && (
            <Button variant="outline" size="lg" className="w-full" aria-expanded={false} onClick={() => setShowMore(true)}>
              {detailsLabel} <ChevronDown aria-hidden />
            </Button>
          )}
          {details && <PayDetails p={p} reference={p.manual?.accountReference ?? t.ref} />}
        </div>
      )}
      {!canPrompt && !gateways.length && !hasDetails && !blocked && (
        <div className="space-y-3">
          <p>You can't pay on this page right now. Please call {t.ispName} to pay.</p>
          {callHref && <Button asChild size="lg" className="w-full"><a href={callHref}><Phone aria-hidden /> Call {t.supportPhone}</a></Button>}
        </div>
      )}
    </section>
  );
}

/** Paybill, Till, bank and other numbers to pay to by hand. */
function PayDetails({ p, reference }: { p: TrackPayment; reference: string }) {
  const { manual, banks, otherMethods } = p;
  if (!manual && !banks.length && !otherMethods.length) return null;
  const box = "rounded-xl bg-surface-sunken p-4";
  return (
    <div className="space-y-3">
      {manual && (
        <div className={box}>
          <h3 className="mb-1 font-semibold">M-Pesa {manual.type === "till" ? "Till" : "Paybill"}</h3>
          {manual.displayName && <p className="text-sm text-muted-foreground">Pay to {manual.displayName}</p>}
          {manual.type === "till" ? (
            manual.tillNumber && <CopyRow label="Till number" value={manual.tillNumber} />
          ) : (
            <>
              {manual.paybill && <CopyRow label="Paybill number" value={manual.paybill} />}
              {manual.accountReference && <CopyRow label="Account number" value={manual.accountReference} />}
            </>
          )}
          <CopyRow label="Amount" value={String(p.due)} />
        </div>
      )}
      {banks.map((b) => (
        <div key={b.id} className={box}>
          <h3 className="mb-1 font-semibold">{b.bankName}</h3>
          {b.bankPaybill && <CopyRow label="Bank Paybill" value={b.bankPaybill} />}
          <CopyRow label="Account number" value={b.accountNumber} />
          <CopyRow label="Account name" value={b.accountName} mono={false} />
          {b.branch && <p className="py-1.5 text-sm">Branch: {b.branch}</p>}
          <CopyRow label="Reference" value={reference} />
          <CopyRow label="Amount" value={String(p.due)} />
          {b.instructions && <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{b.instructions}</p>}
        </div>
      ))}
      {otherMethods.map((o) => (
        <div key={o.id} className={box}>
          <h3 className="mb-1 font-semibold">{o.label}</h3>
          <CopyRow label="Pay to" value={o.number} />
          {o.accountName && <CopyRow label="Name" value={o.accountName} mono={false} />}
          {o.reference && <CopyRow label="Reference" value={o.reference} />}
          <CopyRow label="Amount" value={String(p.due)} />
          {o.instructions && <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground">{o.instructions}</p>}
        </div>
      ))}
      <p className="text-sm text-muted-foreground">Pay the exact amount. This page changes when your payment is confirmed. If it takes long, call us with your payment code.</p>
    </div>
  );
}
