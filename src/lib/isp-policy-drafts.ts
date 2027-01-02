/**
 * Ready drafts an ISP can start its own policies from. Plain text, "# " for headings. Whatever only the
 * ISP can decide is marked "[fill in: …]"; the server refuses to publish a text that still has one.
 */
export type LegalDocKey = "terms" | "privacy" | "refunds" | "complaints" | "outageCredit";

export interface DraftFacts {
  name: string;
  phone?: string;
  email?: string;
}

export const LEGAL_DOC_LIST: { key: LegalDocKey; title: string; path: string; link: string; has: "hasTerms" | "hasPrivacy" | "hasRefunds" | "hasComplaints" | "hasOutageCredit" }[] = [
  { key: "terms", title: "Terms of service", path: "/terms", link: "Terms", has: "hasTerms" },
  { key: "privacy", title: "Privacy policy", path: "/privacy", link: "Privacy", has: "hasPrivacy" },
  { key: "refunds", title: "Refund policy", path: "/refunds", link: "Refunds", has: "hasRefunds" },
  { key: "complaints", title: "Complaints", path: "/complaints", link: "Complaints", has: "hasComplaints" },
  { key: "outageCredit", title: "Credit after an outage", path: "/outage-credit", link: "Outage credit", has: "hasOutageCredit" },
];

export const blanksIn = (text: string) => text.match(/\[fill in\b/gi)?.length ?? 0;

export function policyDraft(doc: LegalDocKey, f: DraftFacts): string {
  const name = f.name.trim() || "[fill in: your company name]";
  const phone = f.phone?.trim() || "[fill in: your phone number]";
  const email = f.email?.trim() || "[fill in: your email]";
  const reach = `Phone: ${phone}\nEmail: ${email}`;
  return DRAFTS[doc](name, reach);
}

const DRAFTS: Record<LegalDocKey, (name: string, reach: string) => string> = {
  terms: (name, reach) => `# Who we are
${name} gives you internet service. In this text "we" is ${name} and "you" is the customer. Our registered address is [fill in: your registered address] and our licence from the Communications Authority of Kenya is [fill in: your licence number].

# Your package
You choose a package with a speed, a price and a number of days. You pay before it starts. It ends by itself when the days are over, and your internet stops until you pay again.
The speed is the highest speed your line can reach. It can be lower when many people are online, over Wi-Fi, or because of your own equipment.

# Paying
Pay with the ways shown in our app, and use your account number. Keep your receipt. If you paid and your internet did not come back, call us.

# Equipment
Equipment that we lend you stays ours. Keep it safe, and give it back within [fill in: how many] days when you leave. If it is lost or broken by you, we may ask you to pay for it.

# Fair use
Do not use our service to break the law, to attack others, to send spam, or to sell our internet to other homes without our written agreement. If you do, we may stop the service. We will tell you why.

# When something does not work
Tell us in the app or by phone. Our policies on outage credit, refunds and complaints say what you can expect.

# Ending
You can stop at any time by not renewing. Days you have already paid for stay yours until they end, unless our refund policy says more.

# Changes
We tell you at least [fill in: how many] days before prices or these terms change.

# Law
The laws of Kenya apply. Nothing here takes away your rights as a consumer.

# Contact
${reach}`,
  privacy: (name, reach) => `# Who uses your data
${name} decides how your data is used. We follow the Data Protection Act, 2019. Our registration number with the Data Protection Commissioner is [fill in: your number, or delete this sentence if you are not registered].

# What we keep
Your name, phone number, email and address or area.
Your package, payments, internet use in total, and the technical details of your connection.
Your messages, calls for help and complaints.
We do not look at the websites you visit to sell you things.
[fill in: anything else you keep, such as ID numbers, or delete this line]

# Why
To give you internet, take payments, help you, keep the network safe, and follow the law. We send you offers only if you agreed, and you can stop them at any time.

# Who else sees it
NetPort, the company whose system we use to run accounts and payments. It works for us and may use your data only for that. Its main database is in Germany.
Safaricom and other payment companies, when you pay.
The companies that send our SMS and WhatsApp messages.
The authorities, when the law orders us to.
We never sell your data.

# How long
While you are our customer. After you leave, your contact details are erased when we no longer need them. We keep payment records for as long as tax law asks.

# Your rights
You can ask to see your data, correct it, have it deleted or moved, or object to how we use it. Ask in the app or write to us. We answer within [fill in: how many] days.
If you are not happy with our answer, you can complain to the Office of the Data Protection Commissioner, www.odpc.go.ke.

# Children
If the person who uses the service is under 18, a parent or guardian must agree.

# Contact
${reach}`,
  refunds: (name, reach) => `# When you get your money back
You paid twice, or too much by mistake: all of the extra money.
You paid but ${name} cannot connect you: all of it.
We made a mistake in your bill: the difference.

# When you get credit instead
Your internet was down because of a problem on our side: see our policy on outage credit.
You moved to a cheaper package: days you did not use become credit on your account.

# When we do not pay back
Days you have already used.
A voucher or hotspot time that was already opened.
A problem in your own house or with your own equipment.
[fill in: your rule for installation fees]

# How to ask
Ask in the app or call us. Give your account number and the M-Pesa code. We answer within [fill in: how many] working days and pay within [fill in: how many] days after we agree, to the number you paid from.

# Your rights
Nothing here takes away a right you have under Kenyan law.

# Contact
${reach}`,
  complaints: (name, reach) => `# Tell us first
If something is wrong, tell us in the app or by phone. ${name} gives every complaint a number, so you can follow it.

# What happens next
We tell you within [fill in: how many] hours that we have your complaint.
We solve it, or tell you what we found, within [fill in: how many] working days.
If it takes longer, we tell you why and when you will hear from us again.

# Not happy with the answer?
Ask for the manager: [fill in: name or position, and phone number]. Someone who did not handle your complaint before will look at it again and answer within [fill in: how many] working days.

# Outside our company
About internet service: the Communications Authority of Kenya, www.ca.go.ke.
About your personal data: the Office of the Data Protection Commissioner, www.odpc.go.ke.

# We do not punish complaints
Your service stays the same when you complain.

# Contact
${reach}`,
  outageCredit: (name, reach) => `# When you get credit
Your internet was fully down for more than [fill in: how many] hours without a break, and the problem was in the network of ${name}.

# How much
For each full day without internet you get one day added to your package, or the price of one day as credit. [fill in: change this if your rule is different]

# When you do not get it
Work we told you about at least [fill in: how many] hours before.
A power cut at your home, or a problem with your own equipment.
Your package had already ended.
Something nobody could prevent, such as a flood or a cut in a national cable. We may still give something, but we do not promise it.

# How you get it
We usually add it ourselves after the outage. If you think we forgot you, tell us within [fill in: how many] days.

# Contact
${reach}`,
};
