import { useState } from "react";
import { Link } from "react-router-dom";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { FILM } from "./film-info";

const WIDE = "M40 170 C 180 330, 260 300, 400 230 S 620 90, 730 150 S 980 360, 1190 250";
const TALL = "M20 40 C 44 160, -4 240, 20 360 S 40 560, 20 640 S 2 840, 20 960";

/** One payment, followed from the customer's phone to the router and back. Demo data, and it says so. */
function PaymentChain() {
  const [run, setRun] = useState(0);
  return (
    <section aria-label="Example: what happens when a customer pays" className="mk-stage">
      <img
        src="/site/nairobi-flats-2000.webp"
        srcSet="/site/nairobi-flats-1000.webp 1000w, /site/nairobi-flats-1500.webp 1500w, /site/nairobi-flats-2000.webp 2000w"
        sizes="100vw"
        alt=""
        width={2000}
        height={1125}
        {...{ fetchpriority: "high" }}
      />
      <div className="mk-wrap">
        <div className="mk-chain" key={run}>
          <svg className="mk-cord mk-cord-wide" viewBox="0 0 1200 420" preserveAspectRatio="none" aria-hidden="true">
            <path className="mk-cord-edge" d={WIDE} />
            <path className="mk-cord-body" d={WIDE} />
          </svg>
          <svg className="mk-cord mk-cord-tall" viewBox="0 0 40 1000" preserveAspectRatio="none" aria-hidden="true">
            <path className="mk-cord-edge" d={TALL} />
            <path className="mk-cord-body" d={TALL} />
          </svg>

          <article className="mk-event">
            <p className="mk-event-who">
              <b>Amina’s phone</b> Sunday 14:06
            </p>
            <p>
              <span className="mk-mono text-sm">TLK4H7Q2XP</span> Confirmed. Ksh2,500.00 sent to BARAKA FIBRE for account BF1007.
            </p>
          </article>
          <article className="mk-event">
            <p className="mk-event-who">
              <b>NetPort</b> finds the customer
            </p>
            <p>
              BF1007 is Amina Abdi. <br />
              Home 20 Mbps, paid until 19 January.
            </p>
          </article>
          <article className="mk-event">
            <p className="mk-event-who">
              <b>Your MikroTik</b> Kilimani flats
            </p>
            <p className="mk-online">BF1007 is online</p>
            <p>20 Mbps down, 20 Mbps up</p>
          </article>
          <article className="mk-event">
            <p className="mk-event-who">
              <b>SMS to Amina</b> from you
            </p>
            <p>Baraka Fibre: we got your KES 2,500. Your internet is on until 19 January.</p>
          </article>
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0">
        <div className="mk-wrap flex flex-wrap items-center justify-between gap-3 pb-5">
          <p className="rounded bg-white px-2.5 py-1 text-sm">An example. Baraka Fibre and Amina are made up.</p>
          <button type="button" className="mk-btn mk-btn-sm mk-btn-ink motion-reduce:hidden" onClick={() => setRun((n) => n + 1)}>
            Play it again
          </button>
        </div>
      </div>
    </section>
  );
}

/** What an owner worries about before signing up, answered in one line each. */
const REASSURE = ["No card needed", "No limit on customers", "Cancel any time"];

export function Hero() {
  return (
    <>
      <section
        aria-labelledby="hero-title"
        className="mk-wrap grid gap-8 pb-12 pt-10 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-end lg:gap-16 lg:pb-16 lg:pt-16"
      >
        <div>
          <p className="mk-pill">
            <span className="mk-pill-dot" aria-hidden="true" /> {TRIAL.days} days free, every feature
          </p>
          <p className="mk-eyebrow mt-6">NetPort: ISP billing software for Kenya</p>
          <h1 id="hero-title" className="mk-h1 mt-3">
            <span className="block lg:whitespace-nowrap">Paid on a Sunday.</span> <span className="block lg:whitespace-nowrap">Back online.</span>{" "}
            <span className="block lg:whitespace-nowrap">Nobody called you.</span>
          </h1>
        </div>
        <div>
          <p className="mk-lede">
            NetPort is the billing and network system for internet providers in Kenya. It matches every M‑Pesa payment, switches the
            customer back on at your MikroTik and sends them the SMS, while you get on with your day.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link to={SITE.routes.signup} className="mk-btn mk-btn-go">
              Start your free trial <span aria-hidden="true">→</span>
            </Link>
            <a href="#film" className="mk-btn mk-btn-line" onClick={() => window.dispatchEvent(new Event(FILM.playEvent))}>
              Watch the film <span className="font-medium">{FILM.length}</span>
            </a>
          </div>
          <ul className="mk-ticks mt-5" aria-label="About the trial">
            {REASSURE.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      </section>
      <PaymentChain />
      <WorksWith />
    </>
  );
}

/** Plain names, no logos: the tools an ISP already runs, so it is obvious NetPort fits in. */
function WorksWith() {
  const items = ["M‑Pesa Paybill & Till", "MikroTik RouterOS", "PPPoE & hotspot", "WhatsApp", "SMS", "Paystack"];
  return (
    <section aria-label="Works with" className="border-b border-[#dde1e4]">
      <div className="mk-wrap flex flex-wrap items-center gap-x-8 gap-y-3 py-6">
        <p className="mk-muted text-sm font-semibold uppercase tracking-wider">Works with what you already use</p>
        <ul className="flex flex-wrap gap-x-6 gap-y-2 text-[0.9375rem] font-semibold">
          {items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}
