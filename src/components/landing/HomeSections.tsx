import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { EMBED_PLATFORMS } from "@/lib/embed-snippets";
import { PricingSection } from "./PricingSection";

function Kicker({ children }: { children: string }) {
  return <span className="mk-kicker">{children}</span>;
}

function PaymentSteps() {
  return (
    <section aria-labelledby="pay-title" className="mk-section">
      <div className="mk-wrap">
        <Kicker>What happens when a customer pays</Kicker>
        <h2 id="pay-title" className="mk-h2 max-w-3xl">
          Nobody at your office has to touch it.
        </h2>
        <ol className="mk-steps mt-12">
          <li>
            <p className="mk-h3">They pay</p>
            <p className="mk-muted mt-2 leading-relaxed">With your Paybill or Till, the M-Pesa prompt in your app, or a card through Paystack.</p>
          </li>
          <li>
            <p className="mk-h3">NetPort matches it</p>
            <p className="mk-muted mt-2 leading-relaxed">
              By account number or phone. A wrong account number waits in a short list for your team to match, never lost.
            </p>
          </li>
          <li>
            <p className="mk-h3">The router lets them in</p>
            <p className="mk-muted mt-2 leading-relaxed">Your MikroTik asks NetPort before every login, so the paid package starts at once at the right speed.</p>
          </li>
          <li>
            <p className="mk-h3">Everyone knows</p>
            <p className="mk-muted mt-2 leading-relaxed">The customer gets a receipt by SMS. You see the payment on your Today screen.</p>
          </li>
        </ol>
        <p className="mt-10 max-w-2xl border-l-[6px] border-[#ffd500] pl-4 text-lg font-semibold">
          The money goes straight into your own account. NetPort never holds it and takes nothing out of it.
        </p>
      </div>
    </section>
  );
}

