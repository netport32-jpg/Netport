import { Link } from "react-router-dom";
import { SITE } from "@/config/site";
import { TRIAL } from "@/config/pricing";
import { EMBED_PLATFORMS } from "@/lib/embed-snippets";
import { PricingSection } from "./PricingSection";

const CHORES = [
  ["Checking M‑Pesa messages against a notebook or a spreadsheet", "Each payment finds its customer by account number or phone. The few that don't match wait in one short list."],
  ["Opening Winbox to switch people off, and on again", "The router asks NetPort at every login. Paid means on. Expired means a page that says how to pay."],
  ["Answering “is the internet down?” all evening", "When a router goes silent, everyone behind it gets one SMS from you, so fewer of them need to call."],
  ["Chasing renewals one by one", "Customers are reminded before they expire, and pay from the app or your Paybill."],
  ["Wondering whether the hotspot money adds up", "Hotspot sales, vouchers and resellers are counted, and you can check payments against your M‑Pesa statement."],
];

function Chores() {
  return (
    <section aria-labelledby="chores-title" className="mk-section">
      <div className="mk-wrap">
        <h2 id="chores-title" className="mk-h2 max-w-3xl">
          What you can stop doing
        </h2>
        <dl className="mk-pairs mt-12">
          {CHORES.map(([before, after]) => (
            <div key={before}>
              <dt className="mk-h3">{before}</dt>
              <dd className="text-[#3a4149]">{after}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

const TODAY = [
  ["Finance", "Today's takings against the same time last week, who just paid, and what still needs matching."],
  ["Network", "How many customers are online, which router is down and how many people it affects."],
  ["Work waiting", "Renewals due, tickets past their time, and refunds that need a second person's approval."],
];

function Today() {
  return (
    <section id="product" aria-labelledby="today-title" className="mk-section mk-mist scroll-mt-16">
      <div className="mk-wrap">
        <h2 id="today-title" className="mk-h2 max-w-3xl">
          Open one screen in the morning and know how the business is doing
        </h2>
        <img
          src="/site/console-today.webp"
          alt="NetPort's Overview screen for a demo ISP: KES 32,200 in today from 19 payments, 334 customers online, 4 of 5 routers online, and 16 renewals due tomorrow."
          width={1600}
          height={922}
          loading="lazy"
          className="mk-shot mt-12"
        />
        <dl className="mt-10 grid gap-8 md:grid-cols-3 md:gap-12">
          {TODAY.map(([t, d]) => (
            <div key={t}>
              <dt className="mk-h3">{t}</dt>
              <dd className="mt-2 text-[#3a4149]">{d}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function Network() {
  return (
    <section aria-labelledby="network-title" className="mk-section">
      <div className="mk-wrap grid gap-12 lg:grid-cols-2 lg:gap-20">
        <div>
          <h2 id="network-title" className="mk-h2">
            Connect a MikroTik by pasting one line
          </h2>
          <p className="mk-lede mt-5">
            The line builds a private tunnel to NetPort and sets up PPPoE and hotspot logins. Everything it adds is labelled, and NetPort
            gives you the script that takes it out again.
          </p>
          <ul className="mk-list mt-8">
            <li>PPPoE and Wi‑Fi hotspot on the same router, with a speed for each package</li>
            <li>Routers grouped by site, with RouterOS security updates pointed out</li>
            <li>An outage creates a job for the technician on call</li>
            <li>Customers get an “on my way” SMS when the technician sets off</li>
          </ul>
        </div>
        <div className="self-start">
        <figure className="mk-dark overflow-hidden rounded-xl">
          <figcaption className="mk-muted border-b border-[#363c43] px-5 py-3 text-sm">The router's terminal, shortened</figcaption>
          <div className="mk-mono grid gap-4 px-5 py-6 text-sm leading-relaxed">
            <p className="break-all">
              <span className="mk-muted">[admin@Kilimani] &gt;</span> /tool fetch url="https://api.netport.co.ke/r/…" dst-path=np.rsc; /import np.rsc
            </p>
            <p>NetPort: done. Return to the NetPort tab to watch the checks go green.</p>
          </div>
        </figure>
          <p className="mt-8 font-semibold">Meanwhile, in NetPort</p>
          <ul className="mt-3 grid gap-2">
            {["Router downloaded the setup script", "Secure tunnel key received", "Router is reporting in"].map((c) => (
              <li key={c} className="mk-online !font-medium">
                {c}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Customers() {
  const names = EMBED_PLATFORMS.filter((p) => p.id !== "link").map((p) => p.name);
  return (
    <section id="customers" aria-labelledby="customers-title" className="mk-section mk-mist scroll-mt-16">
      <div className="mk-wrap grid items-center gap-14 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-20">
        <div>
          <h2 id="customers-title" className="mk-h2">
            Your customers see your name first
          </h2>
          <p className="mk-lede mt-5">
            They get an app with your logo and colour. It opens in any phone browser, can be added to the home screen, and does the things
            people normally call about.
          </p>
          <ul className="mk-list mt-8">
            <li>Renew or change package, see days left and data used</li>
            <li>Report a problem and follow it until it's fixed</li>
            <li>Change the Wi‑Fi password themselves, on supported routers</li>
            <li>Buy hotspot time in English or Swahili, or with a voucher from a shop</li>
            <li>Ask the support assistant in English, Swahili or Sheng; your team takes over when needed (Pro)</li>
          </ul>
          <p className="mt-8 max-w-xl border-t border-[#cfd5d9] pt-6 text-[#3a4149]">
            Already have a website? Copy a ready “get our app” button for {names.slice(0, 4).join(", ")} and {names.length - 4} other kinds of
            site, or send the code to whoever built yours.
          </p>
        </div>
        <div className="mx-auto grid w-full max-w-[520px] grid-cols-2 items-start gap-5">
          <img
            src="/site/phone-home.webp"
            alt="Customer app: Amina's Home 20 Mbps package, 19 days left, with a button to renew for KES 2,500."
            width={540}
            height={923}
            loading="lazy"
            className="mk-shot mk-phone"
          />
          <img
            src="/site/phone-install.webp"
            alt="Install page: “Get the Baraka Fibre app”, with an Install now button."
            width={540}
            height={923}
            loading="lazy"
            className="mk-shot mk-phone mt-16"
          />
        </div>
      </div>
    </section>
  );
}

const TROUBLE = [
  ["A router goes silent", "NetPort notices in about two minutes, tells the customers behind it once, and can credit them for the lost time."],
  ["A customer types the wrong account number", "The payment waits in a list until someone on your team matches it. It isn't lost, and neither is the record of who matched it."],
  ["One NetPort hub goes down", "Your routers are connected to two hubs and use the other one."],
  ["NetPort can't be reached at all", "After about three minutes your routers let in the customers they already know have paid, then go back to normal by themselves."],
  ["Someone on the team makes a large refund", "Above the limit you set, it waits for a second person. Who did what, and when, stays in the log."],
];

function WhenItBreaks() {
  return (
    <section aria-labelledby="trouble-title" className="mk-section mk-dark">
      <div className="mk-wrap">
        <h2 id="trouble-title" className="mk-h2 max-w-3xl">
          Things will break. Here is what happens then.
        </h2>
        <dl className="mk-pairs mt-12">
          {TROUBLE.map(([what, then]) => (
            <div key={what}>
              <dt className="mk-h3">{what}</dt>
              <dd className="mk-muted">{then}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function MovingOver() {
  return (
    <section aria-labelledby="move-title" className="mk-section">
      <div className="mk-wrap grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] lg:gap-20">
        <img
          src="/site/rack-1000.webp"
          alt="A network cabinet with tangled white patch cables."
          width={1000}
          height={1062}
          loading="lazy"
          className="h-[320px] w-full rounded-xl object-cover lg:h-auto"
        />
        <div>
          <h2 id="move-title" className="mk-h2">
            We know what yours looks like. Move it one area at a time.
          </h2>
          <ul className="mk-list mt-8">
            <li>Bring customers from a spreadsheet. You match the columns once; dates, phone numbers and amounts are read the way Kenyans write them.</li>
            <li>Or let NetPort read the PPPoE accounts and hotspot users already on your MikroTik.</li>
            <li>Start with one router. Keep the rest where they are until you're happy.</li>
            <li>Leave any month, and take your customers, payments and tickets with you as spreadsheets.</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

const SECURITY = [
  ["Each ISP is walled off", "The database itself refuses to show one ISP's records to another, on every request."],
  ["Keys are locked away", "M‑Pesa keys and router passwords are encrypted before they're stored."],
  ["Two steps to sign in", "Required for owners and anyone who can move money, with a passkey or an authenticator app."],
  ["Kenya Data Protection Act", "Your customers' data is handled on your instructions, under a data processing agreement."],
];

function Security() {
  return (
    <section id="security" aria-labelledby="security-title" className="mk-section scroll-mt-16">
      <div className="mk-wrap">
        <h2 id="security-title" className="mk-h2 max-w-3xl">
          Your customers' numbers and payments stay yours
        </h2>
        <dl className="mt-12 grid gap-x-12 gap-y-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-x-10">
          {SECURITY.map(([t, d]) => (
            <div key={t}>
              <dt className="mk-h3">{t}</dt>
              <dd className="mk-muted mt-2">{d}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-10">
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
  ["Do you hold our money?", "No. Customers pay into your own Paybill, Till or Paystack account. NetPort only gets the confirmation, so it can switch the customer back on. We invoice you separately on the 1st of the month."],
  ["Which routers work?", "MikroTik routers. On RouterOS 7 you paste one line. Older RouterOS 6 routers connect through an L2TP link instead: ask us before you rely on one. Customers' own Wi‑Fi routers can be managed too if they support it."],
  ["Do customers have to install anything?", "No. Your portal works in any phone browser. They can add it to their home screen, or on Pro you can publish your own Android app."],
  ["Can we use WhatsApp?", "Yes, on Pro. Your business needs a WhatsApp Business account approved by Meta; NetPort walks you through connecting it."],
  ["Where do my staff and customers sign in?", "Not here. Staff use the link in their invitation, and customers use your own portal address. This site is only for ISP owners."],
  ["What happens after the trial?", `The trial lasts ${TRIAL.days} days with up to ${TRIAL.activeSubscriberCap} customers. Then you pick a plan. If you don't, your account pauses and your data stays there for you to export.`],
];

function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="mk-section mk-mist scroll-mt-16">
      <div className="mk-wrap grid gap-10 lg:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] lg:gap-20">
        <div>
          <h2 id="faq-title" className="mk-h2">
            Questions owners ask
          </h2>
          <p className="mt-5">
            Something else? Write to{" "}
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
    <section aria-labelledby="cta-title" className="bg-[#ffd500] py-16 md:py-24">
      <div className="mk-wrap flex flex-col items-start justify-between gap-8 lg:flex-row lg:items-end">
        <div>
          <h2 id="cta-title" className="mk-h2 max-w-2xl">
            Connect one router and take a test payment
          </h2>
          <p className="mt-4 max-w-xl text-lg">
            The trial is {TRIAL.days} days, up to {TRIAL.activeSubscriberCap} customers, every feature, no card.
          </p>
        </div>
        <Link to={SITE.routes.signup} className="mk-btn mk-btn-ink">
          Start free
        </Link>
      </div>
    </section>
  );
}

/** Everything below the first screen, loaded after it. */
export default function HomeSections() {
  return (
    <>
      <Chores />
      <Today />
      <Network />
      <Customers />
      <WhenItBreaks />
      <MovingOver />
      <PricingSection />
      <Security />
      <Faq />
      <FinalCta />
    </>
  );
}
