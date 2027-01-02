import { Link } from "react-router-dom";
import { LegalLayout } from "@/components/landing/LegalLayout";
import { SITE } from "@/config/site";

const TOC: [string, string][] = [
  ["roles", "Who we are and our two roles"],
  ["subscribers", "If you are a customer of an ISP"],
  ["data", "What we collect"],
  ["use", "Why we use it (lawful bases)"],
  ["ai", "AI features"],
  ["sharing", "Who we share it with"],
  ["transfers", "Where it is stored"],
  ["security", "How we protect it"],
  ["retention", "How long we keep it"],
  ["rights", "Your rights"],
  ["children", "Children"],
  ["cookies", "Cookies and storage on your device"],
  ["marketing", "Marketing messages"],
  ["breaches", "If something goes wrong"],
  ["changes", "Changes to this notice"],
  ["contact", "Contact and complaints"],
];

/** Privacy notice: Kenya Data Protection Act, 2019 and its 2021 regulations. */
export default function PrivacyPage() {
  return (
    <LegalLayout
      title="Privacy notice"
      updated="2 January 2027"
      toc={TOC}
      intro="How NetPort handles personal data: for the internet providers who use it, their staff, and the customers they serve."
      summary={
        <>
          <ul>
            <li>
              For data about an ISP's own customers, the ISP is the <strong>data controller</strong> and NetPort is its{" "}
              <strong>data processor</strong>. We use that data only to run the ISP's service, on its instructions.
            </li>
            <li>We never sell personal data, never use it for advertising, and never let AI providers train on it.</li>
            <li>Customers' payments go straight to the ISP's own M-Pesa, bank or card account. NetPort never holds them.</li>
            <li>No advertising or tracking cookies. Only what is needed to keep you signed in and remember your settings.</li>
            <li>
              You can ask for a copy of your data, a correction, or deletion. Subscribers ask their ISP; ISP owners and staff ask us at{" "}
              <a href={`mailto:${SITE.privacyEmail}`}>{SITE.privacyEmail}</a>.
            </li>
          </ul>
        </>
      }
    >
      <h2 id="roles">1. Who we are and our two roles</h2>
      <p>
        {SITE.legalEntity} ("NetPort", "we", "us") provides software that internet service providers ("ISPs") use to run their business: customer accounts,
        billing, payments, support, network control and messaging. We handle personal data in two different roles under the Data Protection Act, 2019
        ("the Act"):
      </p>
      <ul>
        <li>
          <strong>Processor.</strong> When an ISP stores its customers' details in NetPort, the ISP decides why and how that data is used. The ISP is the
          controller; we process the data for it under a written agreement (our <Link to={SITE.routes.terms + "#data-protection"}>data processing terms</Link>).
        </li>
        <li>
          <strong>Controller.</strong> For data about the ISP owners and staff who use NetPort, people who sign up or contact us, and visitors to this
          website, we decide how the data is used and this notice applies to us directly.
        </li>
      </ul>
      {SITE.odpcCertificate && <p>We are registered with the Office of the Data Protection Commissioner (ODPC), certificate {SITE.odpcCertificate}.</p>}

      <h2 id="subscribers">2. If you are a customer of an ISP</h2>
      <p>
        If you reached this page from your internet provider's app, portal or Wi-Fi login page, your provider controls your data and its own privacy
        notice applies. For a copy of your data, a correction, or to close your account, contact your provider (in the app: <em>Account → Your data</em>,
        or <em>Support</em>). We help providers answer these requests. If your provider does not respond, you can write to us and we will pass your request
        on, or complain to the Office of the Data Protection Commissioner (ODPC).
      </p>

      <h2 id="data">3. What we collect</h2>
      <h3>For ISPs, about their customers (processor role)</h3>
      <ul>
        <li>Identity and contact: name, phone number, email, account number, and the area or address where service is installed.</li>
        <li>Service: package, expiry dates, router and connection identifiers (such as username, MAC address and IP address), and data usage totals.</li>
        <li>Payments: M-Pesa, card or bank references, amounts, paying phone number and time, as confirmed by the payment provider.</li>
        <li>Support: tickets, chat and WhatsApp messages, ratings and comments, and SMS notices sent to the customer.</li>
        <li>Field visits: job notes, photos a technician takes of the installation, and the technician's location when they check in at the customer's premises.</li>
        <li>
          Home location: the point a customer shares from the app (with how accurate their phone says it is), or a point placed by the ISP's staff or
          taken at installation. The ISP may ask a customer to share it, for example before a technician visit; sharing is always the customer's
          choice. Only staff whose role includes <em>See home locations</em>, and a technician while assigned a job or ticket for that customer, see
          the exact point. Other staff see the area only.
        </li>
        <li>Self-service on the router: Wi-Fi network changes, restarts, pauses and speed tests the customer asks for, with their results.</li>
        <li>Referrals: who invited whom, the invited person's phone or email, and the checks that stop fake referrals (whether that phone or email already belongs to a customer).</li>
        <li>Marketing choice: whether the customer agreed to receive offers, and when.</li>
      </ul>
      <h3>About our own customers and visitors (controller role)</h3>
      <ul>
        <li>ISP owner and staff accounts: name, phone, email, role, and sign-in and security activity (including two-step sign-in status).</li>
        <li>NetPort billing: invoices, payments and payment references. Card numbers are entered on Paystack's page and never reach us.</li>
        <li>Messages you send us, ideas and feedback sent from the console (<em>Ideas for NetPort</em>), and notes from support calls.</li>
        <li>Technical data: IP address, browser and device type, and error logs, used for security and to fix problems.</li>
      </ul>
      <p>We do not collect sensitive personal data (such as health, religion or biometrics) and ask ISPs not to store it in NetPort.</p>

      <h2 id="use">4. Why we use it (lawful bases)</h2>
      <div className="mk-table"><table>
        <thead>
          <tr><th>Purpose</th><th>Lawful basis under the Act</th></tr>
        </thead>
        <tbody>
          <tr><td>Running the service an ISP signed up for, including its customers' accounts and payments</td><td>Contract with the ISP; for customer data, the ISP's instructions</td></tr>
          <tr><td>Keeping accounts secure: sign-in checks, fraud and abuse prevention, audit logs</td><td>Legitimate interest in a secure service; legal obligation to protect data</td></tr>
          <tr><td>Billing ISPs for NetPort and keeping tax records</td><td>Contract; legal obligation</td></tr>
          <tr><td>Service messages to ISP owners (invoices, security alerts, changes)</td><td>Contract</td></tr>
          <tr><td>Product news and offers to ISP owners</td><td>Consent, which you can withdraw at any time</td></tr>
          <tr><td>Improving NetPort using usage statistics that do not identify anyone</td><td>Legitimate interest</td></tr>
          <tr><td>Answering lawful requests from authorities</td><td>Legal obligation</td></tr>
        </tbody>
      </table></div>
      <p>We do not make decisions about people based only on automated processing that have legal or similarly significant effects on them.</p>

      <h2 id="ai">5. AI features</h2>
      <p>An ISP can choose to turn on AI features. They are off by default.</p>
      <ul>
        <li>
          <strong>Support assistant.</strong> It answers the ISP's customers in the app or on WhatsApp. The model receives the conversation, the account
          details needed to answer (after the customer is verified), and the documents the ISP gave it (such as its price list). It cannot give refunds or
          change accounts, and it hands difficult cases to a person.
        </li>
        <li>
          <strong>Report summaries.</strong> When an ISP asks for one, the model receives only totals (for example "money in: KES 120,000"), never names,
          phone numbers or account numbers.
        </li>
        <li>
          <strong>Which model.</strong> By default the model is run by Anthropic under commercial terms that do not allow it to train on this data. An ISP
          can instead connect its own account with another AI company (such as OpenAI, Google, xAI, DeepSeek, Mistral or OpenRouter). That use is under
          the ISP's own contract with that company, and the ISP is responsible for choosing it.
        </li>
        <li>AI answers can be wrong. ISPs see every conversation in their inbox and can take over at any time.</li>
      </ul>

      <h2 id="sharing">6. Who we share it with</h2>
      <p>We share personal data only with the service providers we need, under written agreements that require them to protect it and use it only for us:</p>
      <div className="mk-table"><table>
        <thead>
          <tr><th>Provider</th><th>What for</th><th>Where</th></tr>
        </thead>
        <tbody>
          <tr><td>Render (and its cloud infrastructure)</td><td>Running the NetPort application, database and background jobs</td><td>EU (Frankfurt, Germany)</td></tr>
          <tr><td>Vercel</td><td>Delivering the website and apps to browsers</td><td>Global edge network</td></tr>
          <tr><td>Object storage provider configured for the service</td><td>Logos, job photos and exported files</td><td>As configured; told to ISPs on request</td></tr>
          <tr><td>Safaricom (M-Pesa Daraja)</td><td>Payment prompts and confirmations into the ISP's own Paybill or Till</td><td>Kenya</td></tr>
          <tr><td>Paystack</td><td>Card and mobile money checkout, where the ISP or NetPort uses it</td><td>Nigeria / Kenya</td></tr>
          <tr><td>SMS providers chosen by the ISP or NetPort</td><td>One-time codes, receipts, reminders and notices</td><td>Kenya</td></tr>
          <tr><td>Meta (WhatsApp Business Platform)</td><td>WhatsApp messages, where the ISP connects its number</td><td>Global</td></tr>
          <tr><td>Anthropic</td><td>AI assistant and summaries, where turned on</td><td>United States</td></tr>
          <tr><td>Resend</td><td>Sending our automatic emails, such as password links, invoices, reminders and alerts</td><td>Sent from the EU (Ireland); records kept in the United States</td></tr>
          <tr><td>Zoho Mail</td><td>Emails people send to NetPort, such as support questions</td><td>Zoho's data centres outside Kenya</td></tr>
          <tr><td>Cloudflare (Turnstile)</td><td>Telling people from bots on sign-in pages</td><td>Global</td></tr>
          <tr><td>Map tile provider</td><td>Showing maps in the network map (receives your IP address, not customer data)</td><td>Global</td></tr>
          <tr><td>Google Maps</td><td>Only when staff press <em>Directions</em>: the home's location opens in Google Maps on their own device</td><td>Global</td></tr>
          <tr><td>Google (Sign in with Google)</td><td>Only when an ISP's staff choose <em>Continue with Google</em>: Google tells us their name, email address and Google account number, and learns that they signed in to NetPort. We do not see their Google password, mail or files</td><td>Global</td></tr>
        </tbody>
      </table></div>
      <p>
        We tell ISP account owners before we add or replace a provider that handles their customers' data, so they can object. We do not sell personal
        data. We disclose data to authorities only when Kenyan law requires it and, where allowed, we tell the affected ISP first.
      </p>

      <h2 id="transfers">7. Where it is stored</h2>
      <p>
        Our main database is hosted in Frankfurt, Germany, and some providers above work from other countries. When data leaves Kenya we rely on the
        safeguards in sections 48 to 50 of the Act and the Data Protection (General) Regulations, 2021: providers bound by contract to protect the data
        to a standard at least as high as Kenyan law, in countries with strong data protection laws where possible. ISPs can ask us for the current list
        of locations.
      </p>

      <h2 id="security">8. How we protect it</h2>
      <ul>
        <li>Each ISP's data is kept separate, and the database itself refuses to show one ISP's records to another (row-level security).</li>
        <li>Data is encrypted in transit (TLS). Passwords are hashed. API keys, router passwords and payment credentials are encrypted at rest.</li>
        <li>ISP owners must use two-step sign-in. Staff see only what their role allows, and sensitive actions are recorded in an audit log.</li>
        <li>NetPort staff can open an ISP's workspace only when the ISP grants time-limited support access, and every such access is logged.</li>
        <li>We monitor the service, and keep our software and dependencies up to date.</li>
      </ul>

      <p>More about this on our <Link to={SITE.routes.security}>security page</Link>.</p>

      <h2 id="retention">9. How long we keep it</h2>
      <div className="mk-table"><table>
        <thead>
          <tr><th>Data</th><th>How long</th></tr>
        </thead>
        <tbody>
          <tr><td>ISP workspace data (customers, payments, tickets)</td><td>While the ISP's account is open, then 30 days for export. Automatic deletion after that is paused at the moment, so we may hold it for longer</td></tr>
          <tr><td>A request to be connected (name, phone numbers, area, and email, location and notes if given)</td><td>If no visit is booked, deleted 90 days after the last change. If one is booked, kept with the ISP's customer records</td></tr>
          <tr><td>A customer the ISP deletes</td><td>Can be restored for 30 days; then their personal details are erased. Payment records stay, as tax law requires</td></tr>
          <tr><td>A customer's home location</td><td>Until the customer shares a new one, the ISP removes it, or the customer's account is deleted</td></tr>
          <tr><td>Support assistant chats</td><td>The period the ISP sets (7 to 730 days), then deleted</td></tr>
          <tr><td>Texts of SMS sent to customers</td><td>Encrypted, and deleted after 90 days. The record that a message was sent, and whether it arrived, stays. Codes, passwords and private links are never kept</td></tr>
          <tr><td>Security and audit logs</td><td>Up to 2 years</td></tr>
          <tr><td>NetPort invoices and payment records</td><td>As long as tax law requires (currently at least 5 years)</td></tr>
          <tr><td>Backups, where kept</td><td>Overwritten on a rolling basis, within 35 days</td></tr>
        </tbody>
      </table></div>

      <h2 id="rights">10. Your rights</h2>
      <p>Under section 26 of the Act you have the right to:</p>
      <ul>
        <li>be told how your data is used (this notice);</li>
        <li>get a copy of your data;</li>
        <li>have wrong or incomplete data corrected;</li>
        <li>have data deleted when it is no longer needed or was processed unlawfully;</li>
        <li>object to processing, including marketing at any time;</li>
        <li>receive your data in a format you can move to another provider (data portability).</li>
      </ul>
      <p>
        Subscribers should ask their ISP first (see section 2). ISP owners and staff can write to{" "}
        <a href={`mailto:${SITE.privacyEmail}`}>{SITE.privacyEmail}</a>. We may ask you to confirm who you are, and we reply within the time the law
        requires. There is no charge unless a request is clearly unfounded or excessive.
      </p>

      <h2 id="children">11. Children</h2>
      <p>
        NetPort accounts are for businesses and adults. ISPs are responsible for their own customers; where a customer is under 18, the ISP must get
        consent from a parent or guardian as section 33 of the Act requires.
      </p>

      <h2 id="cookies">12. Cookies and storage on your device</h2>
      <p>
        We use only what is strictly needed: a secure sign-in cookie or token, and small settings stored in your browser (such as light or dark mode and
        which menu sections are open). We do not use advertising, cross-site tracking or third-party analytics cookies. The Wi-Fi login page and apps that
        ISPs add to their websites use the same essential storage only.
      </p>

      <h2 id="marketing">13. Marketing messages</h2>
      <p>
        ISPs can send offers only to customers who agreed to receive them. Customers can turn offers off in the app (<em>Account → Offers</em>) or reply
        STOP; receipts, reminders and outage notices still arrive because they are part of the service. ISP owners can unsubscribe from NetPort news with
        the link in any email.
      </p>

      <h2 id="breaches">14. If something goes wrong</h2>
      <p>
        If we learn of a personal data breach affecting an ISP's data, we tell that ISP without undue delay, and within 48 hours where we can, with what
        we know and what we are doing, so it can notify the Data Commissioner within 72 hours and tell affected customers where needed. For data we
        control, we notify the Data Commissioner and affected people ourselves as section 43 of the Act requires.
      </p>

      <h2 id="changes">15. Changes to this notice</h2>
      <p>We will tell ISP account owners by email and in the dashboard at least 14 days before a material change takes effect. The date at the top shows the latest version.</p>

      <h2 id="contact">16. Contact and complaints</h2>
      <p>
        Data protection contact: <a href={`mailto:${SITE.privacyEmail}`}>{SITE.privacyEmail}</a>. If you are unhappy with our answer, you can complain to
        the Office of the Data Protection Commissioner at{" "}
        <a href="https://www.odpc.go.ke" target="_blank" rel="noreferrer noopener">www.odpc.go.ke</a>.
      </p>
    </LegalLayout>
  );
}
