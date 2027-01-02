import { RefundsLink } from "./RefundsLink";
import { Link } from "react-router-dom";
import { SITE } from "@/config/site";
import { CUSTOM_FROM_CUSTOMERS, TRIAL, formatBps, formatKes } from "@/config/pricing";
import { usePublicPricing } from "@/config/usePublicPricing";

export function PricingSection() {
  const price = usePublicPricing();
  const cards = [
    {
      name: "Hotspot",
      who: "You sell Wi-Fi by the hour, day or week",
      amount: formatBps(price.hotspotPercentBps),
      unit: "of your hotspot sales",
      features: ["Every feature included", "Your own hotspot login page", "Vouchers and M-Pesa payments", "No limit on routers or staff"],
    },
    {
      name: "PPPoE",
      who: "You connect homes and businesses",
      amount: formatKes(price.pppoeRateKes),
      unit: "per active user a month",
      features: ["Every feature included", "Reconnects by itself after payment", "An app for your customers", "No limit on routers or staff"],
    },
  ];

  return (
    <section id="pricing" aria-labelledby="pricing-title" className="mk-section mk-mist scroll-mt-16">
      <div className="mk-wrap">
        <h2 id="pricing-title" className="mk-h2 max-w-3xl">
          You pay for customers who pay you
        </h2>
        <p className="mk-lede mt-5">
          Nothing upfront. Use NetPort free for {TRIAL.days} days, then get one bill a month for what you used. Customers who didn't pay you
          cost you nothing.
        </p>

        <ul className="mk-plans mt-12">
          {cards.map((c) => (
            <li key={c.name}>
              <h3 className="mk-h3">{c.name}</h3>
              <p className="mk-muted mt-1 text-[0.9375rem]">{c.who}</p>
              <p className="mt-7 text-[2.75rem] font-semibold leading-none tracking-tight tabular-nums">{c.amount}</p>
              <p className="mk-muted mt-2">{c.unit}</p>
              <ul className="mk-list mb-8 mt-7 text-base">
                {c.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              <Link to={SITE.routes.signup} className="mk-btn mk-btn-go mt-auto" aria-label={`Start ${TRIAL.days}-day trial for ${c.name}`}>
                Start {TRIAL.days}-day trial
              </Link>
            </li>
          ))}
          <li>
            <h3 className="mk-h3">Custom</h3>
            <p className="mk-muted mt-1 text-[0.9375rem]">You have more than {CUSTOM_FROM_CUSTOMERS.toLocaleString("en-KE")} users</p>
            <p className="mt-7 text-[2.75rem] font-semibold leading-none tracking-tight">Let's talk</p>
            <p className="mk-muted mt-2">a price agreed with you</p>
            <ul className="mk-list mb-8 mt-7 text-base">
              <li>Every feature included</li>
              <li>Help moving your customers over</li>
              <li>A price that fits your size</li>
            </ul>
            <a href={`mailto:${SITE.salesEmail}?subject=${encodeURIComponent("NetPort for more than 10,000 users")}`} className="mk-btn mk-btn-line mt-auto">
              Contact sales
            </a>
          </li>
        </ul>

        <div className="mt-8 grid gap-6 text-[0.9375rem] md:grid-cols-2 md:gap-14">
          <p>
            Sell both? You get one bill, and each customer counts only once: hotspot customers through your sales, PPPoE customers by the head.
          </p>
          <p className="mk-muted">
            An active user had a paid package at any time in the month. Customers pay into your own Paybill, Till or Paystack account. Prices
            exclude VAT. See the{" "}
            <Link className="mk-link" to={`${SITE.routes.terms}#fees`}>
              billing terms
            </Link>
            . <RefundsLink className="mk-link" />
          </p>
        </div>
      </div>
    </section>
  );
}
