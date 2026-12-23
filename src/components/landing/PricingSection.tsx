import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { SITE } from "@/config/site";
import { INCLUDED_ON_EVERY_PLAN, TRIAL, PRICING_TIERS, formatBps, formatKes, tierFeeKes } from "@/config/pricing";
import { cn } from "@/lib/utils";

function Slider({ label, value, max, step, onChange, prefix }: { label: string; value: number; max: number; step: number; onChange: (n: number) => void; prefix?: string }) {
  const id = useId();
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label htmlFor={id} className="font-semibold">
          {label}
        </label>
        <span className="flex items-center gap-2">
          {prefix && <span className="mk-muted">{prefix}</span>}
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
    <section id="pricing" aria-labelledby="pricing-title" className="mk-section mk-mist scroll-mt-16">
      <div className="mk-wrap">
        <h2 id="pricing-title" className="mk-h2 max-w-3xl">
          You pay for customers who pay you
        </h2>
        <p className="mk-lede mt-5">
          A small amount for each home customer with an active package that month, plus a share of your hotspot sales. Customers who didn't
          pay cost you nothing.
        </p>
        <p className="mk-pill mt-6">
          <span className="mk-pill-dot" aria-hidden="true" /> Every plan starts with {TRIAL.days} days free. You pay nothing until you've seen it work.
        </p>

        <div className="mt-12 grid gap-8 md:grid-cols-2 md:gap-14">
          <Slider label="Home customers with an active package" value={home} max={5000} step={10} onChange={setHome} />
          <Slider label="Hotspot sales in a month" value={hotspot} max={1_000_000} step={5000} onChange={setHotspot} prefix="KES" />
        </div>

        <ul className="mk-plans mt-8" aria-live="polite">
          {fees.map(({ t, fee, fits }) => {
            const best = fits && fee === cheapest;
            return (
              <li key={t.id} data-best={best}>
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="mk-h3">{t.name}</h3>
                  {best && <p className="text-sm font-semibold">Cheapest for you</p>}
                </div>
                <p className="mk-muted mt-1 text-[0.9375rem]">{t.audience}</p>
                <p className="mt-6 text-[2rem] font-semibold leading-none tracking-tight tabular-nums">
                  {fits ? formatKes(fee) : `Up to ${t.customerCap?.toLocaleString("en-KE")}`}
                </p>
                <p className="mk-muted mt-2 text-[0.9375rem]">{fits ? "a month, before VAT" : "customers on this plan"}</p>
                <p className="mt-5 text-[0.9375rem]">
                  {formatKes(t.perCustomerKes)} per home customer
                  {t.volume && ` (${t.volume.rateKes} above ${t.volume.from.toLocaleString("en-KE")})`} and {formatBps(t.hotspotBps)} of hotspot
                  sales. At least {formatKes(t.minimumKes)}.
                </p>
                <ul className="mk-list mb-8 mt-6 text-base">
                  {t.features.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                <Link to={SITE.routes.signup} className={cn("mk-btn mt-auto", best ? "mk-btn-go" : "mk-btn-line")} aria-label={`Start free, then ${t.name}`}>
                  Start free
                </Link>
              </li>
            );
          })}
        </ul>

        <div className="mt-8 grid gap-6 text-[0.9375rem] md:grid-cols-2 md:gap-14">
          <p className="mk-muted">
            Home customers are PPPoE accounts paid up at any time in the month. Hotspot sales are M-Pesa and Paystack payments for hotspot
            packages; cash, vouchers and reseller sales don't count.
          </p>
          <p>
            {INCLUDED_ON_EVERY_PLAN.join(". ")}. Over 5,000 customers?{" "}
            <a className="mk-link" href={`mailto:${SITE.salesEmail}`}>
              Write to us
            </a>{" "}
            and we'll agree a price.
          </p>
        </div>
      </div>
    </section>
  );
}
