import { Link } from "react-router-dom";
import { LegalLayout } from "@/components/landing/LegalLayout";
import { SITE } from "@/config/site";
import { TRIAL, formatBps, formatKes } from "@/config/pricing";
import { usePublicPricing } from "@/config/usePublicPricing";

const TOC: [string, string][] = [
  ["agreement", "This agreement"],
  ["account", "Your account"],
  ["service", "The service"],
  ["money", "Customer payments and money"],
  ["responsibilities", "Your responsibilities and licences"],
  ["acceptable-use", "Acceptable use"],
  ["ai", "AI features and other services"],
  ["data-protection", "Data protection (processing terms)"],
  ["fees", "Fees, trial and billing"],
  ["availability", "Availability and support"],
  ["ip", "Intellectual property"],
  ["confidentiality", "Confidentiality"],
  ["suspension", "Suspension and ending"],
  ["warranties", "What we promise, and what we don't"],
  ["liability", "Limits on liability"],
  ["indemnity", "Your indemnity"],
  ["changes", "Changes to these terms"],
  ["law", "Law and disputes"],
  ["general", "General"],
  ["contact", "Contact"],
];

/** Terms of service for ISPs (business customers), including the data processing terms. */
export default function TermsPage() {
  const price = usePublicPricing();
  return (
    <LegalLayout
      title="Terms of service"
      updated="24 December 2026"
      toc={TOC}
      intro="The agreement between NetPort and the internet provider that uses it. Your customers' agreement for internet service is with you, not with us."
      summary={
        <>
          <ul>
            <li>NetPort is software for internet service providers. The first {TRIAL.days} days are free; after that you get one bill a month for what you used, and can cancel at the end of any month.</li>
            <li>Your customers pay into your own M-Pesa, bank or card account. NetPort is not a bank or payment service provider and never holds that money.</li>
            <li>You own your data and can export it at any time. We process your customers' data only on your instructions.</li>
            <li>You remain responsible for your licences, your network and your relationship with your customers.</li>
            <li>Our liability is capped at what you paid us in the last 12 months, except where the law does not allow a cap.</li>
          </ul>
        </>
      }
    >
      <h2 id="agreement">1. This agreement</h2>
      <p>
        These terms are an agreement between {SITE.legalEntity} ("NetPort", "we") and the business that creates a NetPort workspace ("you"). By creating
        a workspace or using NetPort, you confirm that you are acting for a business and are allowed to accept these terms for it. NetPort is a
        business-to-business service; it is not offered to consumers. Our <Link to={SITE.routes.privacy}>privacy notice</Link> explains how we handle
        personal data and forms part of this agreement.
      </p>

      <h2 id="account">2. Your account</h2>
      <ul>
        <li>Give accurate business and contact details and keep them up to date.</li>
        <li>
          The workspace owner controls the account, invites staff and sets their roles. You are responsible for what happens under your staff accounts,
          and for removing access when someone leaves.
        </li>
        <li>Keep passwords and two-step sign-in devices safe, and tell us at once if you suspect someone else has access.</li>
      </ul>

      <h2 id="service">3. The service</h2>
      <p>
        NetPort helps you run your ISP: customer accounts and packages, billing and renewals, payment matching, the customer app and Wi-Fi login page,
        router and RADIUS control, vouchers and agents, field jobs and the network map, support, messaging, live updates in the console, reports
        and the optional AI assistant. We improve NetPort continuously. If we
        remove a feature you depend on, we will tell you at least 30 days before, unless we must act sooner for security or legal reasons. Features
        marked "beta" may change or be withdrawn.
      </p>

      <h2 id="money">4. Customer payments and money</h2>
      <ul>
        <li>
          Your customers pay into accounts that you own and control (your Paybill, Till, bank account or payment gateway account). NetPort sends
          payment requests and reads payment confirmations on your behalf, but never receives, holds or moves your customers' money.
        </li>
        <li>You are responsible for your agreements with payment providers, for refunds to your customers, and for checking your own statements.</li>
        <li>
          We match payments to customers automatically and show you anything we could not match. If a payment is matched wrongly, tell us; we will help
          you correct it, but we are not liable for amounts paid into your accounts.
        </li>
        <li>NetPort's own fees can be paid by card, mobile money or bank through Paystack, by M-Pesa prompt, or by bank transfer.</li>
      </ul>

      <h2 id="responsibilities">5. Your responsibilities and licences</h2>
      <ul>
        <li>
          You hold and keep the licences your business needs, including any licence from the Communications Authority of Kenya under the Kenya
          Information and Communications Act, and you follow their conditions.
        </li>
        <li>
          You treat your customers fairly and lawfully, including under the Consumer Protection Act, 2012, and you give them your own terms and privacy
          notice. Your customers' contract for internet service is with you, not with NetPort.
        </li>
        <li>
          As data controller you have a lawful basis for the data you put into NetPort, tell your customers how you use it, get consent where the law
          requires it (for example for marketing messages), and register with the Data Protection Commissioner where required.
        </li>
        <li>
          You are responsible for your network and equipment. When you connect a router to NetPort, you authorise us to send it the configuration and
          commands you or your staff request.
        </li>
        <li>Use sender names, WhatsApp numbers and payment accounts that you are entitled to use.</li>
        <li>
          Customers' home locations are personal data. Give the <em>See home locations</em> permission only to roles that need it, ask a customer
          for their location only for a service reason (such as a technician visit), and tell your customers why you keep it.
        </li>
      </ul>

      <h2 id="acceptable-use">6. Acceptable use</h2>
      <p>You must not use NetPort to, or let anyone else use it to:</p>
      <ul>
        <li>break any law, including the Computer Misuse and Cybercrimes Act, 2018, or intercept communications unlawfully;</li>
        <li>send spam, or marketing to people who have not agreed to receive it or have opted out;</li>
        <li>store or send content that is unlawful, harmful, or infringes someone else's rights;</li>
        <li>try to get into another ISP's data, probe or test our security without our written permission, or disrupt the service;</li>
        <li>copy, resell or rent out NetPort, or reverse engineer it except where the law allows;</li>
        <li>overload the service on purpose, or get around limits on your plan.</li>
      </ul>
      <p>To report a security issue, write to <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>. Our <Link to={SITE.routes.security}>security page</Link> says how.</p>

      <h2 id="ai">7. AI features and other services</h2>
      <ul>
        <li>
          The AI assistant and report summaries are optional. AI can be wrong: you remain responsible for what you tell your customers, and you should
          check important numbers before acting on them. The assistant is designed never to give refunds, credits or account changes, and to hand difficult
          cases to your staff.
        </li>
        <li>
          If you connect your own account with an AI company, SMS gateway, WhatsApp or a payment gateway, your use of that service is also governed by
          your contract with that company, and you pay its charges. We are not responsible for services we do not control.
        </li>
      </ul>

      <h2 id="data-protection">8. Data protection (processing terms)</h2>
      <p>For personal data you put into NetPort about your customers and staff, you are the controller and we are your processor. We will:</p>
      <ol>
        <li>process it only to provide, secure and support the service, on your documented instructions (these terms and your settings), unless the law requires otherwise, in which case we tell you first where allowed;</li>
        <li>make sure everyone at NetPort who can access it is bound to confidentiality;</li>
        <li>keep appropriate technical and organisational security measures, as described in our privacy notice;</li>
        <li>use only the sub-processors listed in our privacy notice, give you notice before adding or replacing one, let you object on reasonable grounds, and bind each one to equivalent obligations;</li>
        <li>transfer data outside Kenya only with the safeguards the Data Protection Act, 2019 requires;</li>
        <li>help you answer requests from your customers to exercise their rights, and with data protection impact assessments where reasonable;</li>
        <li>tell you of a personal data breach without undue delay, and within 48 hours where we can, with the information you need to meet your own duties;</li>
        <li>let you export your data at any time, and handle it as section 13 says when the account ends;</li>
        <li>give you the information you reasonably need to show compliance, and answer reasonable audit questionnaires once a year.</li>
      </ol>
      <p>
        We may use data that does not identify any person or ISP (such as overall usage counts) to run and improve NetPort. We never sell personal data
        or use your customers' data to market to them ourselves. If you need a signed data processing agreement, write to{" "}
        <a href={`mailto:${SITE.privacyEmail}`}>{SITE.privacyEmail}</a>.
      </p>

      <h2 id="fees">9. Fees, trial and billing</h2>
      <ul>
        <li>New workspaces get a {TRIAL.days}-day free trial with every feature and no limit on customers. No payment details are needed to start. Trials that began before 23 December 2026 keep the end date they started with.</li>
        <li>
          When the trial ends, your workspace carries on without any payment that day. Your billing months start on the date the trial ended, and
          each bill comes at the end of one, for the month just used. For example: join on 1 January, free until 15 January, first bill on
          15 February, then on the 15th of every month.
        </li>
        <li>
          A bill is {formatBps(price.hotspotPercentBps)} of the hotspot sales paid to you online, plus {formatKes(price.pppoeRateKes)} for each PPPoE customer who had a
          paid package at any time in that month. A month with any active customer or sale costs at least {formatKes(price.minimumKes)}; a month with none is not
          billed. Cash, vouchers and reseller sales do not count as hotspot sales. ISPs with more than 10,000 customers can agree a different price
          with us in writing. SMS and assistant credit are bought separately, in advance. Prices are in Kenyan shillings, before VAT where VAT applies.
        </li>
        <li>If you do not want to continue, export your data before the trial ends and stop using NetPort. You are not charged for the trial itself.</li>
        <li>
          Bills are due 7 days after they are sent, by the date shown on them, and we send reminders. If a bill is still unpaid 3 days after that date,
          we may suspend the workspace: your staff can then only open billing to pay, and your customers can't sign in to the app until it is restored.
          Suspension does not disconnect customers who are already online. If it stays unpaid for 30 more days,
          the workspace and its data may be deleted; we send at least two warnings before that date. Paying restores access straight away.
        </li>
        <li>We give at least 30 days' notice of any price increase. Fees already paid are not refundable, except where these terms or the law say otherwise.</li>
      </ul>

      <h2 id="availability">10. Availability and support</h2>
      <p>
        We work to keep NetPort available around the clock, monitor it, and plan maintenance outside Kenyan business hours where we can. We do not
        promise uninterrupted service, and we are not responsible for failures in systems we do not control, such as Safaricom, banks, SMS or WhatsApp
        providers, internet links or your own network. Support is available by email and in the console.
      </p>

      <h2 id="ip">11. Intellectual property</h2>
      <ul>
        <li>NetPort, its software, designs and documentation belong to us and our licensors. We give you a right to use NetPort for your business while your account is active.</li>
        <li>Your data, logos and content remain yours. You allow us to use them only to provide the service, for example to show your logo in your customers' app.</li>
        <li>We may name you as a customer only with your permission. If you send us ideas or feedback, we may use them without obligation to you.</li>
      </ul>

      <h2 id="confidentiality">12. Confidentiality</h2>
      <p>Each of us will keep the other's non-public business information confidential, use it only for this agreement, and protect it at least as carefully as our own. This does not cover information that is public, already known, or that the law requires to be disclosed.</p>

      <h2 id="suspension">13. Suspension and ending</h2>
      <ul>
        <li>You can cancel at any time; it takes effect at the end of the current billing month.</li>
        <li>We may suspend access straight away if needed to stop a security threat, unlawful use or serious harm to others, and will tell you why. Otherwise we may end the agreement if you seriously breach these terms and do not fix it within 14 days of notice, or with 60 days' notice for any other reason.</li>
        <li>After the agreement ends you have 30 days to export your data. Automatic deletion of closed workspaces is paused at the moment, so we may still hold your data after those 30 days. The law may also require us to keep some records.</li>
      </ul>

      <h2 id="warranties">14. What we promise, and what we don't</h2>
      <p>We will provide NetPort with reasonable skill and care. Apart from that and what the law requires, NetPort is provided as it is, and we do not promise that it will meet every need or be free of every error.</p>

      <h2 id="liability">15. Limits on liability</h2>
      <ul>
        <li>Neither of us is liable for indirect or consequential loss, or for loss of profit, revenue, customers or goodwill.</li>
        <li>Each party's total liability under this agreement in any 12 months is limited to the fees you paid NetPort in those 12 months.</li>
        <li>These limits do not apply to your payment obligations, to your indemnity in section 16, or to liability that cannot be limited under Kenyan law (such as for fraud).</li>
      </ul>

      <h2 id="indemnity">16. Your indemnity</h2>
      <p>You will cover our reasonable losses and costs from claims by third parties (including your customers or regulators) that arise from your internet service, your breach of law or of section 6, or data you put into NetPort without a lawful basis.</p>

      <h2 id="changes">17. Changes to these terms</h2>
      <p>We may update these terms. We will tell the workspace owner by email and in the console at least 30 days before material changes take effect. If you do not agree, you can cancel before they take effect.</p>

      <h2 id="law">18. Law and disputes</h2>
      <p>These terms are governed by the laws of Kenya. We will first try to settle any dispute by talking in good faith for 30 days. If that fails, either of us may refer it to mediation, and otherwise to the courts of Kenya in Nairobi.</p>

      <h2 id="general">19. General</h2>
      <ul>
        <li>This agreement is the whole agreement between us about NetPort.</li>
        <li>Neither of us is liable for delays caused by events beyond reasonable control, such as power or network failures, natural disasters or government action.</li>
        <li>You may not transfer this agreement without our consent; we may transfer it to a company that takes over NetPort, and will tell you.</li>
        <li>If part of these terms cannot be enforced, the rest still applies. Notices to you go to the workspace owner's email.</li>
      </ul>

      <h2 id="contact">20. Contact</h2>
      <p>
        Questions about these terms: <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>. Privacy and data processing:{" "}
        <a href={`mailto:${SITE.privacyEmail}`}>{SITE.privacyEmail}</a>.
      </p>
    </LegalLayout>
  );
}
