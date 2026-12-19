import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="mk-yellow overflow-hidden">
      <div className="mk-wrap grid items-center gap-12 pb-20 pt-14 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-12 lg:pb-24 lg:pt-20">
        <div>
          <h1 id="hero-title" className="mk-h1">
            Customers pay on M‑Pesa. Their internet comes back on its own.
          </h1>
          <p className="mk-lede mt-6 !text-[#14171a]">
            NetPort runs billing, your MikroTik PPPoE and hotspot, the customer app and support for your ISP. Your team stops
            reconnecting people by hand and starts seeing every shilling.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to={SITE.routes.signup} className="mk-btn mk-btn-ink">
              Start free for {TRIAL.days} days <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
            <Link to={SITE.routes.login} className="mk-btn mk-btn-line">
              Log in
            </Link>
          </div>
          <p className="mt-4 text-[15px]">No card needed. Up to {TRIAL.activeSubscriberCap} customers on the trial. Money goes straight to your own Paybill.</p>
        </div>

        <figure className="relative pb-10 pr-6 sm:pr-16">
          <img
            src="/site/console-today.webp"
            alt="NetPort's Today screen: money in today, customers online, routers, renewals due and open tickets."
            width={1600}
            height={922}
            {...{ fetchpriority: "high" }}
            className="mk-shot"
          />
          <img
            src="/site/phone-home.webp"
            alt="The customer app on a phone: package, expiry date and a renew button."
            width={540}
            height={923}
            loading="lazy"
            className="mk-shot mk-phone absolute -bottom-2 right-0 w-[30%] max-w-[190px]"
          />
          <figcaption className="mt-6 max-w-[60%] text-sm">Real NetPort screens. The ISP and its customers are demo data.</figcaption>
        </figure>
      </div>
    </section>
  );
}