function Feature({
  id,
  kicker,
  title,
  text,
  points,
  img,
  flip,
}: {
  id: string;
  kicker: string;
  title: string;
  text: string;
  points: string[];
  img: { src: string; alt: string; w: number; h: number; phone?: boolean };
  flip?: boolean;
}) {
  return (
    <div id={id} className="grid scroll-mt-24 items-center gap-10 py-14 lg:grid-cols-2 lg:gap-16 [&+&]:border-t-2 [&+&]:border-[#14171a]">
      <div className={flip ? "lg:order-2" : undefined}>
        <Kicker>{kicker}</Kicker>
        <h3 className="mk-h2 !text-[clamp(1.75rem,3vw,2.5rem)]">{title}</h3>
        <p className="mk-lede mt-4">{text}</p>
        <ul className="mk-list mt-6 text-[16px]">
          {points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
      <div className={img.phone ? "mx-auto w-full max-w-[280px] pr-3" : "pr-3"}>
        <img src={img.src} alt={img.alt} width={img.w} height={img.h} loading="lazy" className={img.phone ? "mk-shot mk-phone" : "mk-shot"} />
      </div>
    </div>
  );
}

function Product() {
  return (
    <section id="product" aria-labelledby="product-title" className="mk-section scroll-mt-20">
      <div className="mk-wrap">
        <h2 id="product-title" className="mk-h2 max-w-3xl">
          Everything an ISP runs on, in one place.
        </h2>
        <p className="mk-lede mt-5">Four parts that share one list of customers, so nothing has to be typed twice.</p>

        <Feature
          id="money"
          kicker="Money"
          title="See every payment, and what still needs a hand."
          text="The Today screen opens with money in today against the same time last week, who just paid, and anything waiting for your team."
          points={[
            "Paybill, Till, the M-Pesa prompt and Paystack, all paid into your own accounts",
            "Payments with a wrong account number wait in a list until someone matches them",
            "Upload your M-Pesa statement to find anything that was missed",
            "Refunds and extra days above a staff member's limit need a second person to approve",
            "Monthly report of outages, complaints and credits, ready for the regulator",
          ]}
          img={{ src: "/site/console-today.webp", alt: "Today screen with money in today, payments by type and the latest payments.", w: 1600, h: 922 }}
        />
        <Feature
          id="network"
          kicker="Network"
          flip
          title="Your MikroTik routers, looked after."
          text="Connect a router by pasting one command into it. NetPort sets up a private tunnel and handles PPPoE and hotspot logins from then on."
          points={[
            "PPPoE and Wi-Fi hotspot on the same router, with speed limits per package",
            "A silent router is noticed within about two minutes; affected customers get one SMS and a credit can be offered",
            "Two NetPort hubs, and paid-up customers stay online even if both can't be reached",
            "Router update centre: every router's RouterOS version, with security releases flagged",
            "Field jobs with “on my way” SMS, and outage jobs created for the technician on call",
          ]}
          img={{ src: "/site/console-routers.webp", alt: "Routers grouped by site, with online status and RouterOS version.", w: 1200, h: 763 }}
        />
        <Feature
          id="customers"
          kicker="Your customers"
          title="Their own app, with your name on it."
          text="Customers pay, renew and get help without calling you. It installs from the browser in seconds; your own Android app is an option."
          points={[
            "Package, days left, renew and change package, data used and a downloadable statement",
            "Change their Wi-Fi password themselves on supported routers",
            "Hotspot page in English and Swahili: pick a package, pay, get online",
            "Printed vouchers, and resellers who sell them from their own wallet",
            "A support assistant that answers in English, Swahili and Sheng, and hands over to your team",
          ]}
          img={{ src: "/site/phone-home.webp", alt: "Customer app home screen with package, expiry and renew button.", w: 540, h: 923, phone: true }}
        />
        <Feature
          id="team"
          kicker="Your team"
          flip
          title="Everyone sees what their job needs."
          text="Invite staff by email. Each one gets a role, and the console opens on the screen that role uses most."
          points={[
            "Tickets with time limits, and one place to search by phone, M-Pesa code, MAC or IP address",
            "Roles and permissions you can change, two-step sign-in with passkeys or an authenticator app",
            "Every sensitive action is in the audit log: who, what, when",
            "NetPort support can open your console only when you allow it, for the hours you choose",
          ]}
          img={{ src: "/site/rack-1000.webp", alt: "A network cabinet full of patch cables.", w: 1000, h: 1062 }}
        />
      </div>
    </section>
  );
}

function Website() {
  const names = EMBED_PLATFORMS.filter((p) => p.id !== "link").map((p) => p.name);
  return (
    <section id="website" aria-labelledby="website-title" className="mk-section mk-tint scroll-mt-20">
      <div className="mk-wrap grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div>
          <Kicker>Your website</Kicker>
          <h2 id="website-title" className="mk-h2">
            Put an “install our app” button on your own website.
          </h2>
          <p className="mk-lede mt-5">
            Choose what your website is built with and copy the code NetPort gives you, or send it to your web developer in one message. The
            button carries your name, logo and colour, and changes when you change them.
          </p>
          <ul className="mk-chips mt-8" aria-label="Website types with ready code">
            {names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <p className="mt-6 text-[15px]">No website? Share the install link by SMS, WhatsApp or on a poster.</p>
        </div>
        <img
          src="/site/settings-website.webp"
          alt="NetPort settings: install button code for a React website."
          width={1200}
          height={696}
          loading="lazy"
          className="mk-shot"
        />
      </div>
    </section>
  );
}

function MovingOver() {
  return (
    <section aria-labelledby="move-title" className="mk-section mk-on-ink">
      <div className="mk-wrap grid gap-12 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div>
          <h2 id="move-title" className="mk-h2">
            Moving over takes an afternoon, not a weekend.
          </h2>
          <ul className="mk-list mt-8 text-lg">
            <li>Bring customers from a spreadsheet or Excel file. You match the columns once; NetPort reads dates, phone numbers and amounts the way Kenyans write them.</li>
            <li>Or let NetPort read the PPPoE accounts and hotspot users already on your MikroTik.</li>
            <li>Move one area first and keep the rest where they are until you're happy.</li>
            <li>Your data stays yours: export it any time.</li>
          </ul>
        </div>
        <figure>
          <img src="/site/nairobi-flats-1000.webp" alt="Apartment blocks in Nairobi." width={1000} height={562} loading="lazy" className="w-full border-2 border-white" />
          <figcaption className="mk-muted mt-3 text-sm">For the ISPs wiring Kenya's estates, flats and towns.</figcaption>
        </figure>
      </div>
    </section>
  );
}

const SECURITY = [
  ["Each ISP is walled off", "The database itself refuses to show one ISP's records to another, on every request."],
  ["Keys are locked away", "M-Pesa keys, router passwords and SMS keys are encrypted before they're stored and never shown in full again."],
  ["Two-step sign-in", "Required for owners and anyone who can move money. Passkeys or an authenticator app."],
  ["Kenya Data Protection Act", "You decide what happens to your customers' data; NetPort handles it on your instructions and signs a data processing agreement."],
];

function Security() {
  return (
    <section id="security" aria-labelledby="security-title" className="mk-section scroll-mt-20">
      <div className="mk-wrap">
        <Kicker>Security</Kicker>
        <h2 id="security-title" className="mk-h2 max-w-3xl">
          Your customers' phone numbers and payments, handled carefully.
        </h2>
        <dl className="mt-12 grid gap-x-12 gap-y-10 sm:grid-cols-2">
          {SECURITY.map(([t, d]) => (
            <div key={t} className="border-t-2 border-[#14171a] pt-4">
              <dt className="mk-h3">{t}</dt>
              <dd className="mk-muted mt-2 text-[16px] leading-relaxed">{d}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-10 text-[15px]">
          Read the{" "}
          <Link className="mk-link" to={SITE.routes.privacy}>
            privacy policy
          </Link>{" "}
          and{" "}
          <Link className="mk-link" to={SITE.routes.terms}>
            terms
          </Link>
          .
        </p>
      </div>
    </section>
  );
}

const FAQS = [
  ["Do you hold our money?", "No. Customers pay into your own Paybill, Till or Paystack account. NetPort only gets Safaricom's or Paystack's confirmation, so it can switch the customer back on. We invoice you separately for NetPort on the 1st of the month."],
  ["Which routers work?", "MikroTik routers. On RouterOS 7 you paste one command; it creates a private connection to NetPort and sets up PPPoE and hotspot logins. Older RouterOS 6 routers connect through an L2TP link instead: ask us before you rely on one. Customers' own Wi-Fi routers can be managed too if they support it."],
  ["What if NetPort or the internet link goes down?", "Routers talk to two NetPort hubs. If neither answers for a few minutes, the router lets in customers it already knows are paid up, then goes back to normal by itself."],
  ["Do customers have to install anything?", "No. Your portal works in any phone browser. They can add it to their home screen in a tap, or you can publish your own Android app."],
  ["Can we use WhatsApp?", "Yes, on Pro. Your business needs a WhatsApp Business account approved by Meta; NetPort walks you through connecting it."],
  ["Who logs in here?", "This site is for ISP owners. Your staff sign in from the link in their invitation, and your customers use your own portal address, so they never see NetPort."],
  ["What happens after the trial?", `The trial lasts ${TRIAL.days} days with up to ${TRIAL.activeSubscriberCap} customers. Then you pick a plan. If you don't, your account pauses and your data stays there for you to export.`],
  ["Can we leave?", "Any month. Export customers, payments and tickets as spreadsheets before you go."],
];

function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="mk-section scroll-mt-20">
      <div className="mk-wrap grid gap-10 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
        <div>
          <h2 id="faq-title" className="mk-h2">
            Questions ISP owners ask
          </h2>
          <p className="mt-5 text-[15px]">
            Something else?{" "}
            <a className="mk-link" href={`mailto:${SITE.salesEmail}`}>
              {SITE.salesEmail}
            </a>
          </p>
        </div>
        <div className="mk-faq">
          {FAQS.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <div>{a}</div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="mk-section mk-yellow">
      <div className="mk-wrap flex flex-col items-start justify-between gap-8 lg:flex-row lg:items-end">
        <div>
          <h2 id="cta-title" className="mk-h2 max-w-2xl">
            Try it on your own network for {TRIAL.days} days.
          </h2>
          <p className="mt-4 text-lg">Sign up, connect one router, add a package and take a test payment. You can be live the same day.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link to={SITE.routes.signup} className="mk-btn mk-btn-ink">
            Start free <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
          <Link to={SITE.routes.login} className="mk-btn mk-btn-line">
            Log in
          </Link>
        </div>
      </div>
    </section>
  );
}

/** Everything below the first screen, loaded after it. */
export default function HomeSections() {
  return (
    <>
      <PaymentSteps />
      <Product />
      <Website />
      <MovingOver />
      <PricingSection />
      <Security />
      <Faq />
      <FinalCta />
    </>
  );
}
