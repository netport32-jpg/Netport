import { Link } from "react-router-dom";
import { PricingSection } from "@/components/landing/PricingSection";
import { SITE, companyLine } from "@/config/site";
import { CUSTOM_FROM_CUSTOMERS, TRIAL, formatBps, formatKes } from "@/config/pricing";
import { usePublicPricing } from "@/config/usePublicPricing";
import { Part, SitePage, Words } from "./SitePage";

const To = ({ to, children }: { to: string; children: string }) => (
  <Link className="mk-link" to={to}>
    {children}
  </Link>
);

export function PricingPage() {
  const price = usePublicPricing();
  const bill = (homes: number, hotspot: number) => Math.max(price.minimumKes, homes * price.pppoeRateKes + Math.round((hotspot * price.hotspotPercentBps) / 10_000));
  const examples = [
    { who: "A new ISP with 15 homes", homes: 15, hotspot: 0 },
    { who: "200 homes on PPPoE", homes: 200, hotspot: 0 },
    { who: "Hotspots selling KES 40,000 a month", homes: 0, hotspot: 40_000 },
    { who: "500 homes and KES 60,000 of hotspot sales", homes: 500, hotspot: 60_000 },
  ];
  return (
    <SitePage
      path="/pricing"
      heading="What NetPort costs"
      intro={
        <p>
          {formatKes(price.pppoeRateKes)} a month for each active PPPoE customer, and {formatBps(price.hotspotPercentBps)} of hotspot sales. The
          least a month costs is {formatKes(price.minimumKes)}. Every feature is included.
        </p>
      }
    >
      <Words>
        <Part title="What that means for your size">
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-[#cfd5d9]">
                  <th scope="col" className="py-3 pr-4">Your ISP</th>
                  <th scope="col" className="whitespace-nowrap py-3 pr-4">A month</th>
                  <th scope="col" className="py-3">How it adds up</th>
                </tr>
              </thead>
              <tbody>
                {examples.map((e) => (
                  <tr key={e.who} className="border-b border-[#dde1e4] align-top">
                    <td className="py-3 pr-4">{e.who}</td>
                    <td className="whitespace-nowrap py-3 pr-4 font-semibold tabular-nums">{formatKes(bill(e.homes, e.hotspot))}</td>
                    <td className="py-3">
                      {[
                        e.homes ? `${e.homes} × ${formatKes(price.pppoeRateKes)}` : "",
                        e.hotspot ? `${formatBps(price.hotspotPercentBps)} of ${formatKes(e.hotspot)}` : "",
                      ]
                        .filter(Boolean)
                        .join(" + ")}
                      {e.homes * price.pppoeRateKes + (e.hotspot * price.hotspotPercentBps) / 10_000 < price.minimumKes && " is below the minimum"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>A month with no active customers and no sales is not billed. Prices are before VAT. SMS, AI and Meta's WhatsApp charges are separate, because they depend on how much you send.</p>
        </Part>
        <Part title="Who counts as active">
          <p>
            A PPPoE customer who had a paid package at any time in the month. Someone who never paid that month costs you nothing. A customer
            who uses both your home internet and your hotspot is counted once.
          </p>
        </Part>
        <Part title="When you pay">
          <p>
            The first {TRIAL.days} days are free. After that you are billed once a month, for the month you have just used. You can pay by M-Pesa,
            card or bank. There is no contract: cancel at the end of any month and take your data with you.
          </p>
          <p>
            Above {CUSTOM_FROM_CUSTOMERS.toLocaleString("en-KE")} customers, we agree a price with you. Write to{" "}
            <a className="mk-link" href={`mailto:${SITE.salesEmail}`}>
              {SITE.salesEmail}
            </a>
            .
          </p>
        </Part>
      </Words>
      <PricingSection />
    </SitePage>
  );
}

export function MpesaPage() {
  return (
    <SitePage
      path="/mpesa-billing"
      heading="M-Pesa billing for internet providers"
      intro={
        <p>
          A customer pays your Paybill or Till. NetPort finds who they are, extends their package, switches them back on and sends the receipt.
          Nobody on your team reads M-Pesa messages against a list.
        </p>
      }
    >
      <Words>
        <Part title="What happens when a customer pays">
          <ol>
            <li>The customer pays your own Paybill or Till, or accepts an M-Pesa prompt in your customer app.</li>
            <li>Safaricom confirms the payment to NetPort. Each M-Pesa code is counted once, even if the confirmation arrives twice.</li>
            <li>NetPort matches the account number to a customer. If that fails, it tries the paying phone number.</li>
            <li>When the full price is covered, the package is extended and the customer is let back in at your MikroTik.</li>
            <li>The customer gets an SMS from you with the new end date.</li>
          </ol>
        </Part>
        <Part title="When something is not right">
          <ul>
            <li>
              <b>Wrong account number.</b> The payment waits in a short list until someone on your team picks the right customer. Nothing is lost, and
              the log shows who matched it.
            </li>
            <li>
              <b>Part payment.</b> It stays as credit on the customer's account, and they are told what is left to pay.
            </li>
            <li>
              <b>A payment that never arrived.</b> Upload your M-Pesa statement, and NetPort shows which payments are missing.
            </li>
            <li>
              <b>A refund.</b> Above the limit you set, a second person has to approve it.
            </li>
          </ul>
        </Part>
        <Part title="Where the money goes">
          <p>
            Straight into your own Paybill, Till or Paystack account. NetPort never holds your customers' money; it only receives the confirmation.
            We send you a separate bill once a month. See <To to="/pricing">what NetPort costs</To>.
          </p>
        </Part>
        <Part title="What you need to start">
          <p>
            A Paybill or Till in your business's name, and its Daraja API keys from Safaricom. If you have no keys yet, you can apply on the Daraja
            portal and set up everything else while you wait. The <To to="/guides/mpesa-paybill">M-Pesa guide</To> has the steps.
          </p>
        </Part>
      </Words>
    </SitePage>
  );
}

export function MikrotikPage() {
  return (
    <SitePage
      path="/mikrotik-billing"
      heading="Billing for ISPs that run on MikroTik"
      intro={
        <p>
          NetPort keeps your packages, payments and routers in step. Paid means on, at the right speed. Expired means a page that tells the customer how to
          pay. You don't have to open Winbox for either.
        </p>
      }
    >
      <Words>
        <Part title="Connecting a router">
          <p>
            Name the router in NetPort, choose home lines (PPPoE), hotspot or both, and copy one line. Paste it into the router's terminal. It builds a
            private tunnel to NetPort and sets up the logins. Everything it adds is labelled, and you get the script that takes it out again.
          </p>
          <p>
            The <To to="/guides/mikrotik-setup">MikroTik setup guide</To> shows each step and the problems people meet.
          </p>
        </Part>
        <Part title="What NetPort then does">
          <ul>
            <li>Gives each package its speed, and applies a new speed when a customer changes package</li>
            <li>Stops an expired customer and shows them how to pay</li>
            <li>Lets them back in when the payment arrives</li>
            <li>Shows which routers and customers are online, grouped by site</li>
            <li>Points out routers that need a RouterOS security update</li>
            <li>Tells the customers behind a silent router, and opens a job for the technician</li>
          </ul>
        </Part>
        <Part title="Which MikroTik versions work">
          <p>
            RouterOS 7 uses the one-line setup. Older RouterOS 6 routers connect through an L2TP link instead, so ask us before you rely on one. NetPort does
            not replace your MikroTik or your upstream connection.
          </p>
        </Part>
        <Part title="If the router cannot reach NetPort">
          <p>
            Customers who are online stay online. After about three minutes the router lets in customers it knows have paid, from a list it saved earlier, and
            goes back to normal by itself. New customers, vouchers and payments made during that time wait until the link is back.
          </p>
        </Part>
        <Part title="Start with one router">
          <p>
            Move one area, leave the rest on your old system, and move the next area when you are happy. Read{" "}
            <To to="/guides/moving-from-another-system">how to move customers over</To>, or see <To to="/hotspot-billing">hotspot billing</To>.
          </p>
        </Part>
      </Words>
    </SitePage>
  );
}

export function HotspotPage() {
  const price = usePublicPricing();
  return (
    <SitePage
      path="/hotspot-billing"
      heading="Sell Wi-Fi by the hour, day or week"
      intro={
        <p>
          Your customers join the Wi-Fi, see your own login page, pay with M-Pesa and get online. Shops can sell vouchers for you, and you can see what each
          one sold.
        </p>
      }
    >
      <Words>
        <Part title="How a customer gets online">
          <ol>
            <li>They join your Wi-Fi, and your login page opens with your name, colours and packages.</li>
            <li>They choose a package and enter their phone number.</li>
            <li>They accept the M-Pesa prompt, and the page lets them in once the payment is confirmed.</li>
          </ol>
          <p>Someone with a voucher types its code instead. The page is in English and Swahili.</p>
        </Part>
        <Part title="Vouchers and agents">
          <p>
            Create a batch of codes for a package and give it to a shop. NetPort counts how many were given out, how many were used, what is unsold, and what
            the agent has paid you.
          </p>
        </Part>
        <Part title="Knowing that the money adds up">
          <p>
            M-Pesa sales go to your own Paybill or Till. Hotspot sales, vouchers and agents are counted in one place, and you can check them against your
            M-Pesa statement.
          </p>
        </Part>
        <Part title="What it costs">
          <p>
            {formatBps(price.hotspotPercentBps)} of your hotspot sales, with a minimum of {formatKes(price.minimumKes)} a month. Routers and staff are not
            limited. See <To to="/pricing">worked examples</To>.
          </p>
        </Part>
        <Part title="What you need">
          <p>
            A MikroTik router and a Paybill or Till with Daraja keys. The same router can serve home customers over PPPoE. See{" "}
            <To to="/mikrotik-billing">how NetPort works with MikroTik</To>.
          </p>
        </Part>
      </Words>
    </SitePage>
  );
}

export function AboutPage() {
  return (
    <SitePage
      path="/about"
      heading="About NetPort"
      intro={<p>NetPort is billing and network software for internet service providers, made in Kenya for Kenyan ISPs.</p>}
    >
      <Words>
        <Part title="What we do">
          <p>
            Small internet providers lose their evenings to the same jobs: reading M-Pesa messages, switching people on and off, and answering calls about
            outages. NetPort does those jobs, so the owner can work on the next estate instead.
          </p>
          <p>
            It brings together <To to="/mpesa-billing">M-Pesa billing</To>, <To to="/mikrotik-billing">MikroTik control</To>,{" "}
            <To to="/hotspot-billing">hotspot sales</To>, a customer app with the ISP's own name on it, and support tickets.
          </p>
        </Part>
        <Part title="What we don't do">
          <ul>
            <li>We don't sell internet. If your connection is down, contact the provider you pay.</li>
            <li>We don't hold ISPs' money. Customers pay the ISP's own account.</li>
            <li>We don't sell customers' data. The ISP owns it and can download it at any time.</li>
          </ul>
        </Part>
        <Part title="Other products called NetPort">
          <p>
            A few unrelated products abroad use the same name, including USB-sharing software and old print servers. This NetPort is the ISP billing system at
            netport.co.ke.
          </p>
        </Part>
        <Part title="Reach a person">
          <ul>
            <li>
              Buying or moving over:{" "}
              <a className="mk-link" href={`mailto:${SITE.salesEmail}`}>
                {SITE.salesEmail}
              </a>
            </li>
            <li>
              Help with your account:{" "}
              <a className="mk-link" href={`mailto:${SITE.supportEmail}`}>
                {SITE.supportEmail}
              </a>
            </li>
            <li>
              Privacy:{" "}
              <a className="mk-link" href={`mailto:${SITE.privacyEmail}`}>
                {SITE.privacyEmail}
              </a>
            </li>
          </ul>
          <p>
            Is something not working? See the <a className="mk-link" href="/status/netport">service status page</a>.
          </p>
          {companyLine() && <p>{companyLine()}</p>}
        </Part>
      </Words>
    </SitePage>
  );
}
