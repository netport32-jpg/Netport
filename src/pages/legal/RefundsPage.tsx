import { Link } from "react-router-dom";
import { LegalLayout } from "@/components/landing/LegalLayout";
import { SITE } from "@/config/site";

const TOC: [string, string][] = [
  ["who", "Who this is for"],
  ["back", "When we give money back"],
  ["not", "When we don't"],
  ["messages", "Money for SMS and the assistant"],
  ["cancel", "Cancelling"],
  ["ask", "How to ask"],
  ["customers", "If you are a customer of an ISP"],
];

/** What NetPort pays back to ISPs. A draft until SITE.inForce.refunds has a date. */
export default function RefundsPage({ draft }: { draft?: boolean }) {
  const mail = <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>;
  return (
    <LegalLayout
      draft={draft}
      title="Refunds and cancellation"
      updated={SITE.inForce.refunds ?? ""}
      toc={TOC}
      intro="When NetPort gives an internet provider its money back, and how to ask."
      summary={
        <ul>
          <li>Charged twice, or charged by mistake: you get all of it back.</li>
          <li>A month you already used is not paid back, unless the law says so.</li>
          <li>When you leave, SMS money you have not used is paid back. Free and bonus credit is not.</li>
          <li>Write to us. We answer within 5 working days and pay within 14 days after we agree.</li>
        </ul>
      }
    >
      <h2 id="who">1. Who this is for</h2>
      <p>
        This page is for internet providers that pay {SITE.legalEntity} for the service, for SMS or for assistant credit. It is part of our{" "}
        <Link to={SITE.routes.terms}>terms of service</Link>.
      </p>
      <h2 id="back">2. When we give money back</h2>
      <ul>
        <li><strong>You paid the same bill twice,</strong> or paid more than the bill. You get the extra amount back in full.</li>
        <li><strong>We made a mistake in your bill.</strong> We correct the bill and pay back the difference.</li>
        <li><strong>We took a payment for something you did not order.</strong> You get it back in full.</li>
        <li><strong>The law gives you a right to it.</strong> Nothing on this page takes away a right you have under Kenyan law.</li>
      </ul>
      <p>If you prefer, we put the amount towards your next bill instead.</p>
      <h2 id="not">3. When we don't</h2>
      <ul>
        <li>For a month in which you used the service. We bill at the end of a month, for what you used in it.</li>
        <li>For the free trial, because it costs nothing.</li>
        <li>For SMS that were sent and assistant answers that were given.</li>
      </ul>
      <h2 id="messages">4. Money for SMS and the assistant</h2>
      <p>
        You buy SMS and assistant credit in advance. When you close your account, we pay back what is left of the money you paid in. Extra credit that
        we gave you as a gift is not money you paid, so it is not paid back. While your account is open, the money stays there for you to use.
      </p>
      <h2 id="cancel">5. Cancelling</h2>
      <p>You can cancel at any time in the console. It takes effect at the end of your billing month, and you get one last bill for that month. There is no fee for cancelling.</p>
      <h2 id="ask">6. How to ask</h2>
      <ol>
        <li>Write to {mail} with your company name, the bill or payment reference, and what went wrong.</li>
        <li>We answer within 5 working days.</li>
        <li>If we agree, we pay within 14 days, in the same way you paid where that is possible. Your bank or M-Pesa can take a few days more.</li>
        <li>If we do not agree, we say why. You can then use the steps under <Link to={`${SITE.routes.terms}#law`}>law and disputes</Link> in our terms.</li>
      </ol>
      <h2 id="customers">7. If you are a customer of an ISP</h2>
      <p>You paid your internet provider, not NetPort, and the money is in its account. Please ask your provider. We cannot pay it back for them.</p>
    </LegalLayout>
  );
}
