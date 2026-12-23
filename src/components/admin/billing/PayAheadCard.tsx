import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import { adminApi, type SaasBillingSummary } from "@/lib/admin-api";
import { cn } from "@/lib/utils";
import { PayNetPort } from "./PayNetPort";

/**
 * Pay NetPort 3, 6 or 12 months ahead for a discount. The money becomes credit that each
 * monthly bill uses up, so nothing changes about how the bill is worked out.
 */
export function PayAheadCard({ data, defaultPhone, onPaid }: { data: SaasBillingSummary; defaultPhone: string; onPaid: () => void }) {
  const [months, setMonths] = useState<3 | 6 | 12 | null>(null);
  if (!data.prepay) return null;
  const pick = data.prepay.options.find((o) => o.months === months);
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <CalendarClock className="mt-0.5 h-5 w-5 text-primary" aria-hidden />
        <div>
          <h2 className="font-semibold">Pay ahead and save</h2>
          <p className="text-sm text-muted-foreground">
            Based on about <Money amount={data.prepay.baseMonthlyKes} /> a month (your recent bills). You get credit worth more than you pay; each monthly bill is taken from it until it runs out.
          </p>
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="How many months">
        {data.prepay.options.map((o) => (
          <button
            key={o.months}
            type="button"
            role="radio"
            aria-checked={months === o.months}
            onClick={() => setMonths(o.months)}
            className={cn(
              "rounded-xl border p-4 text-left transition-colors",
              months === o.months ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:border-primary/50",
            )}
          >
            <p className="text-sm font-semibold">{o.months} months{o.months === 12 ? " · 2 months free" : ""}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">
              <Money amount={o.payKes} />
            </p>
            <p className="text-xs text-muted-foreground">
              <Money amount={o.creditKes} /> of credit · you save <Money amount={o.saveKes} />
            </p>
          </button>
        ))}
      </div>
      {pick && (
        <div className="mt-4">
          <PayNetPort
            key={pick.months}
            amountKes={pick.payKes}
            receiving={data.receiving}
            accountHint={`${data.tenant.slug}-${pick.months}M`}
            defaultPhone={defaultPhone}
            checkout={() => adminApi.checkoutPrepay(pick.months)}
            stk={(phone) => adminApi.stkPrepay({ months: pick.months, phone })}
            claim={(provider, reference) => adminApi.claimPrepay({ months: pick.months, provider, reference })}
            onPaid={() => {
              setMonths(null);
              onPaid();
            }}
          />
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setMonths(null)}>
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}
