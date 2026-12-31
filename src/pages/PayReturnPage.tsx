import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { verifyCheckout } from "@/lib/api";
import { useBranding } from "@/hooks/use-branding";
import { checkoutBack } from "@/lib/connect-api";

type State = "checking" | "paid" | "failed" | "waiting" | "cancelled";

/** Where card / PayPal / other checkouts send the customer back. Asks the provider through us. */
export default function PayReturnPage() {
  const [params] = useSearchParams();
  const id = params.get("payment") ?? "";
  const cancelled = params.get("cancelled") === "1";
  const { tenant } = useBranding();
  // Someone paying for a new connection has no account to go back to, only their tracking page.
  const [track] = useState(() => checkoutBack(id));
  const [state, setState] = useState<State>(cancelled ? "cancelled" : "checking");
  const [amount, setAmount] = useState<number | null>(null);
  const tries = useRef(0);

  useEffect(() => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      setState("failed");
      return;
    }
    let stop = false;
    const check = async () => {
      tries.current += 1;
      try {
        const r = await verifyCheckout(id);
        if (stop) return;
        setAmount(r.amount);
        if (r.status === "success") return setState("paid");
        if (r.status === "pending_approval") return setState("waiting");
        if (["failed", "cancelled", "expired", "reversed"].includes(r.status)) return setState(cancelled ? "cancelled" : "failed");
      } catch {
        /* try again */
      }
      // Providers can take a few seconds to confirm after redirecting.
      if (tries.current < 10) setTimeout(() => void check(), 3000);
      else if (!stop) setState(cancelled ? "cancelled" : "waiting");
    };
    void check();
    return () => {
      stop = true;
    };
  }, [id, cancelled]);

  const view: Record<State, { icon: JSX.Element; title: string; text: string }> = {
    checking: { icon: <Loader2 className="h-10 w-10 animate-spin text-primary" />, title: "Confirming your payment…", text: "This takes a few seconds." },
    paid: { icon: <CheckCircle2 className="h-10 w-10 text-success" />, title: "Payment received", text: track ? `We have your payment${amount ? ` of KES ${amount.toLocaleString()}` : ""}. Thank you.` : `${amount ? `KES ${amount.toLocaleString()} ` : ""}has been added to your account. Thank you!` },
    waiting: { icon: <Clock className="h-10 w-10 text-warning" />, title: "Payment is being confirmed", text: "We'll update your account as soon as the provider confirms it. You don't need to pay again." },
    failed: { icon: <XCircle className="h-10 w-10 text-danger" />, title: "Payment not completed", text: "No money was taken. You can try again or choose another way to pay." },
    cancelled: { icon: <XCircle className="h-10 w-10 text-muted-foreground" />, title: "Payment cancelled", text: "No money was taken. You can choose another way to pay." },
  };
  const v = view[state];
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-8 text-center shadow-sm">
        <div className="mb-4 flex justify-center">{v.icon}</div>
        <h1 className="text-xl font-semibold">{v.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{v.text}</p>
        {state !== "checking" && (
          <Button asChild size="lg" className="mt-6 w-full">
            {track ? <Link to={track} replace>{state === "paid" ? "See your progress" : "Back to your request"}</Link> : <Link to="/app">Back to {tenant?.name ?? "my account"}</Link>}
          </Button>
        )}
      </div>
    </main>
  );
}
