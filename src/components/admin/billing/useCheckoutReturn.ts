import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { MESSAGES_KEY } from "@/lib/messages-api";
import { toast } from "@/hooks/use-toast";

const REFERENCE = /^np_(inv|sms|pln|ai|pre)_[0-9a-f]{18}$/;

/**
 * Back from Paystack (`?checkout=<reference>`): asks the server, which asks Paystack, a few
 * times if needed. The address alone never marks anything paid.
 */
export function useCheckoutReturn() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const returned = params.get("checkout");
  const confirming = useRef(false);

  useEffect(() => {
    if (!returned || confirming.current || !REFERENCE.test(returned)) return;
    confirming.current = true;
    let tries = 0;
    const check = async () => {
      tries += 1;
      try {
        const r = await adminApi.confirmSaasCheckout(returned);
        if (r.status === "paid") {
          toast({ title: "Payment received", description: "Thank you. It's on your account now." });
        } else if (r.status === "failed") {
          toast({ title: "The payment didn't go through", description: "Nothing was taken. You can try again.", variant: "destructive" });
        } else if (tries < 6) {
          window.setTimeout(check, 4000);
          return;
        } else {
          toast({ title: "Still waiting for Paystack", description: "We'll update your account as soon as Paystack confirms it." });
        }
      } catch (e) {
        toast({ title: "Couldn't check the payment", description: errorMessage(e), variant: "destructive" });
      }
      void qc.invalidateQueries({ queryKey: ["admin", "saas-billing"] });
      void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
      void qc.invalidateQueries({ queryKey: ["admin", "messaging-credits"] });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      setParams((p) => {
        p.delete("checkout");
        return p;
      }, { replace: true });
    };
    void check();
  }, [returned, qc, setParams]);
}
