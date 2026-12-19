import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { SITE } from "@/config/site";
import { INCLUDED_ON_EVERY_PLAN, PRICING_TIERS, TRIAL, formatBps, formatKes, tierFeeKes } from "@/config/pricing";
import { cn } from "@/lib/utils";

function Slider({ label, value, max, step, onChange, prefix }: { label: string; value: number; max: number; step: number; onChange: (n: number) => void; prefix?: string }) {
  const id = useId();
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor={id} className="font-bold">
          {label}
        </label>
        <span className="flex items-center gap-2">
          {prefix && <span className="mk-mono text-sm">{prefix}</span>}
          <input
            className="mk-num"
            type="number"
            inputMode="numeric"
            min={0}
            aria-label={label}
            value={value}
            onChange={(e) => onChange(Math.max(0, Math.round(Number(e.target.value) || 0)))}
          />
        </span>
      </div>
      <input id={id} type="range" min={0} max={max} step={step} value={Math.min(value, max)} onChange={(e) => onChange(Number(e.target.value))} className="mt-3" />
    </div>
  );
}

export function PricingSection() {
  const [home, setHome] = useState(300);
  const [hotspot, setHotspot] = useState(60_000);
  const fees = PRICING_TIERS.map((t) => ({ t, fee: tierFeeKes(t, home, hotspot), fits: t.customerCap === null || home <= t.customerCap }));
  const cheapest = Math.min(...fees.filter((f) => f.fits).map((f) => f.fee));

  return (
    <section id="pricing" aria-labelledby="pricing-title" className="mk-section scroll-mt-20">
      <div className="mk-wrap">
        <span className="mk-kicker">Pricing</span>
        <h2 id="pricing-title" className="mk-h2 max-w-3xl">
          You pay for customers who pay you.
        </h2>
        <p className="mk-lede mt-5">
          A small amount for each home customer with an active package that month, plus a share of your hotspot sales. Customers who
          didn't pay cost you nothing. The first {TRIAL.days} days are free.
        </p>

        <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="mk-tint grid content-start gap-8 border-2 border-[#14171a] p-6 sm:p-8">
            <p className="text-lg font-bold">Work out your bill</p>
            <Slider label="Home customers with an active package" value={home} max={5000} step={10} onChange={setHome} />
            <Slider label="Hotspot sales in a month" value={hotspot} max={1_000_000} step={5000} onChange={setHotspot} prefix="KES" />
            <p className="mk-muted text-sm">
              Home customers are PPPoE accounts paid up at any time in the month. Hotspot sales are M-Pesa and Paystack payments for hotspot
              packages; cash, vouchers and reseller sales don't count.
            </p>
          </div>

          <ul className="grid gap-4" aria-live="polite">
            {fees.map(({ t, fee, fits }) => (
              <li key={t.id} className={cn("border-2 border-[#14171a] p-6", fits && fee === cheapest ? "mk-yellow" : "bg-white", !fits && "opacity-60")}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                  <h3 className="mk-h3">{t.name}</h3>
                  <p className="mk-mono text-2xl font-medium">
                    {fits ? formatKes(fee) : "Too many customers"}
                    {fits && <span className="text-base"> / month</span>}
                  </p>
                </div>
                <p className="mt-1 text-[15px]">
                  {t.audience}. {formatKes(t.perCustomerKes)} per home customer
                  {t.volume && ` (${formatKes(t.volume.rateKes)} above ${t.volume.from.toLocaleString("en-KE")})`} + {formatBps(t.hotspotBps)} of
                  hotspot sales, at least {formatKes(t.minimumKes)}.
                </p>
                <ul className="mk-list mt-4 text-[15px] sm:grid-cols-2">
                  {t.features.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                {fits && fee === cheapest && <p className="mt-4 text-sm font-bold">Cheapest for these numbers.</p>}
              </li>
            ))}
          </ul>
        </div>

        <ul className="mk-chips mt-10">
          {INCLUDED_ON_EVERY_PLAN.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
        <p className="mt-8 text-[15px]">
          Over 5,000 customers, or need something different?{" "}
          <a className="mk-link" href={`mailto:${SITE.salesEmail}`}>
            Write to us
          </a>{" "}
          and we'll agree a price. Ready now?{" "}
          <Link className="mk-link" to={SITE.routes.signup}>
            Start free
          </Link>
        </p>
      </div>
    </section>
  );
}
