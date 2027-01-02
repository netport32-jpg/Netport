import { Link } from "react-router-dom";
import { LegalLayout } from "@/components/landing/LegalLayout";
import { SITE, companyLine } from "@/config/site";

const TOC: [string, string][] = [
  ["parties", "The two sides"],
  ["what", "What we process"],
  ["duties", "What NetPort does"],
  ["controller", "What the ISP does"],
  ["sub", "Other companies we use"],
  ["abroad", "Data outside Kenya"],
  ["breach", "If something goes wrong"],
  ["end", "When it ends"],
  ["check", "Checking on us"],
  ["sign", "Signatures"],
];

/** The data processing terms of the Terms of service as a document both sides can sign. A draft until SITE.inForce.processing has a date. */
export default function ProcessingPage({ draft }: { draft?: boolean }) {
  return (
    <LegalLayout
      draft={draft}
      title="Data processing agreement"
      updated={SITE.inForce.processing ?? ""}
      toc={TOC}
      intro="The agreement between an internet provider and NetPort about its customers' personal data, as the Data Protection Act, 2019 asks for. Print it, fill it in and sign it."
      summary={
        <ul>
          <li>The data belongs to the ISP's business. NetPort uses it only to run the service.</li>
          <li>NetPort keeps it safe, tells the ISP about problems quickly, and helps with requests from customers.</li>
          <li>It says the same as section 8 of our terms, as a document of its own.</li>
        </ul>
      }
    >
      <h2 id="parties">1. The two sides</h2>
      <p>
        <strong>The controller:</strong> the internet provider named under Signatures ("the ISP"). <strong>The processor:</strong> {companyLine() ?? SITE.legalEntity} ("NetPort").
        This agreement is part of the <Link to={SITE.routes.terms}>terms of service</Link> and lasts as long as they do. If the two say different things about personal data, this agreement counts.
      </p>
      <h2 id="what">2. What we process</h2>
      <div className="mk-table"><table>
        <tbody>
          <tr><th>Why</th><td>To run the ISP's accounts, billing, payments, network control, support and messages</td></tr>
          <tr><th>Whose data</th><td>The ISP's customers, people who ask to be connected, its staff and its agents</td></tr>
          <tr><th>Which data</th><td>Names and contact details, service and connection details, payments, messages and tickets, and home locations and identity document numbers where the ISP records them</td></tr>
          <tr><th>How long</th><td>As the <Link to={`${SITE.routes.privacy}#retention`}>privacy notice</Link> says, and as the ISP sets in the console</td></tr>
        </tbody>
      </table></div>
      <h2 id="duties">3. What NetPort does</h2>
      <ol>
        <li>Uses the data only on the ISP's written instructions. These are the terms, this agreement and the ISP's own settings. If the law asks for something else, NetPort tells the ISP first where it may.</li>
        <li>Lets only people see it who need to for their work and who have promised to keep it secret.</li>
        <li>Protects it as the <Link to={SITE.routes.security}>security page</Link> describes, and does not make that protection weaker.</li>
        <li>Helps the ISP to answer customers who want to see, correct, move or delete their data, or who object.</li>
        <li>Helps the ISP with a data protection impact assessment where that is reasonable.</li>
        <li>Never sells the data, and never uses it for its own advertising.</li>
        <li>Tells the ISP if it thinks an instruction breaks the law.</li>
      </ol>
      <h2 id="controller">4. What the ISP does</h2>
      <ul>
        <li>Has a lawful reason for the data it puts into NetPort, and tells its customers how it uses it.</li>
        <li>Registers with the Data Protection Commissioner where the law asks for it.</li>
        <li>Gives each member of staff only the access they need, and removes it when they leave.</li>
        <li>Does not store health, religion, biometric or similar sensitive data in NetPort.</li>
      </ul>
      <h2 id="sub">5. Other companies we use</h2>
      <p>
        The ISP agrees to the companies listed in the <Link to={`${SITE.routes.privacy}#sharing`}>privacy notice</Link>. NetPort tells the ISP before it adds or replaces one, and the ISP can object for a
        good reason. NetPort has a contract with each of them that protects the data at least as well as this agreement, and answers to the ISP for what they do.
      </p>
      <h2 id="abroad">6. Data outside Kenya</h2>
      <p>The main database is in Frankfurt, Germany. NetPort moves data out of Kenya only with the safeguards of sections 48 to 50 of the Act.</p>
      <h2 id="breach">7. If something goes wrong</h2>
      <p>
        If NetPort learns of a personal data breach, it tells the ISP without undue delay, and within 48 hours where it can: what happened, whose data is affected, and what is being done. The ISP decides
        whether to tell the Data Commissioner (within 72 hours) and its customers, and NetPort helps with the facts.
      </p>
      <h2 id="end">8. When it ends</h2>
      <p>The ISP can download its data at any time, and for 30 days after its account ends. After that NetPort erases it or makes it anonymous, as the privacy notice says, except for records the law tells it to keep or that are needed for a dispute.</p>
      <h2 id="check">9. Checking on us</h2>
      <p>Once a year, and after a breach, NetPort answers the ISP's reasonable questions about how it keeps to this agreement. Questions: <a href={`mailto:${SITE.privacyEmail}`}>{SITE.privacyEmail}</a>.</p>
      <h2 id="sign">10. Signatures</h2>
      <div className="mk-table"><table>
        <thead><tr><th /><th>The ISP</th><th>NetPort</th></tr></thead>
        <tbody>
          {["Company", "Registration number", "Name and position", "Signature", "Date"].map((l) => <tr key={l}><th>{l}</th><td className="h-12 min-w-40" /><td className="h-12 min-w-40" /></tr>)}
        </tbody>
      </table></div>
    </LegalLayout>
  );
}
