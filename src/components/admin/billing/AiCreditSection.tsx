import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { formatCurrency } from "@/lib/format";
import { aiCreditForKes } from "@/lib/topup-bonus";
import { adminApi } from "@/lib/admin-api";
import { useAuth } from "@/stores/auth";
import { PayNetPort } from "./PayNetPort";
import { useCheckoutReturn } from "./useCheckoutReturn";

/** Your NetPort account → SMS & AI credits: the assistant credit balance and its top-up. */
export function AiCreditSection({ ai }: { ai: { balanceKes: number; keyMode: "managed" | "byo" } }) {
  return (
    <section id="ai" className="scroll-mt-20 space-y-3 rounded-xl border border-border bg-card p-5">
      <div>
        <h2 className="font-semibold">AI assistant credit</h2>
        <p className="text-sm text-muted-foreground">Paid to NetPort for the AI that answers your customers on WhatsApp and in the app. Each reply uses a little.</p>
      </div>
      {ai.keyMode === "byo" ? (
        <p className="text-sm text-muted-foreground">You use your own AI account, so NetPort doesn't charge for AI replies. Change this under Settings → AI assistant & WhatsApp.</p>
      ) : (
        <>
          <p className="text-sm">
            Balance: <b className="num">{formatCurrency(ai.balanceKes)}</b>
          </p>
          <AiTopUp />
        </>
      )}
    </section>
  );
}

const AI_QUICK = [500, 1000, 2000, 5000];

/** Pay NetPort for assistant credit; it is added automatically once M-Pesa or the card payment confirms. */
export function AiTopUp() {
  const qc = useQueryClient();
  const { can } = useAdminPermissions();
  const session = useAuth((st) => st.session);
  const billing = useQuery({ queryKey: ["admin", "saas-billing"], queryFn: adminApi.getSaasBilling, enabled: can("billing.manage") });
  useCheckoutReturn();
  const [amount, setAmount] = useState("1000");
  if (!can("billing.manage")) return <p className="mt-3 text-xs text-muted-foreground">Ask someone who manages billing to top up.</p>;
  if (!billing.data) return null;
  const kes = Math.floor(Number(amount) || 0);
  const valid = kes >= 100;
  const credit = aiCreditForKes(kes);
  return (
    <div>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <div className="w-36">
          <Label htmlFor="ai-amount">Amount (KES)</Label>
          <Input id="ai-amount" className="mt-1" type="number" inputMode="numeric" min={100} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick amounts">
          {AI_QUICK.map((q) => (
            <Button key={q} type="button" size="sm" variant={kes === q ? "default" : "outline"} onClick={() => setAmount(String(q))}>
              {q.toLocaleString("en-KE")}
            </Button>
          ))}
        </div>
      </div>
      <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">
        {valid
          ? <>You get <b className="text-foreground">{formatCurrency(credit.worthKes)}</b> of assistant credit{credit.bonusKes > 0 ? ` (includes ${credit.bonusPct}% extra)` : kes < 2_000 ? ". KES 2,000 or more gets 2% extra, 5,000 gets 5%, 10,000 gets 8%" : ""}.</>
          : "The smallest top-up is KES 100."}
      </p>
      <div className="mt-3">
        <PayNetPort
          key={kes}
          amountKes={kes}
          receiving={billing.data.receiving}
          accountHint="AICREDITS"
          defaultPhone={session?.user.phone?.replace(/^254/, "0") ?? ""}
          disabled={!valid}
          checkout={() => adminApi.checkoutAiCredits(kes)}
          stk={(phone) => adminApi.stkAiCredits({ amountKes: kes, phone })}
          claim={(provider, reference) => adminApi.claimAiCredits({ amountKes: kes, provider, reference })}
          onPaid={() => void qc.invalidateQueries({ queryKey: ["assistant-settings"] })}
        />
      </div>
    </div>
  );
}
