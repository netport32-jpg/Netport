import { Link } from "react-router-dom";
import { LegalLayout } from "@/components/landing/LegalLayout";
import { SITE } from "@/config/site";

const TOC: [string, string][] = [
  ["separate", "Each ISP's data is kept apart"],
  ["sign-in", "Signing in"],
  ["team", "Your team, and ours"],
  ["secrets", "Passwords, keys and payments"],
  ["copies", "Copies and recovery"],
  ["not", "What we don't claim"],
  ["report", "Report a weakness"],
];

/** Facts only: every line here is built, tested and described in docs/SECURITY.md or docs/BACKUP_AND_RESTORE.md. */
export default function SecurityPage() {
  return (
    <LegalLayout
      title="Security"
      updated="2 January 2027"
      toc={TOC}
      intro="How NetPort protects an internet provider's data, in plain words, and how to tell us about a weakness."
      summary={
        <ul>
          <li>The database itself refuses to show one ISP's records to another.</li>
          <li>Owners, and staff who handle money or settings, need two steps to sign in.</li>
          <li>Payment records and the activity log cannot be changed afterwards.</li>
          <li>Found a weakness? Write to <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>.</li>
        </ul>
      }
    >
      <h2 id="separate">1. Each ISP's data is kept apart</h2>
      <p>All ISPs use the same system, but every record belongs to one of them. The database checks this on each request, apart from the checks in our program. Automatic tests try to read another ISP's data on every change we make to NetPort.</p>
      <h2 id="sign-in">2. Signing in</h2>
      <ul>
        <li>Owners need a second step: an authenticator app or a passkey. So do staff who can move money, change settings or manage people.</li>
        <li>Important changes ask for that second step again.</li>
        <li>New passwords must be long, and passwords known from data leaks are refused.</li>
        <li>Too many wrong guesses are slowed down and stopped, and the owner of the account gets an email.</li>
      </ul>
      <h2 id="team">3. Your team, and ours</h2>
      <ul>
        <li>You give each person a role, and they see only what it allows.</li>
        <li>Refunds above a limit you set wait for a second person.</li>
        <li>The activity log shows who did what, and nobody can change a line in it.</li>
        <li>NetPort's support can open your workspace only when you allow it, for a limited time. You see each thing they do.</li>
      </ul>
      <h2 id="secrets">4. Passwords, keys and payments</h2>
      <ul>
        <li>The connection between your browser and NetPort is encrypted.</li>
        <li>Your staff's and customers' sign-in passwords are stored in a form that cannot be turned back into the password.</li>
        <li>M-Pesa keys, other payment keys and router passwords are stored encrypted.</li>
        <li>Card numbers are typed on the payment company's page. They never reach us.</li>
        <li>Customers' money goes to your own accounts. NetPort never holds it.</li>
      </ul>
      <h2 id="copies">5. Copies and recovery</h2>
      <p>We make encrypted copies of the database and keep them at another company than the one that runs NetPort. We have restored the system from such a copy, and checked that the records and the money in it were the same.</p>
      <p>You can also download your own data whenever you like, under Settings → Data &amp; recovery.</p>
      <h2 id="not">6. What we don't claim</h2>
      <p>No system is perfectly safe, and we do not hold a security certificate such as ISO 27001. If a breach touches your data, we tell you as our <Link to={`${SITE.routes.privacy}#breaches`}>privacy notice</Link> says.</p>
      <h2 id="report">7. Report a weakness</h2>
      <p>Write to <a href={`mailto:${SITE.supportEmail}?subject=Security`}>{SITE.supportEmail}</a> with the word Security in the subject. Tell us what you found and how we can see it ourselves.</p>
      <ul>
        <li>Please use only your own account, and stop as soon as you see somebody else's data.</li>
        <li>Do not slow NetPort down, and give us time to repair it before you tell others.</li>
        <li>Trying to get into other people's data is not allowed.</li>
      </ul>
    </LegalLayout>
  );
}
